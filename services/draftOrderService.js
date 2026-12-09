const { runGraphql, toNumericId, toGid } = require("./shopifyGraphql");
const { EVENT_NODE_FIELDS, normalizeEvent } = require("./shopifyOrderEventsService");

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const MAX_LINE_ITEMS = 100;
const MAX_TAGS = 250;
const MAX_NOTE_LENGTH = 5000;
const THUMBNAIL_TRANSFORM = "transform: {maxWidth: 160, maxHeight: 160, preferredContentType: WEBP}";
const MONEY = "presentmentMoney { amount currencyCode }";

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

const DRAFT_SUMMARY_FIELDS = `
  id
  name
  status
  createdAt
  updatedAt
  email
  tags
  totalPriceSet { ${MONEY} }
  customer { id displayName email phone }
  order { id name }
`;

const DRAFT_DETAIL_FIELDS = `
  ${DRAFT_SUMMARY_FIELDS}
  note2
  phone
  currencyCode
  taxesIncluded
  invoiceUrl
  invoiceSentAt
  subtotalPriceSet { ${MONEY} }
  totalTaxSet { ${MONEY} }
  totalShippingPriceSet { ${MONEY} }
  lineItems(first: ${MAX_LINE_ITEMS}) {
    nodes {
      id
      name
      title
      variantTitle
      sku
      quantity
      custom
      taxable
      requiresShipping
      originalUnitPriceSet { ${MONEY} }
      originalTotalSet { ${MONEY} }
      discountedTotalSet { ${MONEY} }
      image { url(${THUMBNAIL_TRANSFORM}) altText }
      variant { id }
      product { id }
    }
  }
`;

const LIST_QUERY = `
  query DraftOrders($first: Int!, $after: String, $query: String) {
    draftOrders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      nodes { ${DRAFT_SUMMARY_FIELDS} }
    }
  }
`;

const GET_QUERY = `
  query DraftOrder($id: ID!) {
    draftOrder(id: $id) { ${DRAFT_DETAIL_FIELDS} }
  }
`;

const TIMELINE_QUERY = `
  query DraftOrderTimeline($id: ID!, $first: Int!, $after: String) {
    draftOrder(id: $id) {
      id
      events(first: $first, after: $after, reverse: true) {
        pageInfo { hasNextPage endCursor }
        nodes { ${EVENT_NODE_FIELDS} }
      }
    }
  }
`;

const CALCULATE_MUTATION = `
  mutation DraftOrderCalculate($input: DraftOrderInput!) {
    draftOrderCalculate(input: $input) {
      calculatedDraftOrder {
        currencyCode
        taxesIncluded
        subtotalPriceSet { ${MONEY} }
        totalTaxSet { ${MONEY} }
        totalShippingPriceSet { ${MONEY} }
        totalPriceSet { ${MONEY} }
      }
      userErrors { field message }
    }
  }
`;

const CREATE_MUTATION = `
  mutation DraftOrderCreate($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder { ${DRAFT_DETAIL_FIELDS} }
      userErrors { field message }
    }
  }
`;

const UPDATE_MUTATION = `
  mutation DraftOrderUpdate($id: ID!, $input: DraftOrderInput!) {
    draftOrderUpdate(id: $id, input: $input) {
      draftOrder { ${DRAFT_DETAIL_FIELDS} }
      userErrors { field message }
    }
  }
`;

const DELETE_MUTATION = `
  mutation DraftOrderDelete($input: DraftOrderDeleteInput!) {
    draftOrderDelete(input: $input) {
      deletedId
      userErrors { field message }
    }
  }
`;

const COMPLETE_MUTATION = `
  mutation DraftOrderComplete($id: ID!, $paymentPending: Boolean) {
    draftOrderComplete(id: $id, paymentPending: $paymentPending) {
      draftOrder { ${DRAFT_DETAIL_FIELDS} }
      userErrors { field message }
    }
  }
`;

const INVOICE_MUTATION = `
  mutation DraftOrderInvoiceSend($id: ID!, $email: EmailInput) {
    draftOrderInvoiceSend(id: $id, email: $email) {
      draftOrder { ${DRAFT_DETAIL_FIELDS} }
      userErrors { field message }
    }
  }
`;

