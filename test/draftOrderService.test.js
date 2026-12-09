const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildDraftOrderInput,
  buildInvoiceEmail,
  sanitizeSearchTerm,
  normalizeDraftDetail,
  createDraftOrder,
  getDraftOrder,
  completeDraftOrder,
  deleteDraftOrder,
  listDraftOrders,
} = require("../services/draftOrderService");
const { describeForbidden } = require("../utils/shopifyErrors");

const tenant = { shopDomain: "acme", accessToken: "shpat_test", apiVersion: "2025-07" };

function client(body, { capture } = {}) {
  return {
    async post(url, payload) {
      if (capture) Object.assign(capture, { url, payload });
      return { data: body };
    },
  };
}

test("builds a product line and a custom line, with tags, note, customer and currency", () => {
  const { input, error } = buildDraftOrderInput({
    lineItems: [
      { variantId: "123", quantity: 2 },
      { title: "Gift wrap", price: "49.50", quantity: 1, taxable: false },
    ],
    customerId: 77,
    note: "call first",
    tags: [" vip ", "vip", "cod"],
    currencyCode: "inr",
  });

  assert.equal(error, undefined);
  assert.deepEqual(input.lineItems[0], { variantId: "gid://shopify/ProductVariant/123", quantity: 2 });
  assert.deepEqual(input.lineItems[1], {
    title: "Gift wrap",
    originalUnitPrice: "49.50",
    quantity: 1,
    taxable: false,
    requiresShipping: false,
  });
  assert.deepEqual(input.purchasingEntity, { customerId: "gid://shopify/Customer/77" });
  assert.equal(input.note, "call first");
  assert.deepEqual(input.tags, ["vip", "cod"]);
  assert.equal(input.presentmentCurrencyCode, "INR");
});

test("rejects empty carts, bad quantities and bad custom items with a readable message", () => {
  assert.match(buildDraftOrderInput({ lineItems: [] }).error, /at least one/i);
  assert.match(buildDraftOrderInput({ lineItems: [{ variantId: "1", quantity: 0 }] }).error, /quantity/i);
  assert.match(buildDraftOrderInput({ lineItems: [{ title: "", price: "5", quantity: 1 }] }).error, /title/i);
  assert.match(buildDraftOrderInput({ lineItems: [{ title: "x", price: "-5", quantity: 1 }] }).error, /price/i);
  assert.match(
    buildDraftOrderInput({ lineItems: [{ variantId: "1", quantity: 1 }], currencyCode: "rupee" }).error,
    /currency/i
  );
});

test("an empty cart is allowed only when line items are not required (calculate)", () => {
  const { input, error } = buildDraftOrderInput({ lineItems: [] }, { requireLineItems: false });
  assert.equal(error, undefined);
  assert.deepEqual(input.lineItems, []);
});

test("search terms cannot break out of Shopify's query syntax", () => {
  assert.equal(sanitizeSearchTerm('a" OR status:any \\'), "a OR status:any");
  assert.equal(sanitizeSearchTerm(null), "");
});

test("invoice email only includes fields that were provided", () => {
  assert.equal(buildInvoiceEmail({}), null);
  assert.deepEqual(buildInvoiceEmail({ to: " a@b.co ", message: "hi" }), {
    to: "a@b.co",
    customMessage: "hi",
  });
});

const draftNode = {
  id: "gid://shopify/DraftOrder/16448",
  name: "#D16448",
  status: "OPEN",
  createdAt: "2026-12-09T07:24:00Z",
  updatedAt: "2026-12-09T07:24:00Z",
  email: null,
  tags: ["vip"],
  note2: "hello",
  currencyCode: "INR",
  taxesIncluded: true,
  totalPriceSet: { presentmentMoney: { amount: "650.0", currencyCode: "INR" } },
  subtotalPriceSet: { presentmentMoney: { amount: "650.0", currencyCode: "INR" } },
  totalTaxSet: { presentmentMoney: { amount: "99.15", currencyCode: "INR" } },
  customer: null,
  order: null,
  lineItems: {
    nodes: [
      {
        id: "gid://shopify/DraftOrderLineItem/1",
        name: "Berry Baddie - 75 ML",
        title: "Berry Baddie",
        quantity: 1,
        custom: false,
        originalUnitPriceSet: { presentmentMoney: { amount: "650.0", currencyCode: "INR" } },
        discountedTotalSet: { presentmentMoney: { amount: "650.0", currencyCode: "INR" } },
        variant: { id: "gid://shopify/ProductVariant/9" },
        product: { id: "gid://shopify/Product/8" },
        image: { url: "https://cdn/x.webp", altText: null },
      },
    ],
  },
};

