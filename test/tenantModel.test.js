const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const crypto = require('node:crypto');

// 14-char passphrase like the real one; the key is zero-padded to 32 bytes.
process.env.PASSWORD_AES_KEY = 'unit-test-key!!';
const { deriveKey, decryptSecret, encryptSecret } = require('../utils/aesCbc');
const Tenant = require('../models/tenantModel');
const { buildMapping } = require('../scripts/migrateTenantIds');

const key = deriveKey(process.env.PASSWORD_AES_KEY);
const sample = () => ({
  _id: new mongoose.Types.ObjectId(),
  brand_name: 'Acme',
  shop_name: 'acme-shop',
  api_version: '2026-01',
  access_token: encryptSecret('shpca_secret_token', key),
  client_id: encryptSecret('the-api-key', key),
  client_secret: encryptSecret('the-api-secret', key),
  currency: 'INR',
  store_timezone: 'Asia/Kolkata',
  brand_tag: 'acme',
  is_active: true,
  db_password: 'should-never-leak',
  refresh_token: 'should-never-leak',
  my_sql_url: 'mysql://u:should-never-leak@host/db',
});

test('key is the passphrase zero padded to 32 bytes', () => {
  assert.equal(key.length, 32);
  assert.equal(key.subarray(0, 15).toString(), 'unit-test-key!!');
  assert.ok(key.subarray(15).every((b) => b === 0));
});

test('deriveKey rejects missing and oversized keys', () => {
  assert.throws(() => deriveKey(''), /not set/);
  assert.throws(() => deriveKey('x'.repeat(33)), /at most 32/);
});

test('decryptSecret round-trips and matches the pipeline format (base64 iv:ciphertext)', () => {
  const enc = encryptSecret('hello', key);
  assert.match(enc, /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.equal(decryptSecret(enc), 'hello');
});

test('decryptSecret returns null (and never throws) for bad input', () => {
  assert.equal(decryptSecret(null), null);
  assert.equal(decryptSecret(''), null);
  assert.equal(decryptSecret('no-separator'), null);
  assert.equal(decryptSecret('AAAA:BBBB'), null);
  const wrongKey = crypto.randomBytes(32);
  assert.equal(decryptSecret(encryptSecret('x', wrongKey)), null);
});

test('tenant doc exposes the app-facing fields with decrypted secrets', () => {
  const t = new Tenant(sample());
  assert.equal(t.name, 'Acme');
  assert.equal(t.shopDomain, 'acme-shop');
  assert.equal(t.apiVersion, '2026-01');
  assert.equal(t.accessToken, 'shpca_secret_token');
  assert.equal(t.apiKey, 'the-api-key');
  assert.equal(t.apiSecret, 'the-api-secret');
  assert.equal(t.timezone, 'Asia/Kolkata');
});

test('toJSON exposes only public fields, no credentials', () => {
  const json = new Tenant(sample()).toJSON();
  assert.deepEqual(Object.keys(json).sort(), ['_id', 'apiVersion', 'brandTag', 'currency', 'name', 'shopDomain', 'timezone']);
  const text = JSON.stringify(json);
  assert.ok(!text.includes('should-never-leak'));
  assert.ok(!text.includes('shpca_secret_token'));
});

test('queries are forced to active brands (true or 1)', async () => {
  const q = Tenant.find({});
  await new Promise((resolve, reject) => {
    Tenant.schema.s.hooks.execPre('find', q, [], (err) => (err ? reject(err) : resolve()));
  });
  assert.deepEqual(q.getFilter().is_active, { $in: [true, 1] });
});

test('every write path is rejected', async () => {
  await assert.rejects(new Tenant(sample()).save(), /read-only/);
  await assert.rejects(Tenant.create(sample()), /read-only/);
  await assert.rejects(Tenant.updateOne({}, { $set: { brand_name: 'x' } }).exec(), /read-only/);
  await assert.rejects(Tenant.deleteMany({}).exec(), /read-only/);
  await assert.rejects(Tenant.findOneAndUpdate({}, { brand_name: 'x' }).exec(), /read-only/);
});

test('migration mapping matches by shop domain and flags unmatched', () => {
  const newId = new mongoose.Types.ObjectId();
  const sameId = new mongoose.Types.ObjectId();
  const oldA = { _id: new mongoose.Types.ObjectId(), name: 'BBB', shopDomain: 'Pypyyn-D1.myshopify.com' };
  const oldB = { _id: sameId, name: 'Same', shopDomain: 'same-shop' };
  const oldC = { _id: new mongoose.Types.ObjectId(), name: 'Gone', shopDomain: 'gone-shop' };
  const { mapping, unmatched, noop } = buildMapping(
    [oldA, oldB, oldC],
    [{ _id: newId, shop_name: 'pypyyn-d1' }, { _id: sameId, shop_name: 'same-shop' }]
  );
  assert.equal(String(mapping.get(String(oldA._id))), String(newId));
  assert.equal(mapping.size, 1);
  assert.equal(noop, 1);
  assert.deepEqual(unmatched.map((u) => u.name), ['Gone']);
});
