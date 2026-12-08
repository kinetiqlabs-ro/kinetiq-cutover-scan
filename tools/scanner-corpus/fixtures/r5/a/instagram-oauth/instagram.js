const GRAPH = 'https://graph.facebook.com/v19.0';
// Shopify app: sync Instagram posts into the shop
export async function igCallback(code) {
  const r = await fetch(`${GRAPH}/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: FB_ID, client_secret: FB_SECRET, code, redirect_uri: R }) });
  return r.json();
}
export async function pushToShop(shop, token, q) {
  return fetch(`https://${shop}/admin/api/2025-01/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body: q });
}
