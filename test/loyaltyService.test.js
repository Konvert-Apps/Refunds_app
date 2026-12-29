const test = require('node:test');
const assert = require('node:assert/strict');
const loyalty = require('../services/loyaltyService');

const tenant = { _id: 'tenant-1', brandTag: 'gods' };
const env = { HEADER_AUTH_KEY: 'secret-key-value' };

// The real error body the loyalty app returned for an expired session token.
const REAL_410 = '[{"_1":2,"_3":4},"routes/app",{"_5":10},"routes/app.customers._index",{"_5":6},"error",["ErrorResponse",7,8,9],"",410,"Gone",["ErrorResponse",7,8,9]]\n';

async function turbo(value) {
  const { encode } = await import('turbo-stream');
  const reader = encode(value).getReader();
  const decoder = new TextDecoder();
  let out = '';
  for (;;) {
    const { value: chunk, done } = await reader.read();
    if (done) return out;
    out += decoder.decode(chunk);
  }
}

const reply = (status, data) => ({ status, data });
const memoryCache = () => {
  const store = new Map();
  return { async get(key) { return store.get(key) ?? null; }, async set(key, value) { store.set(key, value); }, store };
};

const rows = [
  { id: '6b334440375cde9dbdf4554b', shopifyCustomerId: '8086722150560', email: null, availablePoints: 189, pendingPoints: 0 },
  { id: '6b322bbe375cde9dbdf45530', shopifyCustomerId: '24480329531552', email: null, availablePoints: 188, pendingPoints: 4 },
];
const detail = {
  id: '6b322bbe375cde9dbdf45530', shopifyCustomerId: '24480329531552', email: null,
  customerSince: new Date('2026-12-28T09:28:30.155Z'),
  summary: {
    history: [
      { id: 'a', at: new Date('2026-12-27T00:00:00Z'), direction: 'debit', source: 'redeem', points: 20, label: 'Used at checkout', staff: null, state: 'available', pending: 0 },
      { id: 'b', at: new Date('2026-12-28T09:28:30.157Z'), direction: 'credit', source: 'order_earn', points: 188, label: '5% of cart value', staff: null, state: 'available', pending: 0 },
    ],
    held: null, spendable: 168, expiringSoon: null, lifetimeEarned: '208', lifetimeRedeemed: 20,
  },
};

function fakeHttp(handlers) {
  const calls = [];
  return {
    calls,
    async get(url, options) {
      calls.push({ url, options });
      for (const [match, respond] of handlers) if (url.includes(match)) return respond(url);
      throw new Error('unexpected url ' + url);
    },
  };
}

test('decodes the real turbo-stream 410 body into an error response', async () => {
  const decoded = await loyalty.decodeTurboStream(REAL_410);
  assert.equal(decoded['routes/app.customers._index'].error.status, 410);
  assert.equal(decoded['routes/app.customers._index'].error.__error, true);
});

test('the base URL is built from a hostname-safe brand tag only', () => {
  assert.equal(loyalty.baseUrl({ brandTag: 'GODS' }, {}), 'https://konvert-loyalty-gods.konvertapps.co/app');
  for (const bad of ['', undefined, 'a.evil.com', 'x/y', 'a b', 'gods@evil', '../x']) {
    assert.throws(() => loyalty.baseUrl({ brandTag: bad }, {}), { status: 422 });
  }
  assert.equal(loyalty.baseUrl({ brandTag: 'x' }, { LOYALTY_BASE_URL_TEMPLATE: 'https://h-{brand}.example.com/app/' }),
    'https://h-x.example.com/app');
  assert.throws(() => loyalty.baseUrl({ brandTag: 'x' }, { LOYALTY_BASE_URL_TEMPLATE: 'http://h-{brand}.example.com' }), { status: 500 });
  assert.throws(() => loyalty.baseUrl({ brandTag: 'x' }, { LOYALTY_BASE_URL_TEMPLATE: 'https://fixed.example.com' }), { status: 500 });
});

test('a missing key fails before any request is made', async () => {
  const http = fakeHttp([]);
  await assert.rejects(loyalty.fetchRoute(tenant, '/customers.data', 'routes/app.customers._index', { env: {}, http }),
    { status: 503, code: 'not_configured' });
  assert.equal(http.calls.length, 0);
});

test('requests carry the bearer key, never follow redirects, and map auth failures', async () => {
  const http = fakeHttp([['/customers.data', () => reply(200, REAL_410)]]);
  await assert.rejects(loyalty.fetchRoute(tenant, '/customers.data', 'routes/app.customers._index', { env, http }),
    err => err.status === 502 && err.code === 'auth' && !err.message.includes('secret-key-value'));
  const { options } = http.calls[0];
  assert.equal(options.headers.Authorization, 'Bearer secret-key-value');
  assert.equal(options.maxRedirects, 0);
  assert.equal(options.responseType, 'text');

  for (const status of [401, 403, 410]) {
    await assert.rejects(loyalty.fetchRoute(tenant, '/x', 'r', { env, http: fakeHttp([['/x', () => reply(status, '')]]) }), { code: 'auth' });
  }
  await assert.rejects(loyalty.fetchRoute(tenant, '/x', 'r', { env, http: fakeHttp([['/x', () => reply(500, '')]]) }), { code: 'unavailable' });
  await assert.rejects(loyalty.fetchRoute(tenant, '/x', 'r', { env, http: { get: async () => { throw new Error('ETIMEDOUT'); } } }), { code: 'unavailable' });
  await assert.rejects(loyalty.fetchRoute(tenant, '/x', 'r', { env, http: fakeHttp([['/x', () => reply(200, 'not turbo stream')]]) }), { code: 'bad_response' });
});

