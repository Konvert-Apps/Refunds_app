const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const support = require('../services/orderSupport');
const Cancellation = require('../models/orderCancellationModel');
const PendingRefund = require('../models/pendingRefundModel');
const { buildRefundContext, applyRefundRules } = require('../middlewares/rules');
const { refundOrderByPhone } = require('../controllers/refundsController');
const redis = require('../utils/redisClient');
const tenant = { _id: 'shop', shopDomain: 'example', accessToken: 'test', currency: 'INR' };
const controller = require('../controllers/orderSupportController');
const loyalty = require('../services/loyaltyService');

function response() {
  return { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
}

function mockShopify(t, data) {
  return t.mock.method(axios, 'post', async () => ({ data: { data } }));
}

test('duplicates only available variants at their current prices', async t => {
  const variant = { id: 'gid://shopify/ProductVariant/1', price: '125', availableForSale: true,
    inventoryPolicy: 'DENY', inventoryQuantity: 2 };
  mockShopify(t, { order: {
    name: '#123', customer: { id: 'gid://shopify/Customer/1', displayName: 'Agent' },
    lineItems: { pageInfo: {}, nodes: [
      { name: 'Available', quantity: 2, variant },
      { name: 'Out of stock', quantity: 1, variant },
      { name: 'Deleted item', quantity: 1, variant: null },
    ] },
  } });
  const draft = await support.duplicate(tenant, '123');
  assert.equal(draft.lines.length, 1);
  assert.equal(draft.lines[0].price, '125');
  assert.equal(draft.customer.name, 'Agent');
  assert.deepEqual(draft.skipped, ['Out of stock', 'Deleted item']);
});

test('history is customer-scoped, paginated and filters product names and SKUs', async t => {
  const mock = mockShopify(t, { orders: {
    pageInfo: { hasNextPage: true, endCursor: 'more' },
    nodes: [{ id: '1', lineItems: { nodes: [{ sku: 'ABC-001' }], pageInfo: {} } },
      { id: '2', lineItems: { nodes: [{ name: 'Other product' }], pageInfo: {} } }],
  } });
  const result = await support.history(tenant, 'gid://shopify/Customer/85', { product: 'abc', from: '2023-01-01' });
  assert.equal(result.orders.length, 1);
  assert.equal(result.next, 'more');
  assert.match(mock.mock.calls[0].arguments[1].variables.q, /^customer_id:85 created_at:>=2023-01-01/);
});

test('editing shipping details never sends customer changes or arbitrary fields', async t => {
  const mock = mockShopify(t, { orderUpdate: { order: { id: '1' }, userErrors: [] } });
  await support.updateOrder(tenant, 1, {
    customerId: 123, note: 'Updated', shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '+91 98765 43210',
      address1: 'Street', city: 'Delhi', countryCode: 'IN', id: 'x' },
  });
  assert.deepEqual(mock.mock.calls[0].arguments[1].variables.input, {
    id: 'gid://shopify/Order/1', note: 'Updated',
    shippingAddress: { firstName: 'Asha', lastName: 'Rao', phone: '+91 98765 43210', address1: 'Street', city: 'Delhi', countryCode: 'IN' },
  });
});

test('shipping edits need a recipient name and a plausible phone number', async t => {
  const mock = mockShopify(t, { orderUpdate: { order: { id: '1' }, userErrors: [] } });
  const address = { address1: 'Street', city: 'Delhi', countryCode: 'IN' };
  await assert.rejects(support.updateOrder(tenant, 1, { shippingAddress: address }), { status: 422, message: /recipient name/ });
  await assert.rejects(support.updateOrder(tenant, 1, { shippingAddress: { ...address, firstName: 'A', phone: '12' } }),
    { status: 422, message: /phone/ });
  await assert.rejects(support.updateOrder(tenant, 1, { shippingAddress: { ...address, firstName: 'A', phone: 'abc12345' } }),
    { status: 422, message: /phone/ });
  assert.equal(mock.mock.callCount(), 0);
});

