const test = require("node:test");
const assert = require("node:assert/strict");

const {
  can,
  permissionsFor,
  isStoreLocked,
  isMultiTenant,
  isStoreless,
  isLegacyRole,
  assignableRolesFor,
  canManageTarget,
  NEW_ROLES,
  ALL_ROLES,
} = require("../utils/roles");

test("customer_support_agent can view, cancel an order and edit its note, nothing else", () => {
  assert.deepEqual(permissionsFor("customer_support_agent").sort(), ["cancelOrder", "editOrderNote", "viewOrders"]);
  assert.equal(can("customer_support_agent", "refund"), false);
  assert.equal(can("customer_support_agent", "approveRefund"), false);
  assert.equal(can("customer_support_agent", "draftOrders"), false);
  assert.equal(can("customer_support_agent", "manageRules"), false);
  assert.equal(canManageTarget("brand_admin", "customer_support_agent"), true);
  assert.equal(canManageTarget("brand_user", "customer_support_agent"), false);
});

test("brand_viewer can only search and view", () => {
  assert.deepEqual(permissionsFor("brand_viewer"), ["viewOrders"]);
  assert.equal(can("brand_viewer", "refund"), false);
  assert.equal(can("brand_viewer", "draftOrders"), false);
  assert.equal(can("brand_viewer", "manageRules"), false);
});

test("brand_user has everything except users, tenants, approvals and maintenance", () => {
  for (const cap of ["viewOrders", "refund", "manageRules", "draftOrders", "viewActivity"]) {
    assert.equal(can("brand_user", cap), true, cap);
  }
  for (const cap of ["manageUsers", "manageTenants", "maintenance", "approveRefund"]) {
    assert.equal(can("brand_user", cap), false, cap);
  }
});

test("brand_admin has everything except tenants and maintenance", () => {
  for (const cap of ["viewOrders", "refund", "approveRefund", "manageRules", "draftOrders", "viewActivity", "manageUsers"]) {
    assert.equal(can("brand_admin", cap), true, cap);
  }
  assert.equal(can("brand_admin", "manageTenants"), false);
  assert.equal(can("brand_admin", "maintenance"), false);
});

test("global_admin has every capability", () => {
  assert.equal(permissionsFor("global_admin").length, Object.keys(require("../utils/roles").CAPABILITIES).length);
});

test("only global_admin / platform_admin get tenants and maintenance", () => {
  for (const role of ALL_ROLES) {
    const expected = role === "global_admin" || role === "platform_admin";
    assert.equal(can(role, "manageTenants"), expected, role);
    assert.equal(can(role, "maintenance"), expected, role);
  }
});

test("legacy roles keep today's access", () => {
  assert.equal(can("refund_agent", "refund"), true);
  assert.equal(can("refund_agent", "manageRules"), false);
  assert.equal(can("refund_agent", "draftOrders"), false);
  assert.equal(can("super_admin", "viewActivity"), true);
  assert.equal(can("user_admin", "viewActivity"), false);
  assert.equal(can("platform_admin", "manageTenants"), true);
  assert.equal(can("super_admin", "manageTenants"), false);
});

test("approvals: brand_admin, global_admin and legacy super_admin only", () => {
  const approvers = ALL_ROLES.filter((r) => can(r, "approveRefund")).sort();
  assert.deepEqual(approvers, ["brand_admin", "global_admin", "super_admin"]);
});

test("unknown or empty roles have no capabilities", () => {
  assert.deepEqual(permissionsFor("hacker"), []);
  assert.deepEqual(permissionsFor(undefined), []);
  assert.equal(isStoreLocked("hacker"), false);
});

test("store scope: brand roles and legacy super_admin/refund_agent are locked", () => {
  for (const role of ["brand_admin", "brand_user", "brand_viewer", "super_admin", "refund_agent"]) {
    assert.equal(isStoreLocked(role), true, role);
  }
  for (const role of ["global_admin", "platform_admin", "user_admin"]) {
    assert.equal(isStoreLocked(role), false, role);
    assert.equal(isMultiTenant(role), true, role);
  }
  assert.equal(isStoreless("global_admin"), true);
  assert.equal(isStoreless("brand_admin"), false);
});

test("legacy roles are never assignable", () => {
  for (const actor of ALL_ROLES) {
    for (const assignable of assignableRolesFor(actor)) {
      assert.equal(isLegacyRole(assignable), false, `${actor} -> ${assignable}`);
      assert.ok(NEW_ROLES.includes(assignable));
    }
  }
});

test("who may assign which role", () => {
  assert.deepEqual(assignableRolesFor("global_admin").sort(), [...NEW_ROLES].sort());
  assert.deepEqual(assignableRolesFor("platform_admin").sort(), [...NEW_ROLES].sort());
  assert.deepEqual(assignableRolesFor("brand_admin").sort(), ["brand_user", "brand_viewer", "customer_support_agent"]);
  assert.deepEqual(assignableRolesFor("super_admin").sort(), ["brand_user", "brand_viewer", "customer_support_agent"]);
  assert.deepEqual(assignableRolesFor("brand_user"), []);
  assert.deepEqual(assignableRolesFor("brand_viewer"), []);
  assert.deepEqual(assignableRolesFor("refund_agent"), []);
});

test("a brand_admin cannot manage admins of any kind", () => {
  assert.equal(canManageTarget("brand_admin", "brand_user"), true);
  assert.equal(canManageTarget("brand_admin", "brand_viewer"), true);
  assert.equal(canManageTarget("brand_admin", "refund_agent"), true);
  assert.equal(canManageTarget("brand_admin", "brand_admin"), false);
  assert.equal(canManageTarget("brand_admin", "global_admin"), false);
  assert.equal(canManageTarget("brand_admin", "platform_admin"), false);
  assert.equal(canManageTarget("brand_user", "brand_viewer"), false);
  assert.equal(canManageTarget("global_admin", "brand_admin"), true);
});

test("legacy store-level admins keep their reach but never touch cross-store admins", () => {
  assert.equal(canManageTarget("super_admin", "super_admin"), true);
  assert.equal(canManageTarget("user_admin", "refund_agent"), true);
  assert.equal(canManageTarget("super_admin", "platform_admin"), false);
  assert.equal(canManageTarget("user_admin", "global_admin"), false);
});
