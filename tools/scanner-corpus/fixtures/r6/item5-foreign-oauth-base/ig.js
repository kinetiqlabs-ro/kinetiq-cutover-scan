const GRAPH = 'https://graph.facebook.com/v19.0';
// Shopify app that syncs posts
export async function cb(code) {
  return fetch(`${GRAPH}/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: A, client_secret: B, code }) });
}
export const push = (shop) => fetch(`https://${shop}/admin/api/2026-10/graphql.json`);
