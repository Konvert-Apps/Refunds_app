const axios = require("axios");

// Shopify serves unsupported API versions with the oldest supported one, so
// this only matters for tenants with no apiVersion set.
const DEFAULT_API_VERSION = "2025-10";
const REQUEST_TIMEOUT_MS = 15000;

function resolveApiVersion(tenant) {
  return tenant?.apiVersion || DEFAULT_API_VERSION;
}

// Same idiom as refundsController.js - the client works with numeric ids.
function toNumericId(gid) {
  const raw = String(gid || "");
  const match = raw.match(/\/(\d+)$/);
  return match ? Number(match[1]) : raw || null;
}

function toGid(type, id) {
  const raw = String(id);
  return raw.startsWith("gid://") ? raw : `gid://shopify/${type}/${raw}`;
}

/**
 * POSTs one Admin GraphQL document for a tenant. Never throws: returns
 * `{ ok: true, data }` (the response body) or
 * `{ ok: false, status: 'forbidden' | 'unavailable', error, details }`.
 *
 * HTTP 401/403 become `forbidden` and keep Shopify's own explanation (an IP
 * allowlist block reads very differently from a missing scope). Top-level
 * GraphQL `errors` are NOT inspected here; use `classifyGraphqlErrors`.
 */
async function shopifyGraphql({ tenant, query, variables, httpClient = axios }) {
  if (!tenant?.shopDomain || !tenant?.accessToken) {
    return { ok: false, status: "unavailable", error: "Tenant is missing Shopify credentials." };
  }

  const url = `https://${tenant.shopDomain}.myshopify.com/admin/api/${resolveApiVersion(
    tenant
  )}/graphql.json`;

  try {
    const response = await httpClient.post(
      url,
      { query, variables },
      {
        headers: {
          "X-Shopify-Access-Token": tenant.accessToken,
          "Content-Type": "application/json",
        },
        timeout: REQUEST_TIMEOUT_MS,
      }
    );
    return { ok: true, data: response?.data };
  } catch (err) {
    const httpStatus = err?.response?.status || null;
    const body = err?.response?.data?.errors;
    const reason = Array.isArray(body)
      ? body.map((e) => e?.message || String(e)).join("; ")
      : typeof body === "string"
        ? body
        : null;

    if (httpStatus === 401 || httpStatus === 403) {
      return {
        ok: false,
        status: "forbidden",
        error: reason || "Shopify denied access to this request.",
      };
    }
    return {
      ok: false,
      status: "unavailable",
      error: err?.message || "Failed to reach Shopify.",
      details: body || null,
    };
  }
}

// Shopify reports a missing scope as a GraphQL error (HTTP 200), not a 403.
function classifyGraphqlErrors(payload) {
  if (!payload?.errors?.length) return null;
  const messages = payload.errors.map((e) => e?.message).filter(Boolean);
  const denied = messages.some((m) => /access denied|not approved|read_all_orders/i.test(m));
  return {
    status: denied ? "forbidden" : "unavailable",
    error: messages[0] || "Shopify returned GraphQL errors.",
    details: payload.errors,
  };
}

/**
 * Mutations report validation problems in `userErrors` on HTTP 200.
 * Returns `[{ field, message }]` (empty when the mutation succeeded).
 */
function extractUserErrors(mutationResult) {
  const errors = mutationResult?.userErrors;
  if (!Array.isArray(errors)) return [];
  return errors.map((e) => ({
    field: Array.isArray(e?.field) ? e.field.join(".") : e?.field || null,
    message: e?.message || "Unknown error",
  }));
}

/**
 * Runs a document and returns one root field of `data`, folding transport
 * failures, GraphQL errors and (optionally) userErrors into one shape:
 * `{ ok: true, result }` or
 * `{ ok: false, status: 'forbidden' | 'unavailable' | 'invalid', error, details }`.
 */
async function runGraphql({ tenant, query, variables, httpClient, rootField, mutation = false }) {
  const outcome = await shopifyGraphql({ tenant, query, variables, httpClient });
  if (!outcome.ok) return outcome;

  const failure = classifyGraphqlErrors(outcome.data);
  if (failure) return { ok: false, ...failure };

  const result = outcome.data?.data?.[rootField];
  if (mutation) {
    const userErrors = extractUserErrors(result);
    if (userErrors.length) {
      return {
        ok: false,
        status: "invalid",
        error: userErrors.map((e) => e.message).join("; "),
        details: userErrors,
      };
    }
  }
  return { ok: true, result };
}

module.exports = {
  DEFAULT_API_VERSION,
  resolveApiVersion,
  toNumericId,
  toGid,
  shopifyGraphql,
  classifyGraphqlErrors,
  extractUserErrors,
  runGraphql,
};
