const Cancellation = require('../models/orderCancellationModel');
const RefundStat = require('../models/refundStatModel');
const { logUserAudit } = require('../utils/logUserAudit');
const { request, readOrder, cancelOrder } = require('./orderSupport');

function summary(record) {
  return record && {
    status: record.status, refund: record.refund, amount: record.amount, currency: record.currency,
    partial: !!record.partial, phase: record.phase || null,
  };
}

async function recordRefund(record) {
  const { tenant, customerKey: customer, orderId, actor, amount, orderName, customerName, note } = record;
  const partial = !!record.partial;
  const key = { tenant, customer };
  // Reserve the customer row, then conditionally append exactly one attempt even across workers.
  await RefundStat.updateOne(key, { $setOnInsert: { user: actor } }, { upsert: true });
  await RefundStat.updateOne({ ...key, cancellationIds: { $ne: orderId } }, {
    $addToSet: { cancellationIds: orderId },
    $inc: { successCount: 1, totalCount: 1 },
    $set: { user: actor, lastRefundAt: new Date(), lastOrderId: orderId, lastAmount: amount,
      lastOutcome: 'SUCCESS', lastPartial: partial },
    $push: { attempts: { $each: [{ at: new Date(), action: 'cancelRefund', outcome: 'SUCCESS',
      actor, orderId, orderName, customerName, note, amount, partial }], $slice: -25 } },
  });
}

// Shared tail of a finished cancellation: ledger entry, status flip, audit row.
async function complete(record) {
  if (record.refund) await recordRefund(record);
  const changed = await Cancellation.updateOne({ _id: record._id, status: { $in: ['processing', 'review'] } },
    { $set: { status: 'completed' } });
  if (changed.modifiedCount) {
    await logUserAudit({
      actorId: record.actor, tenantId: record.tenant,
      action: record.refund ? 'ORDER_CANCELLED_AND_REFUNDED' : 'ORDER_CANCELLED',
      meta: { orderId: record.orderId, orderName: record.orderName, reason: record.reason,
        detail: record.partial ? 'partial refund ' + record.amount : undefined },
    });
  }
  record.status = 'completed';
  return summary(record);
}

async function reconcile(tenant, record, order) {
  if (!record || record.status !== 'processing') return summary(record);
  const job = await request(tenant, 'query Status($id: ID!) { job(id: $id) { done } }',
    { id: record.jobId }, 'job');
  if (!job.done) return summary(record);
  const current = order?.cancelledAt ? order : await readOrder(tenant, record.orderId);
  // For a partial cancellation the refund was issued first, so the delta is still `amount`.
  const refunded = Number(current.totalRefundedSet.shopMoney.amount) - record.previousRefunded;
  if (!current.cancelledAt || (record.refund && Math.abs(refunded - record.amount) > 0.001)) {
    if (Date.now() - record.updatedAt.getTime() < 120000) return summary(record);
    const changed = await Cancellation.updateOne({ _id: record._id, status: 'processing' },
      { $set: { status: 'review' } });
    record.status = changed.modifiedCount ? 'review' : 'completed';
    return summary(record);
  }
  return complete(record);
}

// Shopify rejected the request outright (4xx): nothing happened, so nothing needs reviewing.
function definitiveRejection(err) {
  const code = Number(err?.response?.code ?? err?.response?.status ?? err?.status);
  return code >= 400 && code < 500;
}

function lazyRefundAmount() {
  // Required lazily: refundsController requires this module.
  return require('../controllers/refundsController').refundAmountOnly;
}

async function startCancel(record, tenant, orderId, options) {
  const result = await cancelOrder(tenant, orderId, options);
  if (result.orderCancelUserErrors?.length && !result.job) {
    throw Object.assign(new Error(result.orderCancelUserErrors.map(error => error.message).join('; ')), { status: 422 });
  }
  if (!result.job?.id) throw new Error('Shopify did not return a cancellation job.');
  record.jobId = result.job.id;
  record.status = 'processing';
  record.phase = 'cancelling';
  await record.save();
  return summary(record);
}

