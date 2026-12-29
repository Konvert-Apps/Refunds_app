// services/loyaltyService.js
// Cashback history from the Konvert loyalty app (one deployment per brand).
//
//   GET {base}/customers.data          -> all customers (id + shopifyCustomerId)
//   GET {base}/customers/{id}.data     -> one customer's history
//
// Both are Remix/React Router "single fetch" routes: the body is turbo-stream text
// (text/x-script), not JSON, and must be decoded. Auth is `Authorization: Bearer
// HEADER_AUTH_KEY`. The key is never logged or returned.
const axios = require('axios');

const DEFAULT_TEMPLATE = 'https://konvert-loyalty-{brand}.konvertapps.co/app';
const TIMEOUT_MS = 10000;
const ID_CACHE_SECONDS = 3600;

class LoyaltyError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'LoyaltyError';
    this.status = status;
    this.code = code;
  }
}

/** Base URL for a tenant. The brand comes from data, so it is restricted to a hostname-safe slug. */
function baseUrl(tenant, env = process.env) {
  const brand = String(tenant?.brandTag || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,40}$/.test(brand)) {
    throw new LoyaltyError('This shop has no loyalty brand configured.', 422, 'no_brand');
  }
  const template = env.LOYALTY_BASE_URL_TEMPLATE || DEFAULT_TEMPLATE;
  if (!template.startsWith('https://') || !template.includes('{brand}')) {
    throw new LoyaltyError('LOYALTY_BASE_URL_TEMPLATE must be an https URL containing {brand}.', 500, 'bad_config');
  }
  return template.replace('{brand}', brand).replace(/\/+$/, '');
}

/** Decodes a turbo-stream body. React Router's ErrorResponse is mapped to { __error, status }. */
async function decodeTurboStream(text) {
  const { decode } = await import('turbo-stream');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(String(text)));
      controller.close();
    },
  });
  const plugin = (type, ...args) => (type === 'ErrorResponse'
    ? { value: { __error: true, data: args[0], status: args[1], statusText: args[2] } }
    : false);
  const decoded = await decode(stream, { plugins: [plugin] });
  decoded.done.catch(() => {});
  return decoded.value;
}

function failureFor(status) {
  if ([401, 403, 410].includes(status)) {
    return new LoyaltyError('The cashback service rejected the portal credentials (token expired or invalid).', 502, 'auth');
  }
  if (status === 404) return new LoyaltyError('Cashback record not found.', 404, 'not_found');
  return new LoyaltyError('The cashback service is unavailable right now. Try again shortly.', 502, 'unavailable');
}

/** One authenticated GET of a `.data` route, returning that route's loader data. */
async function fetchRoute(tenant, path, routeId, deps = {}) {
  const env = deps.env || process.env;
  const key = env.HEADER_AUTH_KEY;
  if (!key) throw new LoyaltyError('The cashback service is not configured (HEADER_AUTH_KEY is missing).', 503, 'not_configured');
  const http = deps.http || axios;

  let response;
  try {
    response = await http.get(baseUrl(tenant, env) + path, {
      headers: { Authorization: `Bearer ${key}`, Accept: '*/*' },
      timeout: TIMEOUT_MS,
      responseType: 'text',
      transformResponse: (body) => body,
      validateStatus: () => true,
      maxRedirects: 0, // never forward the key to another host
      maxContentLength: 5 * 1024 * 1024,
    });
  } catch (err) {
    if (err instanceof LoyaltyError) throw err;
    throw failureFor(0);
  }
  if (response.status >= 300) throw failureFor(response.status);

  let decoded;
  try {
    decoded = await decodeTurboStream(response.data);
  } catch {
    throw new LoyaltyError('The cashback service returned an unreadable response.', 502, 'bad_response');
  }
  const route = decoded?.[routeId];
  if (route?.error?.__error) throw failureFor(route.error.status);
  if (!route || !route.data) throw new LoyaltyError('The cashback service returned an unexpected response.', 502, 'bad_response');
  return route.data;
}

