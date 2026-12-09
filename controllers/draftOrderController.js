const draftService = require("../services/draftOrderService");
const { describeForbidden } = require("../utils/shopifyErrors");
const { logUserAudit } = require("../utils/logUserAudit");

const DRAFT_ID_PATTERN = /^\d+$/;

// Maps a draftOrderService failure to an HTTP response.
function sendFailure(res, outcome) {
  switch (outcome.status) {
    case "forbidden":
      return res.status(403).json({ error: describeForbidden(outcome.error) });
    case "invalid":
      return res.status(422).json({ error: outcome.error, details: outcome.details || null });
    case "not_found":
      return res.status(404).json({ error: outcome.error });
    default:
      return res.status(502).json({
        error: "Failed to reach Shopify.",
        details: { message: outcome.error || null, graphqlErrors: outcome.details || null },
      });
  }
}

// Wraps a handler with the guards every endpoint needs.
function handler(fn, { needsId = false } = {}) {
  return async (req, res) => {
    // platform_admin/user_admin can send `x-tenant-id: ALL`, in which case
    // tenantMiddleware intentionally leaves req.tenant unset.
    if (!req.tenant) {
      return res.status(400).json({ error: "Select a specific store to manage draft orders." });
    }
    if (needsId && !DRAFT_ID_PATTERN.test(String(req.params.id || ""))) {
      return res.status(400).json({ error: "Invalid draft order id." });
    }
    try {
      return await fn(req, res);
    } catch (err) {
      console.error(`[draftOrders] ${req.method} ${req.originalUrl} failed:`, err.message);
      return res.status(500).json({ error: "Internal Server Error" });
    }
  };
}

function audit(req, action, draftOrder, detail) {
  return logUserAudit({
    action,
    actorId: req.user?._id,
    tenantId: req.tenant?._id || null,
    req,
    meta: {
      draftOrderId: draftOrder?.id != null ? String(draftOrder.id) : String(req.params?.id || ""),
      draftOrderName: draftOrder?.name || undefined,
      detail,
    },
  });
}

exports.listDraftOrders = handler(async (req, res) => {
  const outcome = await draftService.listDraftOrders({
    tenant: req.tenant,
    search: req.query.q,
    limit: req.query.limit,
    cursor: req.query.cursor,
  });
  if (!outcome.ok) return sendFailure(res, outcome);
  return res.status(200).json({ draftOrders: outcome.draftOrders, pageInfo: outcome.pageInfo });
});

exports.searchProducts = handler(async (req, res) => {
  const outcome = await draftService.searchProducts({
    tenant: req.tenant,
    search: req.query.q,
    limit: req.query.limit,
  });
  if (!outcome.ok) return sendFailure(res, outcome);
  return res.status(200).json({ products: outcome.products });
});

exports.searchCustomers = handler(async (req, res) => {
  const outcome = await draftService.searchCustomers({
    tenant: req.tenant,
    search: req.query.q,
    limit: req.query.limit,
  });
  if (!outcome.ok) return sendFailure(res, outcome);
  return res.status(200).json({ customers: outcome.customers });
});

exports.calculateDraftOrder = handler(async (req, res) => {
  const built = draftService.buildDraftOrderInput(req.body, { requireLineItems: false });
  if (built.error) return res.status(400).json({ error: built.error });

  // Shopify rejects an empty calculation; an empty cart simply totals zero.
  if (built.input.lineItems.length === 0) {
    return res.status(200).json({ calculated: null });
  }

  const outcome = await draftService.calculateDraftOrder({ tenant: req.tenant, input: built.input });
  if (!outcome.ok) return sendFailure(res, outcome);
  return res.status(200).json({ calculated: outcome.calculated });
});

exports.createDraftOrder = handler(async (req, res) => {
  const built = draftService.buildDraftOrderInput(req.body);
  if (built.error) return res.status(400).json({ error: built.error });

  const outcome = await draftService.createDraftOrder({ tenant: req.tenant, input: built.input });
  if (!outcome.ok) return sendFailure(res, outcome);

  await audit(req, "DRAFT_ORDER_CREATED", outcome.draftOrder);
  return res.status(201).json({ draftOrder: outcome.draftOrder });
});

exports.getDraftOrder = handler(
  async (req, res) => {
    const outcome = await draftService.getDraftOrder({ tenant: req.tenant, id: req.params.id });
    if (!outcome.ok) return sendFailure(res, outcome);
    return res.status(200).json({ draftOrder: outcome.draftOrder });
  },
  { needsId: true }
);

exports.updateDraftOrder = handler(
  async (req, res) => {
    const built = draftService.buildDraftOrderInput(req.body);
    if (built.error) return res.status(400).json({ error: built.error });

    const outcome = await draftService.updateDraftOrder({
      tenant: req.tenant,
      id: req.params.id,
      input: built.input,
    });
    if (!outcome.ok) return sendFailure(res, outcome);

    await audit(req, "DRAFT_ORDER_UPDATED", outcome.draftOrder);
    return res.status(200).json({ draftOrder: outcome.draftOrder });
  },
  { needsId: true }
);

exports.deleteDraftOrder = handler(
  async (req, res) => {
    const outcome = await draftService.deleteDraftOrder({ tenant: req.tenant, id: req.params.id });
    if (!outcome.ok) return sendFailure(res, outcome);

    await audit(req, "DRAFT_ORDER_DELETED", null);
    return res.status(200).json({ deletedId: outcome.deletedId });
  },
  { needsId: true }
);

exports.completeDraftOrder = handler(
  async (req, res) => {
    const paymentPending = req.body?.paymentPending === true;
    const outcome = await draftService.completeDraftOrder({
      tenant: req.tenant,
      id: req.params.id,
      paymentPending,
    });
    if (!outcome.ok) return sendFailure(res, outcome);

    await audit(req, "DRAFT_ORDER_COMPLETED", outcome.draftOrder, paymentPending ? "payment due later" : "paid");
    return res.status(200).json({ draftOrder: outcome.draftOrder });
  },
  { needsId: true }
);

exports.sendDraftOrderInvoice = handler(
  async (req, res) => {
    const outcome = await draftService.sendDraftOrderInvoice({
      tenant: req.tenant,
      id: req.params.id,
      email: {
        to: req.body?.to,
        subject: req.body?.subject,
        message: req.body?.message,
      },
    });
    if (!outcome.ok) return sendFailure(res, outcome);

    await audit(req, "DRAFT_ORDER_INVOICE_SENT", outcome.draftOrder);
    return res.status(200).json({ draftOrder: outcome.draftOrder });
  },
  { needsId: true }
);

exports.getDraftOrderTimeline = handler(
  async (req, res) => {
    const outcome = await draftService.getDraftOrderTimeline({
      tenant: req.tenant,
      id: req.params.id,
      limit: req.query.limit,
      cursor: req.query.cursor,
    });
    if (!outcome.ok) return sendFailure(res, outcome);
    return res.status(200).json({ events: outcome.events, pageInfo: outcome.pageInfo });
  },
  { needsId: true }
);