const PRODUCT_SEARCH_QUERY = `
  query ProductSearch($first: Int!, $query: String) {
    products(first: $first, query: $query, sortKey: TITLE) {
      nodes {
        id
        title
        status
        featuredMedia { preview { image { url(${THUMBNAIL_TRANSFORM}) altText } } }
        variants(first: 50) {
          nodes {
            id
            title
            sku
            price
            inventoryQuantity
            image { url(${THUMBNAIL_TRANSFORM}) altText }
          }
        }
      }
    }
  }
`;

const CUSTOMER_SEARCH_QUERY = `
  query CustomerSearch($first: Int!, $query: String) {
    customers(first: $first, query: $query) {
      nodes { id displayName email phone }
    }
  }
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clampPageSize(limit) {
  const parsed = Number(limit);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(parsed), MAX_PAGE_SIZE);
}

// Search strings go into Shopify's query syntax; strip the characters that
// would let a caller break out of the term.
function sanitizeSearchTerm(value) {
  return String(value || "")
    .replace(/["\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

function toDraftGid(id) {
  return toGid("DraftOrder", id);
}

function moneyOf(moneySet) {
  const money = moneySet?.presentmentMoney;
  if (!money || money.amount == null) return null;
  return { amount: String(money.amount), currencyCode: money.currencyCode || null };
}

// ---------------------------------------------------------------------------
// Input builder (client payload -> DraftOrderInput)
// ---------------------------------------------------------------------------

function isMoneyString(value) {
  return /^\d+(\.\d{1,2})?$/.test(String(value).trim());
}

/**
 * Validates the editor payload and builds Shopify's `DraftOrderInput`.
 *
 * Payload:
 *   lineItems: [{ variantId, quantity } | { title, price, quantity, taxable?, requiresShipping? }]
 *   customerId?: Customer GID or numeric id
 *   email?, note?, tags?: string[], currencyCode?: "INR"
 *
 * Returns `{ input }` or `{ error }` (a message safe to show to the user).
 */
function buildDraftOrderInput(payload = {}, { requireLineItems = true } = {}) {
  const lineItems = Array.isArray(payload.lineItems) ? payload.lineItems : [];
  if (requireLineItems && lineItems.length === 0) {
    return { error: "Add at least one product or custom item." };
  }
  if (lineItems.length > MAX_LINE_ITEMS) {
    return { error: `A draft order can have at most ${MAX_LINE_ITEMS} line items.` };
  }

  const builtItems = [];
  for (const [index, item] of lineItems.entries()) {
    const position = `Line item ${index + 1}`;
    const quantity = Number(item?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999) {
      return { error: `${position}: quantity must be a whole number of at least 1.` };
    }

    if (item?.variantId) {
      builtItems.push({ variantId: toGid("ProductVariant", item.variantId), quantity });
      continue;
    }

    const title = String(item?.title || "").trim();
    if (!title) return { error: `${position}: a custom item needs a title.` };
    if (title.length > 255) return { error: `${position}: title is too long.` };
    if (!isMoneyString(item?.price)) {
      return { error: `${position}: price must be a number like 499 or 499.50.` };
    }
    builtItems.push({
      title,
      originalUnitPrice: String(item.price).trim(),
      quantity,
      taxable: item.taxable !== false,
      requiresShipping: item.requiresShipping === true,
    });
  }

  const input = { lineItems: builtItems };

  if (payload.customerId) {
    input.purchasingEntity = { customerId: toGid("Customer", payload.customerId) };
  }

  if (payload.email !== undefined && payload.email !== null) {
    const email = String(payload.email).trim();
    if (email) input.email = email;
  }

  if (payload.note !== undefined) {
    const note = String(payload.note || "");
    if (note.length > MAX_NOTE_LENGTH) return { error: "Notes are too long." };
    input.note = note;
  }

  if (payload.tags !== undefined) {
    const tags = [
      ...new Set(
        (Array.isArray(payload.tags) ? payload.tags : [])
          .map((t) => String(t || "").trim())
          .filter(Boolean)
      ),
    ];
    if (tags.length > MAX_TAGS) return { error: `A draft order can have at most ${MAX_TAGS} tags.` };
    if (tags.some((t) => t.length > 40)) return { error: "Tags must be 40 characters or fewer." };
    input.tags = tags;
  }

  if (payload.currencyCode) {
    const code = String(payload.currencyCode).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return { error: "Currency must be a 3-letter code like INR." };
    input.presentmentCurrencyCode = code;
  }

  return { input };
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

function normalizeCustomer(customer) {
  if (!customer) return null;
  return {
    id: customer.id,
    name: customer.displayName || null,
    email: customer.email || null,
    phone: customer.phone || null,
  };
}

function normalizeLineItem(node) {
  if (!node) return null;
  return {
    id: node.id,
    variantId: node.variant?.id || null,
    productId: node.product?.id || null,
    title: node.title || null,
    name: node.name || node.title || null,
    variantTitle: node.variantTitle || null,
    sku: node.sku || null,
    quantity: Number(node.quantity) || 0,
    custom: node.custom === true,
    taxable: node.taxable !== false,
    requiresShipping: node.requiresShipping === true,
    unitPrice: moneyOf(node.originalUnitPriceSet),
    total: moneyOf(node.discountedTotalSet) || moneyOf(node.originalTotalSet),
    image: node.image?.url ? { url: node.image.url, altText: node.image.altText || null } : null,
  };
}

function normalizeDraftSummary(node) {
  if (!node) return null;
  return {
    id: toNumericId(node.id),
    gid: node.id,
    name: node.name || null,
    status: node.status || null,
    createdAt: node.createdAt || null,
    updatedAt: node.updatedAt || null,
    email: node.email || null,
    tags: Array.isArray(node.tags) ? node.tags : [],
    total: moneyOf(node.totalPriceSet),
    customer: normalizeCustomer(node.customer),
    order: node.order ? { id: toNumericId(node.order.id), name: node.order.name || null } : null,
  };
}

function normalizeDraftDetail(node) {
  if (!node) return null;
  return {
    ...normalizeDraftSummary(node),
    note: node.note2 || "",
    phone: node.phone || null,
    currencyCode: node.currencyCode || null,
    taxesIncluded: node.taxesIncluded === true,
    invoiceUrl: node.invoiceUrl || null,
    invoiceSentAt: node.invoiceSentAt || null,
    totals: {
      subtotal: moneyOf(node.subtotalPriceSet),
      tax: moneyOf(node.totalTaxSet),
      shipping: moneyOf(node.totalShippingPriceSet),
      total: moneyOf(node.totalPriceSet),
    },
    lineItems: (node.lineItems?.nodes || []).map(normalizeLineItem).filter(Boolean),
  };
}

function normalizeCalculated(node) {
  if (!node) return null;
  return {
    currencyCode: node.currencyCode || null,
    taxesIncluded: node.taxesIncluded === true,
    subtotal: moneyOf(node.subtotalPriceSet),
    tax: moneyOf(node.totalTaxSet),
    shipping: moneyOf(node.totalShippingPriceSet),
    total: moneyOf(node.totalPriceSet),
  };
}

function normalizeProduct(node) {
  if (!node) return null;
  const productImage = node.featuredMedia?.preview?.image || null;
  return {
    id: node.id,
    title: node.title || null,
    status: node.status || null,
    image: productImage?.url ? { url: productImage.url, altText: productImage.altText || null } : null,
    variants: (node.variants?.nodes || []).map((v) => {
      const image = v.image || productImage;
      return {
        id: v.id,
        title: v.title || null,
        sku: v.sku || null,
        price: v.price != null ? String(v.price) : null,
        inventoryQuantity: Number.isFinite(Number(v.inventoryQuantity)) ? Number(v.inventoryQuantity) : null,
        image: image?.url ? { url: image.url, altText: image.altText || null } : null,
      };
    }),
  };
}

function normalizePageInfo(pageInfo) {
  return {
    hasNextPage: pageInfo?.hasNextPage === true,
    endCursor: pageInfo?.endCursor || null,
  };
}

// ---------------------------------------------------------------------------
// Fetchers. Each returns `{ ok: true, ... }` or the runGraphql failure
// `{ ok: false, status: 'forbidden' | 'unavailable' | 'invalid' | 'not_found', error, details }`.
// ---------------------------------------------------------------------------

const NOT_FOUND = { ok: false, status: "not_found", error: "Draft order not found." };

async function listDraftOrders({ tenant, search, limit, cursor, httpClient }) {
  const term = sanitizeSearchTerm(search);
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrders",
    query: LIST_QUERY,
    variables: { first: clampPageSize(limit), after: cursor || null, query: term || null },
  });
  if (!outcome.ok) return outcome;
  return {
    ok: true,
    draftOrders: (outcome.result?.nodes || []).map(normalizeDraftSummary).filter(Boolean),
    pageInfo: normalizePageInfo(outcome.result?.pageInfo),
  };
}

async function getDraftOrder({ tenant, id, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrder",
    query: GET_QUERY,
    variables: { id: toDraftGid(id) },
  });
  if (!outcome.ok) return outcome;
  if (!outcome.result) return NOT_FOUND;
  return { ok: true, draftOrder: normalizeDraftDetail(outcome.result) };
}

async function getDraftOrderTimeline({ tenant, id, limit, cursor, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrder",
    query: TIMELINE_QUERY,
    variables: { id: toDraftGid(id), first: clampPageSize(limit), after: cursor || null },
  });
  if (!outcome.ok) return outcome;
  if (!outcome.result) return NOT_FOUND;
  return {
    ok: true,
    events: (outcome.result.events?.nodes || []).map(normalizeEvent).filter(Boolean),
    pageInfo: normalizePageInfo(outcome.result.events?.pageInfo),
  };
}

async function calculateDraftOrder({ tenant, input, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderCalculate",
    mutation: true,
    query: CALCULATE_MUTATION,
    variables: { input },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, calculated: normalizeCalculated(outcome.result?.calculatedDraftOrder) };
}

async function createDraftOrder({ tenant, input, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderCreate",
    mutation: true,
    query: CREATE_MUTATION,
    variables: { input },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, draftOrder: normalizeDraftDetail(outcome.result?.draftOrder) };
}

async function updateDraftOrder({ tenant, id, input, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderUpdate",
    mutation: true,
    query: UPDATE_MUTATION,
    variables: { id: toDraftGid(id), input },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, draftOrder: normalizeDraftDetail(outcome.result?.draftOrder) };
}

async function deleteDraftOrder({ tenant, id, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderDelete",
    mutation: true,
    query: DELETE_MUTATION,
    variables: { input: { id: toDraftGid(id) } },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, deletedId: outcome.result?.deletedId ? toNumericId(outcome.result.deletedId) : null };
}

/**
 * paymentPending=false marks the draft as paid and creates a paid order;
 * paymentPending=true creates the order with payment still due.
 */
async function completeDraftOrder({ tenant, id, paymentPending = false, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderComplete",
    mutation: true,
    query: COMPLETE_MUTATION,
    variables: { id: toDraftGid(id), paymentPending: paymentPending === true },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, draftOrder: normalizeDraftDetail(outcome.result?.draftOrder) };
}

function buildInvoiceEmail({ to, subject, message } = {}) {
  const email = {};
  if (to && String(to).trim()) email.to = String(to).trim();
  if (subject && String(subject).trim()) email.subject = String(subject).trim().slice(0, 255);
  if (message && String(message).trim()) email.customMessage = String(message).trim().slice(0, 5000);
  return Object.keys(email).length ? email : null;
}

async function sendDraftOrderInvoice({ tenant, id, email, httpClient }) {
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "draftOrderInvoiceSend",
    mutation: true,
    query: INVOICE_MUTATION,
    variables: { id: toDraftGid(id), email: buildInvoiceEmail(email) },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, draftOrder: normalizeDraftDetail(outcome.result?.draftOrder) };
}

async function searchProducts({ tenant, search, limit, httpClient }) {
  const term = sanitizeSearchTerm(search);
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "products",
    query: PRODUCT_SEARCH_QUERY,
    variables: { first: clampPageSize(limit), query: term || null },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, products: (outcome.result?.nodes || []).map(normalizeProduct).filter(Boolean) };
}

async function searchCustomers({ tenant, search, limit, httpClient }) {
  const term = sanitizeSearchTerm(search);
  const outcome = await runGraphql({
    tenant,
    httpClient,
    rootField: "customers",
    query: CUSTOMER_SEARCH_QUERY,
    variables: { first: Math.min(clampPageSize(limit), 20), query: term || null },
  });
  if (!outcome.ok) return outcome;
  return { ok: true, customers: (outcome.result?.nodes || []).map(normalizeCustomer).filter(Boolean) };
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  MAX_LINE_ITEMS,
  buildDraftOrderInput,
  buildInvoiceEmail,
  sanitizeSearchTerm,
  normalizeDraftSummary,
  normalizeDraftDetail,
  normalizeCalculated,
  normalizeProduct,
  toDraftGid,
  listDraftOrders,
  getDraftOrder,
  getDraftOrderTimeline,
  calculateDraftOrder,
  createDraftOrder,
  updateDraftOrder,
  deleteDraftOrder,
  completeDraftOrder,
  sendDraftOrderInvoice,
  searchProducts,
  searchCustomers,
};