test("normalizes a draft order to the shape the editor uses", () => {
  const draft = normalizeDraftDetail(draftNode);
  assert.equal(draft.id, 16448);
  assert.equal(draft.note, "hello");
  assert.equal(draft.totals.tax.amount, "99.15");
  assert.equal(draft.lineItems[0].variantId, "gid://shopify/ProductVariant/9");
  assert.equal(draft.lineItems[0].custom, false);
  assert.equal(draft.lineItems[0].image.url, "https://cdn/x.webp");
});

test("createDraftOrder sends the input and returns the normalized draft", async () => {
  const captured = {};
  const result = await createDraftOrder({
    tenant,
    input: { lineItems: [{ variantId: "gid://shopify/ProductVariant/9", quantity: 1 }] },
    httpClient: client({ data: { draftOrderCreate: { draftOrder: draftNode, userErrors: [] } } }, { capture: captured }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.draftOrder.name, "#D16448");
  assert.match(captured.url, /acme\.myshopify\.com\/admin\/api\/2025-07\/graphql\.json/);
  assert.equal(captured.payload.variables.input.lineItems[0].quantity, 1);
});

test("userErrors surface as an 'invalid' failure with Shopify's message", async () => {
  const result = await createDraftOrder({
    tenant,
    input: { lineItems: [] },
    httpClient: client({
      data: { draftOrderCreate: { draftOrder: null, userErrors: [{ field: ["lineItems"], message: "Add at least 1 product" }] } },
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, "invalid");
  assert.equal(result.error, "Add at least 1 product");
  assert.deepEqual(result.details, [{ field: "lineItems", message: "Add at least 1 product" }]);
});

test("a missing draft order is reported as not_found", async () => {
  const result = await getDraftOrder({ tenant, id: 1, httpClient: client({ data: { draftOrder: null } }) });
  assert.equal(result.ok, false);
  assert.equal(result.status, "not_found");
});

test("an IP-allowlist 403 is 'forbidden' and keeps Shopify's reason", async () => {
  const httpClient = {
    async post() {
      const err = new Error("Request failed with status code 403");
      err.response = {
        status: 403,
        data: { errors: "[API] This app's IP restrictions don't allow requests from 1.2.3.4." },
      };
      throw err;
    },
  };

  const result = await listDraftOrders({ tenant, httpClient });
  assert.equal(result.ok, false);
  assert.equal(result.status, "forbidden");
  assert.match(describeForbidden(result.error), /IP allowlist/);
});

test("a missing write_draft_orders scope reads as a permission problem, not a 60-day problem", async () => {
  const result = await createDraftOrder({
    tenant,
    input: { lineItems: [] },
    httpClient: client({
      errors: [{ message: "Access denied for draftOrderCreate field. Required access: `write_draft_orders` access scope." }],
    }),
  });

  assert.equal(result.status, "forbidden");
  assert.match(describeForbidden(result.error), /missing a permission/);
  assert.doesNotMatch(describeForbidden(result.error), /60 days/);
});

test("completeDraftOrder maps paymentPending and defaults to paid", async () => {
  const captured = {};
  const body = { data: { draftOrderComplete: { draftOrder: draftNode, userErrors: [] } } };

  await completeDraftOrder({ tenant, id: 16448, httpClient: client(body, { capture: captured }) });
  assert.equal(captured.payload.variables.paymentPending, false);
  assert.equal(captured.payload.variables.id, "gid://shopify/DraftOrder/16448");

  await completeDraftOrder({ tenant, id: 16448, paymentPending: true, httpClient: client(body, { capture: captured }) });
  assert.equal(captured.payload.variables.paymentPending, true);
});

test("deleteDraftOrder returns the numeric deleted id", async () => {
  const result = await deleteDraftOrder({
    tenant,
    id: 16448,
    httpClient: client({ data: { draftOrderDelete: { deletedId: "gid://shopify/DraftOrder/16448", userErrors: [] } } }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.deletedId, 16448);
});
