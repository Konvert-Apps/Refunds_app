const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const svc = require('../services/refundLogService');

const T = new mongoose.Types.ObjectId();
const U = new mongoose.Types.ObjectId();

const matchOf = (filters, tenantId = T) => {
  const stages = svc.buildLogMatchStages({ tenantId, filters });
  return stages[stages.length - 1].$match;
};

test('pipeline scopes tenant first, then unwinds, then matches successes', () => {
  const stages = svc.buildLogMatchStages({ tenantId: T, filters: {} });
  assert.deepEqual(stages[0], { $match: { tenant: T } });
  assert.deepEqual(stages[1], { $unwind: '$attempts' });
  assert.deepEqual(stages[2].$match['attempts.action'], { $in: ['refund', 'approve', 'cancelRefund'] });
  assert.equal(stages[2].$match['attempts.outcome'], 'SUCCESS');
});

test('null tenant (all stores) adds no tenant stage', () => {
  const stages = svc.buildLogMatchStages({ tenantId: null, filters: {} });
  assert.deepEqual(stages[0], { $unwind: '$attempts' });
});

test('date range and agent filter apply to the attempt', () => {
  const m = matchOf({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z', user: String(U) });
  assert.equal(m['attempts.at'].$gte.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(m['attempts.at'].$lte.toISOString(), '2026-12-02T00:00:00.000Z');
  assert.equal(String(m['attempts.actor']), String(U));
});

test('invalid dates and user ids are ignored', () => {
  const m = matchOf({ from: 'nope', user: 'zzz' });
  assert.equal(m['attempts.at'], undefined);
  assert.equal(m['attempts.actor'], undefined);
});

test('search: email, name and order id are all searched', () => {
  const m = svc.buildSearchMatch('Jane@Example.com');
  const fields = m.$or.map((c) => Object.keys(c)[0]);
  assert.ok(fields.includes('customer'));
  assert.ok(fields.includes('attempts.customerName'));
  assert.ok(fields.includes('attempts.orderId'));
  assert.ok(fields.includes('attempts.orderName'));
});

test('search: leading # is ignored for order names', () => {
  const m = svc.buildSearchMatch('#BBB27');
  assert.equal(m.$or[0].customer.$regex, 'BBB27');
});

test('search: regex metacharacters are escaped', () => {
  const m = svc.buildSearchMatch('a.b(c)+');
  assert.equal(m.$or[0].customer.$regex, 'a\\.b\\(c\\)\\+');
});

test('search: phone with spaces / +91 also gets the normalised key pattern', () => {
  const m = svc.buildSearchMatch('+91 98765 43210');
  const last = m.$or[m.$or.length - 1].customer.$regex;
  assert.equal(last, '^phone:(?:\\+?91)?0*9876543210$');
  assert.ok(new RegExp(last, 'i').test('phone:+919876543210'));
  assert.ok(new RegExp(last, 'i').test('phone:09876543210'));
});

test('search: a short number or name does not trigger the phone pattern', () => {
  assert.equal(svc.buildSearchMatch('2713991').$or.length, 4);
  assert.equal(svc.buildSearchMatch('John 1234567').$or.length, 4);
});

test('empty search adds nothing', () => {
  assert.equal(svc.buildSearchMatch('   '), null);
});

test('list pipeline clamps paging and sorts newest first', () => {
  const { pipeline, page, limit } = svc.buildListPipeline({ tenantId: T, filters: {}, page: -4, limit: 9999 });
  assert.equal(page, 1);
  assert.equal(limit, 200);
  const facet = pipeline[pipeline.length - 1].$facet;
  assert.deepEqual(facet.rows[0], { $sort: { at: -1 } });
});

test('export pipeline fetches cap+1 rows to detect truncation', () => {
  const p = svc.buildExportPipeline({ tenantId: T, filters: {}, cap: 5 });
  assert.deepEqual(p[p.length - 1], { $limit: 6 });
});

test('shapeRows handles old rows without name / order name', () => {
  const rows = svc.shapeRows(
    [{ ledgerId: 'L1', tenant: T, customer: 'phone:+919876543210', at: new Date('2026-12-01'), action: 'refund', actor: U, orderId: '555', amount: 100, partial: false }],
    { tenantsById: new Map([[String(T), { name: 'BBB' }]]), usersById: new Map([[String(U), { name: 'Asha' }]]) }
  );
  assert.equal(rows[0].customerName, '');
  assert.equal(rows[0].contact, '+919876543210');
  assert.equal(rows[0].contactType, 'phone');
  assert.equal(rows[0].orderName, '');
  assert.equal(rows[0].shop, 'BBB');
  assert.equal(rows[0].agent, 'Asha');
  assert.equal(rows[0].amount, 100);
});

test('toCsv: BOM, header, quoting, formula guard', () => {
  const csv = svc.toCsv([
    { at: '2026-12-01T10:00:00.000Z', customerName: '=HYPERLINK("x")', contact: 'a@b.com', contactType: 'email', orderId: '1', orderName: 'BBB1', shop: 'S, Inc', amount: 12.5, partial: true, action: 'refund', agent: 'Asha', note: 'line1\nline2 "q"' },
  ]);
  assert.ok(csv.startsWith('﻿Date,Customer,Phone,Email,Order,Order ID,Shop,Amount,Type,Agent,Note\r\n'));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv.includes('"S, Inc"'));
  assert.ok(csv.includes('"line1\nline2 ""q"""'));
  assert.ok(csv.includes(',Partial,'));
  assert.ok(csv.includes(',a@b.com,BBB1,1,'));
});

test('toCsv: empty result is just the header', () => {
  const csv = svc.toCsv([]);
  assert.equal(csv.split('\r\n').filter(Boolean).length, 1);
});
