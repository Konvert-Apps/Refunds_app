const support = require('../services/orderSupport');
const cancellations = require('../services/orderCancellation');
const loyalty = require('../services/loyaltyService');
const Cancellation = require('../models/orderCancellationModel');
const { toNumericId } = require('../services/shopifyGraphql');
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

// Cashback history comes from the Konvert loyalty app (services/loyaltyService.js).
// LoyaltyError carries an HTTP status, which `handler` turns into a JSON error.
exports.getLedger = handler(async (req, res) => {
  const { customer } = await support.readOrder(req.tenant, req.params.orderId);
  if (!customer?.id) return res.status(422).json({ error: 'This order has no linked customer.' });
  res.json(await loyalty.getCashbackLedger(req.tenant, String(toNumericId(customer.id))));
});

exports.duplicate = handler(async (req, res) => {
  res.json(await support.duplicate(req.tenant, req.params.orderId));
});

exports.edit = handler(async (req, res) => {
  if (req.body?.shippingAddress !== undefined && !can(req.user.role, 'refund')) {
    return res.status(403).json({ error: 'You can edit the order note only.' });
  }
  const order = await support.readOrder(req.tenant, req.params.orderId);
  if (!order.updatedAt || order.updatedAt !== req.body?.updatedAt) {
    return res.status(409).json({ error: 'This order changed. Reload the details before editing.' });
  }
  if (order.cancelledAt) {
    return res.status(409).json({ error: 'A cancelled order can no longer be edited.' });
  }
  const result = await support.updateOrder(req.tenant, req.params.orderId, req.body);
  // Shipping details may be changed after fulfillment too: that updates the Shopify order record only.
  const fulfilled = order.displayFulfillmentStatus !== 'UNFULFILLED';
  await logUserAudit({
    actorId: req.user._id, tenantId: req.tenant._id, req, action: 'ORDER_UPDATED',
    meta: { orderId: req.params.orderId, orderName: result.order.name,
      detail: Object.keys(req.body).filter(key => ['note', 'shippingAddress'].includes(key)).join(', ') +
        (fulfilled ? ' (order already fulfilled)' : '') },
  });
  res.json({ updated: true });
});

exports.prepareCancellation = handler(async (req, res, next) => {
  const { reason, refund, restock, notify, amount, note } = req.body || {};
  if (!['CUSTOMER', 'DECLINED', 'FRAUD', 'INVENTORY', 'OTHER', 'STAFF'].includes(reason) ||
    [refund, restock, notify].some(value => typeof value !== 'boolean')) {
    return res.status(400).json({ error: 'Choose a cancellation reason and confirm the options.' });
  }
  if (refund && !can(req.user.role, 'refund')) {
    return res.status(403).json({ error: 'You do not have permission to refund an order.' });
  }
  const order = await support.readOrder(req.tenant, req.params.orderId);
  if (!refund && order.refundable > 0 && !can(req.user.role, 'cancelOrder')) {
    return res.status(403).json({ error: 'Only an admin can cancel a paid order without a refund.' });
  }
  if (!order.canCancel || (refund && order.refundable <= 0)) {
    return res.status(409).json({ error: 'This order is no longer eligible for the selected cancellation.' });
  }
  // Cancel + refund may refund less than the refundable total (a partial refund). Without a
  // refund the amount is just the quote the agent reviewed and must still match.
  if (refund && (!Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) / 100 !== amount)) {
    return res.status(400).json({ error: 'Enter a refund amount greater than 0 with at most two decimals.' });
  }
  const amountOk = refund ? amount <= order.refundable : amount === order.refundable;
  if (!order.updatedAt || !amountOk || req.body.updatedAt !== order.updatedAt) {
    return res.status(409).json({ error: 'Order details changed. Refresh and review the amount again.' });
  }
  const options = { refund, reason, restock, notify, amount, partial: refund && amount < order.refundable,
    currency: order.currency, updatedAt: order.updatedAt,
    note: typeof note === 'string' ? note.trim().slice(0, 500) : '' };
  req.body = { orderId: req.params.orderId, amount, note: options.note };
  req.cancellation = options;
  req.supportOrder = order;
  if (refund) return next();
  res.status(202).json({ operation: await cancellations.submit(req, order, options) });
});

// Retry only the cancel step of a partial cancellation whose refund already succeeded.
exports.retryCancellation = handler(async (req, res) => {
  const record = await Cancellation.findOne({ tenant: req.tenant._id, orderId: req.params.orderId });
  res.status(202).json({ operation: await cancellations.retryCancel(req, record) });
});

