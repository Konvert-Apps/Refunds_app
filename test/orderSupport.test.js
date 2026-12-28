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
const WebhookEvent = require('../models/webhookEvent');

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
    customerId: 123, note: 'Updated', shippingAddress: { address1: 'Street', city: 'Delhi', countryCode: 'IN', id: 'x' },
  });
  assert.deepEqual(mock.mock.calls[0].arguments[1].variables.input, {
    id: 'gid://shopify/Order/1', note: 'Updated',
    shippingAddress: { address1: 'Street', city: 'Delhi', countryCode: 'IN' },
  });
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

test('ledger only returns events verified for this customer at the selected shop', async t => {
  t.mock.method(support, 'readOrder', async () => ({ customer: { id: 'customer-A', email: 'A@example.com' } }));
  t.mock.method(WebhookEvent, 'find', filter => {
    assert.equal(filter.email, 'a@example.com');
    return {
      sort() { return this; }, limit() { return this; }, select() { return this; },
      lean() { return [{ orderId: 1, adjustedPoint: 10, currentPoint: 20 }, { orderId: 2 }, { orderId: 3 }]; },
    };
  });
  mockShopify(t, { nodes: [
    { id: 'gid://shopify/Order/1', customer: { id: 'customer-A' }, name: '#1' },
    { id: 'gid://shopify/Order/2', customer: { id: 'customer-B' } },
    null,
  ] });
  const res = response();
  await controller.getLedger({ tenant, query: {}, params: { orderId: '1' } }, res);
  assert.deepEqual(res.body.entries.map(entry => entry.order), ['#1']);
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

test('a completed Shopify job alone does not prove a refund succeeded', async t => {
  const { reconcile } = require('../services/orderCancellation');
  mockShopify(t, { job: { done: true } });
  const record = { status: 'processing', updatedAt: new Date(), refund: true, amount: 100, previousRefunded: 0 };
  const order = { cancelledAt: 'now', totalRefundedSet: { shopMoney: { amount: '0' } } };
  const result = await reconcile(tenant, record, order);
  assert.equal(result.status, 'processing');
});
