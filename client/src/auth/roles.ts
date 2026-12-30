// Mirrors the role names in utils/roles.js on the server. What each role may
// do is NOT duplicated here: the server returns `permissions` on /users/me.

export type Capability =
  | 'viewOrders'
  | 'refund'
  | 'editOrderNote'
  | 'approveRefund'
  | 'cancelOrder'
  | 'manageRules'
  | 'draftOrders'
  | 'viewActivity'
  | 'viewAudit'
  | 'manageUsers'
  | 'manageTenants'
  | 'maintenance';

export const NEW_ROLES = ['global_admin', 'brand_admin', 'brand_user', 'brand_viewer', 'customer_support_agent'] as const;
export const LEGACY_ROLES = ['platform_admin', 'super_admin', 'user_admin', 'refund_agent'] as const;
export type RoleName = (typeof NEW_ROLES)[number] | (typeof LEGACY_ROLES)[number];

// Roles that pick a store (or ALL) instead of being locked to their own.
export const MULTI_TENANT_ROLES: string[] = ['global_admin', 'platform_admin', 'user_admin'];

export const ROLE_LABELS: Record<string, string> = {
  global_admin: 'Global Admin',
  brand_admin: 'Brand Admin',
  brand_user: 'Brand User',
  brand_viewer: 'Brand Viewer',
  customer_support_agent: 'Customer Support Agent',
  platform_admin: 'Platform Admin (legacy)',
  super_admin: 'Super Admin (legacy)',
  user_admin: 'User Admin (legacy)',
  refund_agent: 'Refund Agent (legacy)',
};

export const isLegacyRole = (role?: string | null) =>
  (LEGACY_ROLES as readonly string[]).includes(String(role || '').toLowerCase());

export const isMultiTenantRole = (role?: string | null) =>
  MULTI_TENANT_ROLES.includes(String(role || '').toLowerCase());

// Locked to the store on their own account.
export const isStoreLockedRole = (role?: string | null) =>
  !!role && !isMultiTenantRole(role);

export const roleLabel = (role?: string | null) => (role && ROLE_LABELS[role]) || role || 'User';