test('shipping details can be edited on a fulfilled order but not on a cancelled one', async t => {
  const order = { updatedAt: 'v1', cancelledAt: null, displayFulfillmentStatus: 'FULFILLED', canCancel: false };
  t.mock.method(support, 'readOrder', async () => order);
  const update = t.mock.method(support, 'updateOrder', async () => ({ order: { name: '#1' } }));
  const req = { tenant, params: { orderId: '1' }, user: { _id: 'u', role: 'brand_user' },
    body: { updatedAt: 'v1', shippingAddress: { firstName: 'A', address1: 'S', city: 'C', countryCode: 'IN' } } };
  const res = response();
  await controller.edit(req, res);
  assert.equal(update.mock.callCount(), 1);
  assert.deepEqual(res.body, { updated: true });
  order.cancelledAt = 'now';
  const blocked = response();
  await controller.edit(req, blocked);
  assert.equal(blocked.code, 409);
  assert.equal(update.mock.callCount(), 1);
});

test('cancellation uses one Shopify mutation and a duplicate reservation blocks retry', async t => {
  const { submit } = require('../services/orderCancellation');
  const mock = mockShopify(t, { orderCancel: { job: { id: 'job-1', done: false }, orderCancelUserErrors: [] } });
  const record = { save: async () => {} };
  t.mock.method(Cancellation, 'create', async () => {
    if (record.jobId) throw Object.assign(new Error('duplicate'), { code: 11000 });
    return record;
  });
  const req = { tenant, user: { _id: 'actor' }, body: { orderId: '1' } };
  const order = { refundable: 125, totalRefundedSet: { shopMoney: { amount: '25' } } };
  const options = { refund: true, reason: 'CUSTOMER', restock: true, notify: false };
  const result = await submit(req, order, options);
  assert.equal(result.status, 'processing');
  await assert.rejects(submit(req, order, options), { status: 409 });
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(mock.mock.calls[0].arguments[1].variables.refund, { originalPaymentMethodsRefund: true });
});

test('approval preserves partial items and computes the percentage from the actual payment', async t => {
  t.mock.method(redis, 'get', async () => JSON.stringify({ rules: { mode: 'enforce', requireSupervisorAbovePercent: 25 } }));
  t.mock.method(axios, 'get', async url => ({ data: url.endsWith('/refunds.json') ? { refunds: [] }
    : { order: { id: 123, total_price: '100', line_items: [{ id: 2 }] } } }));
  let saved;
  t.mock.method(PendingRefund, 'create', async data => { saved = data; return { id: 'pending' }; });
  const req = { tenant, user: { role: 'brand_user' }, body: { orderId: 123, lineItems: [{ lineItemId: 2, amount: 40 }] } };
  const res = { locals: {}, status(code) { this.code = code; return this; }, json() {} };
  await buildRefundContext(req, res, () => {});
  applyRefundRules(req, res, () => {});
  await refundOrderByPhone(req, res);
  assert.equal(res.code, 202);
  assert.equal(saved.payload.amount, 40);
  assert.deepEqual(saved.payload.lineItems, req.body.lineItems);
  assert.equal(saved.payload.orderId, '123');
  req.body.amount = 5;
  await buildRefundContext(req, res, () => assert.fail('Mismatched amount should fail'));
  assert.equal(res.code, 400);
});

test('ledger asks the loyalty service for the order customer by their Shopify id', async t => {
  t.mock.method(support, 'readOrder', async () => ({ customer: { id: 'gid://shopify/Customer/24480329531552' } }));
  const ledger = t.mock.method(loyalty, 'getCashbackLedger', async () => ({ enrolled: true, entries: [] }));
  const res = response();
  await controller.getLedger({ tenant, query: {}, params: { orderId: '1' } }, res);
  assert.deepEqual(ledger.mock.calls[0].arguments, [tenant, '24480329531552']);
  assert.equal(res.body.enrolled, true);
});

test('ledger turns loyalty failures into a clear status without leaking details', async t => {
  t.mock.method(support, 'readOrder', async () => ({ customer: { id: 'gid://shopify/Customer/1' } }));
  t.mock.method(loyalty, 'getCashbackLedger', async () => {
    throw new loyalty.LoyaltyError('The cashback service rejected the portal credentials (token expired or invalid).', 502, 'auth');
  });
  const res = response();
  await controller.getLedger({ tenant, query: {}, params: { orderId: '1' } }, res);
  assert.equal(res.code, 502);
  assert.match(res.body.error, /rejected the portal credentials/);
});

