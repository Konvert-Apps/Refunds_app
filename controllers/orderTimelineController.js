const {
  getOrderEvents,
  getOrderDetail,
  DEFAULT_PAGE_SIZE,
} = require("../services/shopifyOrderEventsService");

// Accepts either a numeric Shopify order id or a full Order GID.
const ORDER_ID_PATTERN = /^(?:gid:\/\/shopify\/Order\/)?\d+$/;

// Shopify reports several unrelated problems as "access denied"; tell them
// apart so the UI never blames the wrong one.
function describeForbidden(detail) {
  const raw = String(detail || "").trim();
  if (/ip restrictions/i.test(raw)) {
    return `Shopify blocked this request because the server's IP address isn't on the app's IP allowlist. (${raw})`;
  }
  if (/read_all_orders/i.test(raw)) {
    return "Shopify denied access to this order's events. Orders older than 60 days require the read_all_orders scope.";
  }
  if (/access denied|required access|access scope/i.test(raw)) {
    return `The Shopify app is missing a permission needed to load this timeline. (${raw})`;
  }
  return raw
    ? `Shopify refused access to this order's timeline. (${raw})`
    : "Shopify refused access to this order's timeline.";
}

exports.describeForbidden = describeForbidden;

/**
 * GET /api/v1/orders/:orderId/timeline
 *
 * Read-only proxy over the Shopify Admin GraphQL `Order` object. The first call
 * returns the order header, its line items (with CDN-resized thumbnails) and
 * the first page of `Order.events` in a single Shopify request; subsequent
 * calls with `?cursor=` page the events only, so "Load more" never refetches
 * the line items or their images.
 */
exports.getOrderTimeline = async (req, res) => {
  // platform_admin/user_admin can send `x-tenant-id: ALL`, in which case
  // tenantMiddleware intentionally leaves req.tenant unset.
  if (!req.tenant) {
    return res.status(400).json({ error: "Select a specific store to view an order timeline." });
  }

  const { orderId } = req.params;
  if (!ORDER_ID_PATTERN.test(String(orderId || ""))) {
    return res.status(400).json({ error: "Invalid orderId." });
  }

  const cursor = req.query.cursor || null;

  try {
    const common = {
      tenant: req.tenant,
      orderId,
      limit: req.query.limit || DEFAULT_PAGE_SIZE,
      useRedisCache: true,
    };

    const result = cursor
      ? await getOrderEvents({ ...common, cursor })
      : await getOrderDetail(common);

    if (result.status === "forbidden") {
      return res.status(403).json({ error: describeForbidden(result.error) });
    }

    if (result.status !== "ok") {
      return res.status(502).json({
        error: "Failed to fetch the order timeline from Shopify.",
        details: {
          message: result.error || null,
          graphqlErrors: result.details || null,
        },
      });
    }

    // `order`/`lineItems` only come back on the first page; the paginated
    // branch returns events alone.
    return res.status(200).json({
      order: result.order || null,
      lineItems: result.lineItems || [],
      hasMoreLineItems: result.hasMoreLineItems === true,
      events: result.events,
      pageInfo: result.pageInfo,
    });
  } catch (err) {
    console.error(`[orderTimeline] failed for order ${orderId}:`, err.message);
    return res.status(500).json({ error: "Internal Server Error" });
  }
};
