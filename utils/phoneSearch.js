const axios = require("axios");

// Build a set of plausible Shopify `phone:` search candidates from user input,
// since Shopify's customer search does an exact-ish match on the stored phone
// format (e.g. "+919876543210") and agents often type bare 10-digit numbers.
function buildPhoneCandidates(rawPhone) {
  const raw = String(rawPhone || "").trim();
  const digits = raw.replace(/[^\d]/g, "");
  const candidates = new Set();

  if (raw) candidates.add(raw);
  if (digits) {
    candidates.add(digits);
    candidates.add(`+${digits}`);

    if (digits.length === 10) {
      // Bare local number: try with the common India country code.
      candidates.add(`+91${digits}`);
      candidates.add(`91${digits}`);
    } else if (digits.length > 10) {
      // Has a country code already: also try the bare last-10-digit form.
      const last10 = digits.slice(-10);
      candidates.add(last10);
      candidates.add(`+91${last10}`);
    }
  }

  return Array.from(candidates);
}

// Try each candidate phone format against Shopify's customer search until one matches.
async function findCustomerByPhone(tenant, rawPhone) {
  const url = `https://${tenant.shopDomain}.myshopify.com/admin/api/${tenant.apiVersion}/customers/search.json`;

  for (const candidate of buildPhoneCandidates(rawPhone)) {
    try {
      const resp = await axios.get(url, {
        params: { query: `phone:${candidate}` },
        headers: { "X-Shopify-Access-Token": tenant.accessToken },
      });
      if (resp.data?.customers?.length) {
        return resp.data.customers[0];
      }
    } catch (err) {
      // Try the next candidate format.
      continue;
    }
  }
  return null;
}

module.exports = { buildPhoneCandidates, findCustomerByPhone };
