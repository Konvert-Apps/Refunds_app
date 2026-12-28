const { Types } = require('mongoose');
const support = require('../services/orderSupport');
const cancellations = require('../services/orderCancellation');
const Cancellation = require('../models/orderCancellationModel');
const WebhookEvent = require('../models/webhookEvent');
const { toGid, toNumericId } = require('../services/shopifyGraphql');
const { logUserAudit } = require('../utils/logUserAudit');
const { can } = require('../utils/roles');

function handler(fn) {
  return async (req, res, next) => {
    if (!req.tenant) return res.status(400).json({ error: 'Select a shop first.' });
    if (!/^\d+$/.test(req.params.orderId)) return res.status(400).json({ error: 'Invalid order ID.' });
    try {
      await fn(req, res, next);
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Order support error:', error.message);
      return res.status(500).json({ error: 'Could not complete this order request.' });
    }
  };
}

exports.getSupport = handler(async (req, res) => {
  const { orderId } = req.params;
  const [order, cancellation] = await Promise.all([
    support.readOrder(req.tenant, orderId),
    Cancellation.findOne({ tenant: req.tenant._id, orderId }),
  ]);
  const operation = await cancellations.reconcile(req.tenant, cancellation, order);
  res.json({ order, operation });
});

exports.getHistory = handler(async (req, res) => {
  const order = await support.readOrder(req.tenant, req.params.orderId);
  if (!order.customer?.id) return res.status(422).json({ error: 'This order has no linked customer.' });
  const [history, installation] = await Promise.all([
    support.history(req.tenant, order.customer.id, req.query),
    support.request(req.tenant, 'query Access { currentAppInstallation { accessScopes { handle } } }',
      {}, 'currentAppInstallation').catch(() => null),
  ]);
  const allOrders = installation?.accessScopes?.some(scope => scope.handle === 'read_all_orders') ?? null;
  res.json({ ...history, allOrders });
});

exports.getLedger = handler(async (req, res) => {
  const { customer } = await support.readOrder(req.tenant, req.params.orderId);
  if (!customer?.id || !customer.email) return res.status(422).json({ error: 'No customer email is available for matching rewards.' });
  const filter = { email: customer.email.toLowerCase() };
  if (req.query.cursor) {
    if (!Types.ObjectId.isValid(req.query.cursor)) return res.status(400).json({ error: 'Invalid ledger cursor.' });
    filter._id = { $lt: new Types.ObjectId(req.query.cursor) };
  }
  const rows = await WebhookEvent.find(filter).sort({ _id: -1 }).limit(51)
    .select('adjustedPoint currentPoint type reason orderId createdAtSrc expiryDate').lean();
  const page = rows.slice(0, 50);
  const ids = [...new Set(page.map(row => toGid('Order', row.orderId)))];
  const verified = new Map();
  // Legacy webhooks have no tenant identifier. Match the order and customer in the selected shop.
  if (ids.length) {
    const nodes = await support.request(req.tenant, `query MatchOrders($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Order { id name customer { id } } }
    }`, { ids }, 'nodes');
    for (const node of nodes) {
      if (node?.customer?.id === customer.id) verified.set(toNumericId(node.id), node.name);
    }
  }
  const entries = page.filter(row => verified.has(row.orderId)).map(row => ({
    id: row._id, order: verified.get(row.orderId), type: row.type, reason: row.reason,
    at: row.createdAtSrc, expires: row.expiryDate, change: String(row.adjustedPoint), balance: String(row.currentPoint),
  }));
  res.json({ entries, next: rows.length > 50 ? page[49]._id : null });
});

exports.duplicate = handler(async (req, res) => {
  res.json(await support.duplicate(req.tenant, req.params.orderId));
});

exports.edit = handler(async (req, res) => {
  const order = await support.readOrder(req.tenant, req.params.orderId);
  if (!order.updatedAt || order.updatedAt !== req.body?.updatedAt) {
    return res.status(409).json({ error: 'This order changed. Reload the details before editing.' });
  }
  if (order.cancelledAt || (req.body.shippingAddress && !order.canCancel)) {
    return res.status(409).json({ error: 'Shipping details can only be changed before fulfillment.' });
  }
  const result = await support.updateOrder(req.tenant, req.params.orderId, req.body);
  await logUserAudit({
    actorId: req.user._id, tenantId: req.tenant._id, req, action: 'ORDER_UPDATED',
    meta: { orderId: req.params.orderId, orderName: result.order.name,
      detail: Object.keys(req.body).filter(key => ['note', 'shippingAddress'].includes(key)).join(', ') },
  });
  res.json({ updated: true });
});

exports.prepareCancellation = handler(async (req, res, next) => {
  const { reason, refund, restock, notify, amount, note } = req.body || {};
  if (!['CUSTOMER', 'DECLINED', 'FRAUD', 'INVENTORY', 'OTHER', 'STAFF'].includes(reason) ||
    [refund, restock, notify].some(value => typeof value !== 'boolean')) {
    return res.status(400).json({ error: 'Choose a cancellation reason and confirm the options.' });
  }
  const order = await support.readOrder(req.tenant, req.params.orderId);
  if (!refund && order.refundable > 0 && !can(req.user.role, 'cancelOrder')) {
    return res.status(403).json({ error: 'Only an admin can cancel a paid order without a refund.' });
  }
  if (!order.canCancel || (refund && order.refundable <= 0)) {
    return res.status(409).json({ error: 'This order is no longer eligible for the selected cancellation.' });
  }
  if (!order.updatedAt || amount !== order.refundable || req.body.updatedAt !== order.updatedAt) {
    return res.status(409).json({ error: 'Order details changed. Refresh and review the amount again.' });
  }
  const options = { refund, reason, restock, notify, amount, currency: order.currency, updatedAt: order.updatedAt,
    note: typeof note === 'string' ? note.trim().slice(0, 500) : '' };
  req.body = { orderId: req.params.orderId, amount, note: options.note };
  req.cancellation = options;
  req.supportOrder = order;
  if (refund) return next();
  res.status(202).json({ operation: await cancellations.submit(req, order, options) });
});

