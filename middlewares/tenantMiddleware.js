const Tenant = require("../models/tenantModel");
const { isStoreLocked, isMultiTenant } = require("../utils/roles");

/**
 * Middleware to attach tenant context to the request.
 *
 * - Store-locked roles (brand_admin, brand_user, brand_viewer and the legacy
 *   super_admin / refund_agent) are always scoped to their own storeId. They may
 *   not switch stores; a mismatching x-tenant-id header is rejected.
 * - Multi-store roles (global_admin and the legacy platform_admin / user_admin)
 *   must send x-tenant-id; `ALL` leaves req.tenant unset on purpose.
 * - Anything else is refused.
 */
module.exports = async function tenantMiddleware(req, res, next) {
  try {
    const headerTenantId = req.headers["x-tenant-id"];
    const role = req.user?.role || (Array.isArray(req.user?.roles) ? req.user.roles[0] : null);
    const userTenantId = req.user?.storeId || req.user?.tenantId || null; // storeId references Tenant

    if (isStoreLocked(role)) {
      if (!userTenantId) {
        return res.status(403).json({ error: "No tenant assigned to your account" });
      }
      if (headerTenantId && String(headerTenantId) !== String(userTenantId)) {
        return res.status(403).json({ error: "Mismatched tenant. You are not allowed to switch tenants." });
      }
      const tenant = await Tenant.findById(userTenantId);
      if (!tenant) return res.status(404).json({ error: "Assigned tenant not found" });
      req.tenant = tenant;
      return next();
    }

    if (isMultiTenant(role)) {
      if (!headerTenantId) {
        return res.status(400).json({ error: "Tenant ID missing" });
      }
      if (String(headerTenantId).toUpperCase() === "ALL") {
        // Explicitly request all tenants scope: do not attach req.tenant
        return next();
      }
      const tenant = await Tenant.findById(headerTenantId);
      if (!tenant) return res.status(404).json({ error: "Tenant not found" });
      req.tenant = tenant;
      return next();
    }

    return res.status(403).json({ error: "Your account has no valid role" });
  } catch (err) {
    console.error("Tenant resolution failed:", err.message);
    res.status(500).json({ error: "Failed to resolve tenant context" });
  }
};
