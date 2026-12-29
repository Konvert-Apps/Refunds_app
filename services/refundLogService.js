// services/refundLogService.js
// One-row-per-refund view over the RefundStat ledger (attempts[] is unwound).
// Pure builders/shapers live here so the list endpoint, the CSV export and the
// tests all share the exact same filtering.
const mongoose = require('mongoose');
const RefundStat = require('../models/refundStatModel');

const SUCCESS_ACTIONS = ['refund', 'approve', 'cancelRefund'];
const EXPORT_CAP = 10000;

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toObjectId(v) {
  if (!v) return null;
  if (v instanceof mongoose.Types.ObjectId) return v;
  return mongoose.Types.ObjectId.isValid(String(v)) ? new mongoose.Types.ObjectId(String(v)) : null;
}

function toDate(v) {
  if (!v) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Builds the `$match` fragment for the free-text search box.
 * Matches (case-insensitive "contains") on customer key, customer name,
 * order id and order name. A phone-looking query (>= 8 digits) also matches the
 * stored phone key ignoring spaces, dashes and +91 / leading zeros.
 */
function buildSearchMatch(q) {
  const raw = String(q || '').trim().slice(0, 100);
  if (!raw) return null;
  const text = escapeRegex(raw.replace(/^#/, ''));
  const rx = (pattern) => ({ $regex: pattern, $options: 'i' });
  const or = [
    { customer: rx(text) },
    { 'attempts.customerName': rx(text) },
    { 'attempts.orderId': rx(text) },
    { 'attempts.orderName': rx(text) },
  ];

  const digits = raw.replace(/\D/g, '');
  const looksLikePhone = digits.length >= 8 && /^[\d\s+()-]+$/.test(raw);
  if (looksLikePhone) {
    const last10 = digits.length >= 10 ? digits.slice(-10) : digits;
    or.push({ customer: rx(`^phone:(?:\\+?91)?0*${last10}$`) });
  }
  return { $or: or };
}

/**
 * @param {object} p
 * @param {string|ObjectId|null} p.tenantId  null => all stores (global roles only)
 * @param {object} p.filters  { q, from, to, user }
 */
function buildLogMatchStages({ tenantId = null, filters = {} } = {}) {
  const stages = [];
  const tenant = toObjectId(tenantId);
  if (tenant) stages.push({ $match: { tenant } });

  stages.push({ $unwind: '$attempts' });

  const attemptMatch = {
    'attempts.action': { $in: SUCCESS_ACTIONS },
    'attempts.outcome': 'SUCCESS',
  };
  const from = toDate(filters.from);
  const to = toDate(filters.to);
  if (from || to) {
    attemptMatch['attempts.at'] = {};
    if (from) attemptMatch['attempts.at'].$gte = from;
    if (to) attemptMatch['attempts.at'].$lte = to;
  }
  const user = toObjectId(filters.user);
  if (user) attemptMatch['attempts.actor'] = user;
  const search = buildSearchMatch(filters.q);
  if (search) Object.assign(attemptMatch, search);

  stages.push({ $match: attemptMatch });
  return stages;
}

const PROJECT_STAGE = {
  $project: {
    _id: 0,
    ledgerId: '$_id',
    tenant: 1,
    customer: 1,
    at: '$attempts.at',
    action: '$attempts.action',
    actor: '$attempts.actor',
    orderId: '$attempts.orderId',
    orderName: '$attempts.orderName',
    customerName: '$attempts.customerName',
    amount: '$attempts.amount',
    partial: '$attempts.partial',
    note: '$attempts.note',
  },
};

/** Paged list pipeline: rows (newest first) + total in a single round trip. */
function buildListPipeline({ tenantId, filters, page = 1, limit = 20 }) {
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.max(1, Math.min(200, parseInt(limit, 10) || 20));
  return {
    page: p,
    limit: l,
    pipeline: [
      ...buildLogMatchStages({ tenantId, filters }),
      PROJECT_STAGE,
      {
        $facet: {
          rows: [{ $sort: { at: -1 } }, { $skip: (p - 1) * l }, { $limit: l }],
          total: [{ $count: 'count' }],
        },
      },
    ],
  };
}

/** Export pipeline: same filters, capped (+1 to detect truncation). */
function buildExportPipeline({ tenantId, filters, cap = EXPORT_CAP }) {
  return [
    ...buildLogMatchStages({ tenantId, filters }),
    PROJECT_STAGE,
    { $sort: { at: -1 } },
    { $limit: cap + 1 },
  ];
}

const idStr = (v) => (v == null ? '' : String(v));

function splitCustomerKey(key) {
  const k = String(key || '');
  if (k.startsWith('phone:')) return { contactType: 'phone', contact: k.slice(6) };
  if (k.startsWith('email:')) return { contactType: 'email', contact: k.slice(6) };
  return { contactType: 'other', contact: k };
}

/**
 * Shapes raw rows for the UI/CSV. tenantsById / usersById are Map<string, {name,...}>.
 */
function shapeRows(rows, { tenantsById = new Map(), usersById = new Map() } = {}) {
  return (rows || []).map((r, i) => {
    const { contact, contactType } = splitCustomerKey(r.customer);
    const tenant = tenantsById.get(idStr(r.tenant));
    const agent = usersById.get(idStr(r.actor));
    return {
      id: `${idStr(r.ledgerId)}:${idStr(r.orderId)}:${r.at ? new Date(r.at).getTime() : i}`,
      customerName: r.customerName || '',
      contact,
      contactType,
      orderId: r.orderId || '',
      orderName: r.orderName || '',
      shop: tenant?.name || '',
      amount: typeof r.amount === 'number' ? r.amount : null,
      partial: !!r.partial,
      action: r.action,
      agent: agent ? (agent.name || agent.email || '') : '',
      at: r.at,
      note: r.note || '',
    };
  });
}

/** Resolve tenant + agent display names for a set of raw rows (two $in queries). */
async function lookupNames(rows) {
  const Tenant = require('../models/tenantModel');
  const User = require('../models/userModel');
  const tenantIds = [...new Set(rows.map((r) => idStr(r.tenant)).filter(Boolean))];
  const userIds = [...new Set(rows.map((r) => idStr(r.actor)).filter(Boolean))];
  const [tenantsById, users] = await Promise.all([
    Tenant.namesByIds(tenantIds),
    userIds.length
      ? User.find({ _id: { $in: userIds } }).select('name email').setOptions({ includeInactive: true }).lean()
      : [],
  ]);
  return {
    tenantsById,
    usersById: new Map(users.map((u) => [idStr(u._id), u])),
  };
}

async function listLog({ tenantId, filters, page, limit }) {
  const { pipeline, page: p, limit: l } = buildListPipeline({ tenantId, filters, page, limit });
  const [facet] = await RefundStat.aggregate(pipeline);
  const raw = facet?.rows || [];
  const total = facet?.total?.[0]?.count || 0;
  const rows = shapeRows(raw, await lookupNames(raw));
  return { rows, total, page: p, limit: l };
}

async function exportLog({ tenantId, filters, cap = EXPORT_CAP }) {
  let raw = await RefundStat.aggregate(buildExportPipeline({ tenantId, filters, cap }));
  const truncated = raw.length > cap;
  if (truncated) raw = raw.slice(0, cap);
  const rows = shapeRows(raw, await lookupNames(raw));
  return { rows, truncated };
}

// ---------- CSV ----------
const CSV_COLUMNS = [
  ['Date', (r) => (r.at ? new Date(r.at).toISOString() : '')],
  ['Customer', (r) => r.customerName],
  ['Phone', (r) => (r.contactType === 'phone' ? r.contact : '')],
  ['Email', (r) => (r.contactType === 'email' ? r.contact : '')],
  ['Order', (r) => r.orderName || r.orderId],
  ['Order ID', (r) => r.orderId],
  ['Shop', (r) => r.shop],
  ['Amount', (r) => (r.amount == null ? '' : r.amount)],
  ['Type', (r) => (r.action === 'cancelRefund' ? (r.partial ? 'Cancelled, partially refunded' : 'Cancelled and refunded') : r.action === 'approve' ? 'Approved' : r.partial ? 'Partial' : 'Full')],
  ['Agent', (r) => r.agent],
  ['Note', (r) => r.note],
];

function csvCell(value) {
  let s = value == null ? '' : String(value);
  // Neutralise spreadsheet formula injection (customer names/notes are user-supplied).
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(rows) {
  const lines = [CSV_COLUMNS.map(([h]) => csvCell(h)).join(',')];
  for (const r of rows || []) lines.push(CSV_COLUMNS.map(([, get]) => csvCell(get(r))).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

module.exports = {
  EXPORT_CAP,
  buildSearchMatch,
  buildLogMatchStages,
  buildListPipeline,
  buildExportPipeline,
  shapeRows,
  toCsv,
  listLog,
  exportLog,
};
