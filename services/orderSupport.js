const { runGraphql, toGid, toNumericId } = require('./shopifyGraphql');

async function request(tenant, query, variables, rootField, mutation = false) {
  const response = await runGraphql({ tenant, query, variables, rootField, mutation });
  if (!response.ok) {
    const status = { forbidden: 403, invalid: 422, unavailable: 502 }[response.status];
    throw Object.assign(new Error(response.error), { status });
  }
  if (!response.result) throw Object.assign(new Error('Record unavailable in this shop.'), { status: 404 });
  return response.result;
}

const shipmentFields = `status displayStatus deliveredAt estimatedDeliveryAt
  trackingInfo { company number url }`;
const addressFields = 'firstName lastName phone company address1 address2 city provinceCode zip countryCodeV2';
const orderFields = `id name updatedAt cancelledAt note displayFinancialStatus displayFulfillmentStatus
  customer { id displayName email phone }
  shippingAddress { ${addressFields} }
  totalReceivedSet { shopMoney { amount currencyCode } }
  totalRefundedSet { shopMoney { amount } }
  fulfillments { ${shipmentFields} }`;

async function readOrder(tenant, id) {
  const order = await request(tenant, `query SupportOrder($id: ID!) {
    order(id: $id) { ${orderFields} }
  }`, { id: toGid('Order', id) }, 'order');
  const received = order.totalReceivedSet.shopMoney;
  const refundable = Math.max(0, Math.round((Number(received.amount) -
    Number(order.totalRefundedSet.shopMoney.amount)) * 100) / 100);
  const address = order.shippingAddress;
  return {
    ...order,
    shippingAddress: address && { ...address, countryCode: address.countryCodeV2 },
    refundable,
    currency: received.currencyCode,
    canCancel: !order.cancelledAt && ['UNFULFILLED', 'ON_HOLD', 'SCHEDULED'].includes(order.displayFulfillmentStatus),
  };
}

async function history(tenant, customerId, filters) {
  const terms = ['customer_id:' + toNumericId(customerId)];
  for (const [field, operator] of [['from', '>='], ['to', '<=']]) {
    const date = filters[field];
    if (!date) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) {
      throw Object.assign(new Error('Enter a valid date.'), { status: 400 });
    }
    terms.push('created_at:' + operator + date + (field === 'from' ? 'T00:00:00Z' : 'T23:59:59Z'));
  }
  const result = await request(tenant, `query History($q: String!, $after: String) {
    orders(first: 12, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      nodes { id name createdAt cancelledAt displayFinancialStatus
        fulfillments { deliveredAt }
        lineItems(first: 100) { nodes { name sku quantity } pageInfo { hasNextPage } }
      }
    }
  }`, { q: terms.join(' '), after: filters.cursor || null }, 'orders');
  const product = String(filters.product || '').trim().toLowerCase();
  const orders = result.nodes.filter(order => !product || order.lineItems.nodes.some(item =>
    [item.name, item.sku].some(value => value?.toLowerCase().includes(product))
  ));
  return {
    orders,
    truncatedItems: result.nodes.some(order => order.lineItems.pageInfo.hasNextPage),
    next: result.pageInfo.hasNextPage ? result.pageInfo.endCursor : null,
  };
}

async function duplicate(tenant, id) {
  const order = await request(tenant, `query Duplicate($id: ID!) {
    order(id: $id) {
      name currencyCode customer { id displayName email phone }
      lineItems(first: 100) {
        pageInfo { hasNextPage }
        nodes { name quantity variant { id title sku price availableForSale inventoryPolicy inventoryQuantity } }
      }
    }
  }`, { id: toGid('Order', id) }, 'order');
  if (order.lineItems.pageInfo.hasNextPage) {
    throw Object.assign(new Error('This order exceeds the 100-item draft limit.'), { status: 422 });
  }
  const lines = [];
  const skipped = [];
  const quantities = new Map();
  for (const item of order.lineItems.nodes) {
    const variant = item.variant;
    const quantity = (quantities.get(variant?.id) || 0) + item.quantity;
    if (!variant?.availableForSale || (variant.inventoryPolicy === 'DENY' &&
        variant.inventoryQuantity != null && quantity > variant.inventoryQuantity)) {
      skipped.push(item.name);
      continue;
    }
    quantities.set(variant.id, quantity);
    lines.push({
      variantId: variant.id, title: item.name, variantTitle: variant.title, sku: variant.sku,
      price: variant.price, quantity: item.quantity, imageUrl: null, taxable: true, requiresShipping: true,
    });
  }
  const customer = order.customer && { ...order.customer, name: order.customer.displayName };
  return { source: order.name, customer, lines, skipped, currency: tenant.currency || order.currencyCode || 'INR' };
}

async function updateOrder(tenant, id, body) {
  const input = { id: toGid('Order', id) };
  if (typeof body.note === 'string') input.note = body.note.trim();
  if (body.shippingAddress) {
    const address = {};
    for (const key of ['firstName', 'lastName', 'phone', 'company', 'address1', 'address2', 'city', 'provinceCode', 'zip', 'countryCode']) {
      const value = body.shippingAddress[key];
      if (typeof value === 'string') address[key] = value.trim();
    }
    if (!address.firstName && !address.lastName) {
      throw Object.assign(new Error('Enter the recipient name.'), { status: 422 });
    }
    if (!address.address1 || !address.city || !/^[A-Z]{2}$/.test(address.countryCode)) {
      throw Object.assign(new Error('Enter a street address, city and two-letter country code.'), { status: 422 });
    }
    if (address.phone) {
      const digits = address.phone.replace(/\D/g, '').length;
      if (!/^\+?[0-9 ()-]+$/.test(address.phone) || digits < 7 || digits > 15) {
        throw Object.assign(new Error('Enter a valid phone number (7 to 15 digits).'), { status: 422 });
      }
    }
    input.shippingAddress = address;
  }
  if (!input.shippingAddress && input.note === undefined) {
    throw Object.assign(new Error('Provide a shipping address or an order note.'), { status: 422 });
  }
  return request(tenant, `mutation EditOrder($input: OrderInput!) {
    orderUpdate(input: $input) { order { id name } userErrors { field message } }
  }`, { input }, 'orderUpdate', true);
}

async function cancelOrder(tenant, orderId, options) {
  return request(tenant, `mutation Cancel($id: ID!, $refund: OrderCancelRefundMethodInput!,
      $reason: OrderCancelReason!, $notify: Boolean!, $restock: Boolean!, $note: String) {
    orderCancel(orderId: $id, refundMethod: $refund, reason: $reason,
      notifyCustomer: $notify, restock: $restock, staffNote: $note) {
      job { id done }
      orderCancelUserErrors { message }
    }
  }`, {
    id: toGid('Order', orderId), refund: { originalPaymentMethodsRefund: options.refund },
    reason: options.reason, restock: options.restock, notify: options.notify, note: options.note,
  }, 'orderCancel');
}

module.exports = { readOrder, history, duplicate, updateOrder, cancelOrder, request };