// ---- tiny cache (Redis when available; failures never break a lookup) ----
async function cacheGet(key, deps) {
  try {
    const client = deps.cache || require('../utils/redisClient');
    const value = await client.get(key);
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}
async function cacheSet(key, value, seconds, deps) {
  try {
    const client = deps.cache || require('../utils/redisClient');
    await client.set(key, JSON.stringify(value), 'EX', seconds);
  } catch { /* cache is an optimisation only */ }
}

/**
 * Finds the loyalty customer for a Shopify customer id.
 * Tries the list's own search first, then the full list, and always confirms by an
 * exact shopifyCustomerId match (the loyalty id differs from the Shopify one).
 */
async function findCustomer(tenant, shopifyCustomerId, deps = {}) {
  const shopifyId = String(shopifyCustomerId);
  if (!/^\d+$/.test(shopifyId)) throw new LoyaltyError('Invalid customer id.', 400, 'bad_input');

  const cacheKey = `loyalty:cid:${tenant._id}:${shopifyId}`;
  const cached = await cacheGet(cacheKey, deps);
  if (cached?.id) return cached;

  for (const path of [`/customers.data?q=${encodeURIComponent(shopifyId)}`, '/customers.data']) {
    const data = await fetchRoute(tenant, path, 'routes/app.customers._index', deps);
    const row = (data.rows || []).find((candidate) => String(candidate.shopifyCustomerId) === shopifyId);
    if (row) {
      const found = {
        id: String(row.id), availablePoints: scalar(row.availablePoints), pendingPoints: scalar(row.pendingPoints),
      };
      await cacheSet(cacheKey, found, ID_CACHE_SECONDS, deps);
      return found;
    }
  }
  return null;
}

function scalar(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function isoDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Shapes the customer route's loader data for the UI. */
function normaliseLedger(data) {
  const summary = data?.summary || {};
  const entries = (Array.isArray(summary.history) ? summary.history : []).map((item) => ({
    id: String(item.id),
    at: isoDate(item.at),
    direction: item.direction === 'debit' ? 'debit' : 'credit',
    source: String(item.source || ''),
    points: scalar(item.points) ?? 0,
    label: String(item.label || ''),
    staff: item.staff ? String(item.staff) : null,
    state: String(item.state || ''),
    pending: scalar(item.pending) ?? 0,
  })).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return {
    customer: { since: isoDate(data?.customerSince) },
    summary: {
      held: scalar(summary.held),
      spendable: scalar(summary.spendable),
      expiringSoon: scalar(summary.expiringSoon),
      lifetimeEarned: scalar(summary.lifetimeEarned),
      lifetimeRedeemed: scalar(summary.lifetimeRedeemed),
    },
    entries,
  };
}

/** Cashback summary + history for a Shopify customer. `enrolled: false` = no loyalty account. */
async function getCashbackLedger(tenant, shopifyCustomerId, deps = {}) {
  const customer = await findCustomer(tenant, shopifyCustomerId, deps);
  if (!customer) return { enrolled: false, customer: null, summary: null, entries: [] };
  if (!/^[a-f0-9]{24}$/i.test(customer.id)) {
    throw new LoyaltyError('The cashback service returned an unexpected customer id.', 502, 'bad_response');
  }
  const data = await fetchRoute(tenant, `/customers/${customer.id}.data`, 'routes/app.customers.$id', deps);
  if (String(data.shopifyCustomerId) !== String(shopifyCustomerId)) {
    throw new LoyaltyError('The cashback record does not match this customer.', 502, 'mismatch');
  }
  const ledger = normaliseLedger(data);
  ledger.summary.available = customer.availablePoints;
  ledger.summary.pending = customer.pendingPoints;
  return { enrolled: true, ...ledger };
}

module.exports = {
  LoyaltyError,
  baseUrl,
  decodeTurboStream,
  fetchRoute,
  findCustomer,
  normaliseLedger,
  getCashbackLedger,
};