test('cancel and refund accepts a partial amount and keeps the full-refund quote check for the rest', async t => {
  t.mock.method(support, 'readOrder', async () => ({ refundable: 500, updatedAt: 'v', canCancel: true, currency: 'INR' }));
  const base = { reason: 'CUSTOMER', refund: true, restock: true, notify: false, updatedAt: 'v' };
  const run = async body => {
    const req = { tenant, params: { orderId: '1' }, user: { role: 'brand_user' }, body: { ...base, ...body } };
    const res = response();
    let next = false;
    await controller.prepareCancellation(req, res, () => { next = true; });
    return { req, res, next };
  };
  const partial = await run({ amount: 200.5 });
  assert.equal(partial.next, true);
  assert.equal(partial.req.cancellation.amount, 200.5);
  assert.equal(partial.req.cancellation.partial, true);
  assert.equal(partial.req.body.amount, 200.5);
  const full = await run({ amount: 500 });
  assert.equal(full.req.cancellation.partial, false);
  assert.equal((await run({ amount: 0 })).res.code, 400);
  assert.equal((await run({ amount: -5 })).res.code, 400);
  assert.equal((await run({ amount: 10.123 })).res.code, 400);
  assert.equal((await run({ amount: 500.01 })).res.code, 409);
  assert.equal((await run({ amount: 100, updatedAt: 'stale' })).res.code, 409);
});

function cancellationFixture(t, { cancelResult } = {}) {
  const { submit } = require('../services/orderCancellation');
  const calls = [];
  t.mock.method(axios, 'post', async (url, body) => {
    calls.push(['cancel', body.variables.refund]);
    if (cancelResult instanceof Error) throw cancelResult;
    return { data: { data: { orderCancel: cancelResult || { job: { id: 'job-1', done: false }, orderCancelUserErrors: [] } } } };
  });
  const record = { amount: 200, saves: 0, deleted: false, async save() { this.saves += 1; }, async deleteOne() { this.deleted = true; } };
  t.mock.method(Cancellation, 'create', async data => Object.assign(record, data));
  const req = { tenant, user: { _id: 'actor' }, body: { orderId: '1' } };
  const order = { refundable: 500, totalRefundedSet: { shopMoney: { amount: '0' } } };
  const options = { refund: true, partial: true, amount: 200, reason: 'CUSTOMER', restock: true, notify: false, note: 'n' };
  return { submit, calls, record, req, order, options };
}

test('partial cancellation refunds first, then cancels without a refund', async t => {
  const { submit, calls, record, req, order, options } = cancellationFixture(t);
  const refunded = [];
  const result = await submit(req, order, options, {
    refundAmount: async (shop, orderId, amount) => { refunded.push([orderId, amount, calls.length]); },
  });
  assert.deepEqual(refunded, [['1', 200, 0]], 'the refund must happen before any cancel call');
  assert.deepEqual(calls, [['cancel', { originalPaymentMethodsRefund: false }]]);
  assert.equal(result.status, 'processing');
  assert.equal(result.partial, true);
  assert.equal(record.phase, 'cancelling');
  assert.equal(record.amount, 200);
});

test('a refund Shopify rejects outright cancels nothing and frees the order', async t => {
  const { submit, calls, record, req, order, options } = cancellationFixture(t);
  await assert.rejects(submit(req, order, options, {
    refundAmount: async () => { throw Object.assign(new Error('bad'), { response: { code: 422 } }); },
  }), { status: 422, message: /not cancelled/ });
  assert.equal(calls.length, 0);
  assert.equal(record.deleted, true);
});

test('an uncertain refund result keeps the reservation for review and never cancels', async t => {
  const { submit, calls, record, req, order, options } = cancellationFixture(t);
  await assert.rejects(submit(req, order, options, {
    refundAmount: async () => { throw new Error('socket hang up'); },
  }), { status: 502, message: /uncertain/ });
  assert.equal(calls.length, 0);
  assert.equal(record.deleted, false);
  assert.equal(record.status, 'review');
});

