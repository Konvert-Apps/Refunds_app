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
    return `The Shopify app is missing a permission needed for this request. (${raw})`;
  }
  return raw
    ? `Shopify refused access to this request. (${raw})`
    : "Shopify refused access to this request.";
}

module.exports = { describeForbidden };
