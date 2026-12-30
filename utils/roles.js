// Single source of truth for roles and what each may do.
// The frontend never re-implements this table: /users/me returns `permissions`.

// Current roles. Assignable to users from now on.
const NEW_ROLES = ["global_admin", "brand_admin", "brand_user", "brand_viewer", "customer_support_agent"];

// Store-locked support role: may view orders, cancel an order (no refund) and edit
// the order note. Deliberately absent from `refund` and everything else below.
const SUPPORT_ROLES = ["customer_support_agent"];

// Deprecated roles. Existing users keep them and keep today's access, but they
// can no longer be assigned to anyone.
const LEGACY_ROLES = ["platform_admin", "super_admin", "user_admin", "refund_agent"];

const ALL_ROLES = [...NEW_ROLES, ...LEGACY_ROLES];

// Roles that are not tied to one store: they pick a store with x-tenant-id
// (or ALL). Every other role is locked to its own storeId.
const MULTI_TENANT_ROLES = ["global_admin", "platform_admin", "user_admin"];

// Roles with no storeId of their own.
const STORELESS_ROLES = ["global_admin", "platform_admin"];

const GLOBAL_ADMIN_LIKE = ["global_admin", "platform_admin"];
const LEGACY_ADMINS = ["platform_admin", "super_admin", "user_admin"];

// capability -> roles that have it
const CAPABILITIES = {
  // search orders, order detail + timeline, cashback preview
  viewOrders: ALL_ROLES,
  // process a refund, add an order comment
  refund: [...NEW_ROLES.filter((r) => r !== "brand_viewer" && !SUPPORT_ROLES.includes(r)), ...LEGACY_ROLES],
  // change an order's note (shipping details need `refund`)
  editOrderNote: [...NEW_ROLES.filter((r) => r !== "brand_viewer"), ...LEGACY_ROLES],
  // approve/deny pending refunds, and skip the approval requirement
  approveRefund: ["global_admin", "brand_admin", "super_admin"],
  // cancel an order without refunding it
  cancelOrder: ["global_admin", "brand_admin", "platform_admin", "super_admin", ...SUPPORT_ROLES],
  manageRules: ["global_admin", "brand_admin", "brand_user", ...LEGACY_ADMINS],
  draftOrders: ["global_admin", "brand_admin", "brand_user", ...LEGACY_ADMINS],
  // activity page, refund stats, audit log
  viewActivity: ["global_admin", "brand_admin", "brand_user", "platform_admin", "super_admin"],
  // the audit log table on the Users page (legacy user_admin could always read it)
  viewAudit: ["global_admin", "brand_admin", "brand_user", ...LEGACY_ADMINS],
  manageUsers: ["global_admin", "brand_admin", ...LEGACY_ADMINS],
  manageTenants: ["global_admin", "platform_admin"],
  maintenance: ["global_admin", "platform_admin"],
};

const CAPABILITY_NAMES = Object.keys(CAPABILITIES);

const norm = (role) => String(role || "").toLowerCase();

function can(role, capability) {
  const allowed = CAPABILITIES[capability];
  return Array.isArray(allowed) && allowed.includes(norm(role));
}

function permissionsFor(role) {
  return CAPABILITY_NAMES.filter((cap) => can(role, cap));
}

function isLegacyRole(role) {
  return LEGACY_ROLES.includes(norm(role));
}

function isMultiTenant(role) {
  return MULTI_TENANT_ROLES.includes(norm(role));
}

// Locked to the store in their own account (storeId).
function isStoreLocked(role) {
  return ALL_ROLES.includes(norm(role)) && !isMultiTenant(role);
}

// Roles that never carry a storeId.
function isStoreless(role) {
  return STORELESS_ROLES.includes(norm(role));
}

// Can see platform-level rows (tenant: null) and switch to any store.
function isGlobalAdminLike(role) {
  return GLOBAL_ADMIN_LIKE.includes(norm(role));
}

/**
 * Roles an actor may give to a user they create or edit. Legacy roles are
 * never assignable.
 *  - global_admin / legacy platform_admin: any new role
 *  - brand_admin: brand_user and brand_viewer only
 *  - legacy super_admin / user_admin: brand_user and brand_viewer only
 *    (they could already manage users; they just cannot create admins)
 */
function assignableRolesFor(actorRole) {
  const role = norm(actorRole);
  if (role === "global_admin" || role === "platform_admin") return [...NEW_ROLES];
  if (can(role, "manageUsers")) return ["brand_user", "brand_viewer", ...SUPPORT_ROLES];
  return [];
}

/**
 * Whether `actor` may modify (edit/deactivate) an existing user with
 * `targetRole`. Store scoping is checked separately.
 */
function canManageTarget(actorRole, targetRole) {
  const actor = norm(actorRole);
  const target = norm(targetRole);
  if (actor === "global_admin" || actor === "platform_admin") return true;
  if (!can(actor, "manageUsers")) return false;
  // Legacy store-level admins keep their old reach, except over the roles
  // that can see every store.
  if (actor === "super_admin" || actor === "user_admin") {
    return !["platform_admin", "global_admin"].includes(target);
  }
  // brand_admin: only the roles it may create (plus legacy agents in its store).
  return ["brand_user", "brand_viewer", "refund_agent", ...SUPPORT_ROLES].includes(target);
}

module.exports = {
  NEW_ROLES,
  LEGACY_ROLES,
  ALL_ROLES,
  MULTI_TENANT_ROLES,
  CAPABILITIES,
  can,
  permissionsFor,
  isLegacyRole,
  isMultiTenant,
  isStoreLocked,
  isStoreless,
  isGlobalAdminLike,
  assignableRolesFor,
  canManageTarget,
};
