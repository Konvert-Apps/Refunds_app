const fetch = require('node-fetch');

const API_VERSION = process.env.SHOPIFY_API_VERSION || '2024-07';

/**
 * Append text to a Shopify order's persistent Notes field (Admin GraphQL).
 * Reads the existing note, then writes back existingNote + "\n" + noteText
 * via orderUpdate(input: { id, note }), same pattern as utils/appendOrderTags.js.
 *
 * @param shopDomain your shop subdomain (without protocol), e.g. "acme-store"
 * @param accessToken Admin API access token
 * @param orderId numeric ID (123...) or GID ("gid://shopify/Order/...")
 * @param noteText text to append to the order's Notes field
 */
async function appendOrderNote({ shopDomain, accessToken, orderId, noteText }) {
  if (!shopDomain || !accessToken || !orderId || !noteText) {
    throw new Error('appendOrderNote: missing required params');
  }

  const gid = String(orderId).startsWith('gid://')
    ? String(orderId)
    : `gid://shopify/Order/${orderId}`;

  const endpoint = `https://${shopDomain}.myshopify.com/admin/api/${API_VERSION}/graphql.json`;
  const headers = {
    'Content-Type': 'application/json',
    'X-Shopify-Access-Token': accessToken,
  };

  const getQuery = `
    query GetOrderNote($id: ID!) {
      order(id: $id) { id note }
    }
  `;
  const getResp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query: getQuery, variables: { id: gid } }),
  });
  const getJson = await getResp.json();
  if (getJson.errors?.length) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(getJson.errors)}`);
  }
  const existingNote = getJson?.data?.order?.note || '';
  const combinedNote = existingNote ? `${existingNote}\n${noteText}` : noteText;

  const mutation = `
    mutation OrderUpdateNote($input: OrderInput!) {
      orderUpdate(input: $input) {
        order { id note }
        userErrors { field message }
      }
    }
  `;
  const variables = { input: { id: gid, note: combinedNote } };

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query: mutation, variables }),
  });
  const json = await resp.json();

  if (json.errors?.length) {
    throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  const ue = json?.data?.orderUpdate?.userErrors || [];
  if (ue.length) {
    throw new Error(`Shopify userErrors: ${JSON.stringify(ue)}`);
  }
  return json?.data?.orderUpdate?.order || null;
}

module.exports = { appendOrderNote };