test('finds the loyalty customer by exact Shopify id, caches the mapping, and reuses it', async () => {
  const body = await turbo({ 'routes/app.customers._index': { data: { q: '', rows } } });
  const http = fakeHttp([['/customers.data', () => reply(200, body)]]);
  const cache = memoryCache();
  const found = await loyalty.findCustomer(tenant, '24480329531552', { env, http, cache });
  assert.equal(found.id, '6b322bbe375cde9dbdf45530');
  assert.equal(found.availablePoints, 188);
  assert.match(http.calls[0].url, /\/customers\.data\?q=24480329531552$/);
  const again = await loyalty.findCustomer(tenant, '24480329531552', { env, http, cache });
  assert.equal(again.id, found.id);
  assert.equal(http.calls.length, 1, 'second lookup is served from the cache');
});

test('falls back to the full list when the search returns nothing, and returns null when unenrolled', async () => {
  const empty = await turbo({ 'routes/app.customers._index': { data: { q: 'x', rows: [] } } });
  const full = await turbo({ 'routes/app.customers._index': { data: { q: '', rows } } });
  const http = fakeHttp([['?q=', () => reply(200, empty)], ['/customers.data', () => reply(200, full)]]);
  assert.equal((await loyalty.findCustomer(tenant, '8086722150560', { env, http, cache: memoryCache() })).id, '6b334440375cde9dbdf4554b');
  const none = await loyalty.findCustomer(tenant, '999', { env, http, cache: memoryCache() });
  assert.equal(none, null);
  await assert.rejects(loyalty.findCustomer(tenant, '12abc', { env, http }), { status: 400 });
});

test('a partial id match is never accepted (ids are compared exactly)', async () => {
  const body = await turbo({ 'routes/app.customers._index': { data: { q: '', rows } } });
  const http = fakeHttp([['/customers.data', () => reply(200, body)]]);
  assert.equal(await loyalty.findCustomer(tenant, '8086722', { env, http, cache: memoryCache() }), null);
});

test('builds the ledger: newest first, summary numbers, balances from the customer list', async () => {
  const list = await turbo({ 'routes/app.customers._index': { data: { q: '', rows } } });
  const one = await turbo({ 'routes/app.customers.$id': { data: detail } });
  const http = fakeHttp([
    ['/customers/6b322bbe375cde9dbdf45530.data', () => reply(200, one)],
    ['/customers.data', () => reply(200, list)],
  ]);
  const ledger = await loyalty.getCashbackLedger(tenant, '24480329531552', { env, http, cache: memoryCache() });
  assert.equal(ledger.enrolled, true);
  assert.deepEqual(ledger.entries.map(entry => entry.id), ['b', 'a']);
  assert.equal(ledger.entries[0].direction, 'credit');
  assert.equal(ledger.entries[0].points, 188);
  assert.equal(ledger.entries[0].at, '2026-12-28T09:28:30.157Z');
  assert.equal(ledger.entries[1].direction, 'debit');
  assert.deepEqual(ledger.summary, {
    held: null, spendable: 168, expiringSoon: null, lifetimeEarned: 208, lifetimeRedeemed: 20, available: 188, pending: 4,
  });
  assert.equal(ledger.customer.since, '2026-12-28T09:28:30.155Z');
});

test('an unenrolled customer is an empty state, not an error', async () => {
  const list = await turbo({ 'routes/app.customers._index': { data: { q: '', rows: [] } } });
  const http = fakeHttp([['/customers.data', () => reply(200, list)]]);
  assert.deepEqual(await loyalty.getCashbackLedger(tenant, '1', { env, http, cache: memoryCache() }),
    { enrolled: false, customer: null, summary: null, entries: [] });
});

test('a history record for a different Shopify customer is rejected', async () => {
  const list = await turbo({ 'routes/app.customers._index': { data: { q: '', rows } } });
  const one = await turbo({ 'routes/app.customers.$id': { data: { ...detail, shopifyCustomerId: '999' } } });
  const http = fakeHttp([
    ['/customers/6b322bbe375cde9dbdf45530.data', () => reply(200, one)],
    ['/customers.data', () => reply(200, list)],
  ]);
  await assert.rejects(loyalty.getCashbackLedger(tenant, '24480329531552', { env, http, cache: memoryCache() }), { code: 'mismatch' });
});

test('a malformed loyalty id from the service is never put into a URL', async () => {
  const bad = [{ id: '../../admin', shopifyCustomerId: '5' }];
  const list = await turbo({ 'routes/app.customers._index': { data: { q: '', rows: bad } } });
  const http = fakeHttp([['/customers.data', () => reply(200, list)]]);
  await assert.rejects(loyalty.getCashbackLedger(tenant, '5', { env, http, cache: memoryCache() }), { code: 'bad_response' });
  assert.equal(http.calls.length, 1);
});

test('normaliseLedger tolerates empty and odd data', () => {
  const empty = loyalty.normaliseLedger({ summary: { history: [] } });
  assert.deepEqual(empty.entries, []);
  assert.equal(empty.summary.spendable, null);
  const odd = loyalty.normaliseLedger({ summary: { history: [{ id: 1, at: 'garbage', points: 'x', direction: 'weird' }] } });
  assert.equal(odd.entries[0].at, null);
  assert.equal(odd.entries[0].points, 0);
  assert.equal(odd.entries[0].direction, 'credit');
});