async function submit(req, order, options, deps = {}) {
  const tenant = req.tenant;
  const orderId = String(req.body.orderId);
  const customer = order.customer;
  const key = customer?.phone ? 'phone:' + customer.phone :
    customer?.email ? 'email:' + customer.email.toLowerCase() : 'order:' + orderId;
  const partial = !!(options.refund && options.partial);
  let record;
  try {
    record = await Cancellation.create({
      tenant: tenant._id, actor: req.user._id, orderId, orderName: order.name,
      status: 'submitting', refund: options.refund, partial,
      phase: partial ? 'refunding' : 'cancelling',
      amount: options.refund ? (options.amount ?? order.refundable) : 0,
      previousRefunded: Number(order.totalRefundedSet.shopMoney.amount),
      currency: order.currency, customerKey: req.ruleContext?.meta?.customerKey || key,
      customerName: customer?.displayName, note: options.note, reason: options.reason,
      restock: options.restock, notify: options.notify,
    });
  } catch (err) {
    if (err.code === 11000) throw Object.assign(new Error('A cancellation already exists for this order. Refresh its details.'), { status: 409 });
    throw err;
  }

  // Shopify can only cancel with a FULL refund, so a partial one is refunded first (a failure
  // here never leaves a cancelled, unrefunded order) and the order is then cancelled without refund.
  if (partial) {
    try {
      await (deps.refundAmount || lazyRefundAmount())(tenant, orderId, record.amount, options.note);
    } catch (err) {
      if (definitiveRejection(err)) {
        await record.deleteOne();
        throw Object.assign(new Error('Shopify rejected the refund, so the order was not cancelled.'), { status: 422 });
      }
      record.status = 'review';
      await record.save();
      throw Object.assign(new Error('Refund status is uncertain. Check Shopify before taking further action.'), { status: 502 });
    }
    record.phase = 'cancelling';
    await record.save();
  }

  try {
    return await startCancel(record, tenant, orderId, partial ? { ...options, refund: false } : options);
  } catch (err) {
    if (partial) {
      // The refund already went through: keep the record so the cancel step can be retried.
      record.status = 'review';
      await record.save();
      throw Object.assign(new Error(err.status === 422
        ? 'The refund was issued but Shopify could not cancel the order: ' + err.message + ' Retry the cancellation.'
        : 'The refund was issued but the cancellation did not complete. Retry the cancellation.'), { status: 502 });
    }
    if (err.status === 422) {
      await record.deleteOne();
      throw err;
    }
    // A timeout can occur after Shopify accepted the mutation. Keep the reservation.
    record.status = 'review';
    await record.save();
    throw Object.assign(new Error('Cancellation status is uncertain. Check Shopify before taking further action.'), { status: 502 });
  }
}

// Re-run only the cancel step of a partial cancellation whose refund already succeeded.
async function retryCancel(req, record) {
  if (!record || record.status !== 'review' || !record.partial || record.phase !== 'cancelling') {
    throw Object.assign(new Error('There is no failed cancellation to retry for this order.'), { status: 409 });
  }
  const tenant = req.tenant;
  const order = await readOrder(tenant, record.orderId);
  if (order.cancelledAt) {
    // The earlier attempt did reach Shopify. Just finish the bookkeeping.
    return complete(record);
  }
  if (!order.canCancel) {
    throw Object.assign(new Error('This order can no longer be cancelled. Check it in Shopify.'), { status: 409 });
  }
  const claimed = await Cancellation.updateOne({ _id: record._id, status: 'review' }, { $set: { status: 'submitting' } });
  if (!claimed.modifiedCount) throw Object.assign(new Error('This cancellation is already being retried.'), { status: 409 });
  try {
    return await startCancel(record, tenant, record.orderId, {
      refund: false, reason: record.reason, restock: record.restock !== false, notify: !!record.notify,
      note: record.note || '',
    });
  } catch (err) {
    record.status = 'review';
    await record.save();
    throw Object.assign(new Error(err.status === 422 ? err.message : 'The cancellation did not complete. Try again.'),
      { status: err.status === 422 ? 422 : 502 });
  }
}

async function refreshPending() {
  const Tenant = require('../models/tenantModel');
  const stale = new Date(Date.now() - 120000);
  await Cancellation.updateMany({ status: 'submitting', updatedAt: { $lt: stale } }, { $set: { status: 'review' } });
  const records = await Cancellation.find({ status: 'processing' }).sort({ lastCheckedAt: 1 }).limit(20);
  for (const record of records) {
    try {
      await Cancellation.updateOne({ _id: record._id, status: 'processing' },
        { $set: { lastCheckedAt: new Date() } }, { timestamps: false });
      const tenant = await Tenant.findById(record.tenant);
      if (!tenant) continue;
      await reconcile(tenant, record);
    } catch (error) {
      console.warn('Unable to check Shopify cancellation:', error.message);
    }
  }
}

function startReconciliation() {
  let running = false;
  const timer = setInterval(async () => {
    if (running || Cancellation.db.readyState !== 1) return;
    running = true;
    try {
      await refreshPending();
    } catch (error) {
      console.warn('Cancellation reconciliation failed:', error.message);
    } finally {
      running = false;
    }
  }, 30000);
  timer.unref();
}

module.exports = { submit, reconcile, retryCancel, startReconciliation };