test('if the cancel step fails after the refund, the record stays in review for a retry', async t => {
  const { submit, record, req, order, options } = cancellationFixture(t, { cancelResult: new Error('timeout') });
  await assert.rejects(submit(req, order, options, { refundAmount: async () => {} }), { status: 502, message: /refund was issued/ });
  assert.equal(record.deleted, false);
  assert.equal(record.status, 'review');
  assert.equal(record.phase, 'cancelling');
});

test('retrying a cancellation only runs the cancel step, and only for a refunded partial record', async t => {
  const { retryCancel } = require('../services/orderCancellation');
  const calls = [];
  t.mock.method(Cancellation, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(axios, 'post', async (url, body) => {
    if (body.variables.refund) {
      calls.push(body.variables.refund);
      return { data: { data: { orderCancel: { job: { id: 'job-2', done: false }, orderCancelUserErrors: [] } } } };
    }
    // the order read that decides whether the cancel step may run
    return { data: { data: { order: {
      id: 'o', name: '#1', updatedAt: 'v', cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED',
      totalReceivedSet: { shopMoney: { amount: '500', currencyCode: 'INR' } },
      totalRefundedSet: { shopMoney: { amount: '200' } }, fulfillments: [], shippingAddress: null,
    } } } };
  });
  const record = { _id: 'r', orderId: '1', status: 'review', partial: true, phase: 'cancelling', refund: true,
    amount: 200, reason: 'CUSTOMER', async save() {} };
  const result = await retryCancel({ tenant }, record);
  assert.deepEqual(calls, [{ originalPaymentMethodsRefund: false }]);
  assert.equal(result.status, 'processing');
  await assert.rejects(retryCancel({ tenant }, { ...record, status: 'processing' }), { status: 409 });
  await assert.rejects(retryCancel({ tenant }, { ...record, partial: false }), { status: 409 });
  await assert.rejects(retryCancel({ tenant }, null), { status: 409 });
});

test('paid cancellations without refund require admin access and all cancellations require a fresh quote', async t => {
  t.mock.method(support, 'readOrder', async () => ({ refundable: 500, updatedAt: 'new', canCancel: true }));
  const req = { tenant, params: { orderId: '1' }, user: { role: 'brand_user' },
    body: { reason: 'CUSTOMER', refund: false, restock: true, notify: true, amount: 500, updatedAt: 'old' } };
  const res = response();
  await controller.prepareCancellation(req, res);
  assert.equal(res.code, 403);
  req.body.refund = true;
  await controller.prepareCancellation(req, res);
  assert.equal(res.code, 409);
  req.body.updatedAt = 'new';
  let proceeded = false;
  await controller.prepareCancellation(req, res, () => { proceeded = true; });
  assert.equal(proceeded, true);
  assert.equal(req.cancellation.amount, 500);
});

test('customer_support_agent may cancel without a refund but never refund or edit the address', async t => {
  t.mock.method(support, 'readOrder', async () => ({ refundable: 500, updatedAt: 'v', canCancel: true }));
  const res = response();
  const req = { tenant, params: { orderId: '1' }, user: { role: 'customer_support_agent' },
    body: { reason: 'CUSTOMER', refund: true, restock: true, notify: true, amount: 500, updatedAt: 'v' } };
  await controller.prepareCancellation(req, res, () => assert.fail('must not reach the refund pipeline'));
  assert.equal(res.code, 403);
  // refund:false passes the role check and the paid-order check (cancelOrder), reaching submit
  t.mock.method(Cancellation, 'findOne', async () => null);
  req.body.refund = false;
  const res2 = response();
  await controller.prepareCancellation(req, res2).catch(() => {});
  assert.notEqual(res2.code, 403);
  const editRes = response();
  await controller.edit({ tenant, params: { orderId: '1' }, user: { role: 'customer_support_agent' },
    body: { updatedAt: 'v', shippingAddress: { address1: 'x' } } }, editRes);
  assert.equal(editRes.code, 403);
});

test('a completed Shopify job alone does not prove a refund succeeded', async t => {
  const { reconcile } = require('../services/orderCancellation');
  mockShopify(t, { job: { done: true } });
  const record = { status: 'processing', updatedAt: new Date(), refund: true, amount: 100, previousRefunded: 0 };
  const order = { cancelledAt: 'now', totalRefundedSet: { shopMoney: { amount: '0' } } };
  const result = await reconcile(tenant, record, order);
  assert.equal(result.status, 'processing');
});
