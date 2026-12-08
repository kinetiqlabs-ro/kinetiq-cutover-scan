import { tokens } from './token-store.mjs';
export async function sync(shop) {
  const token = await tokens.getAccessToken(shop);
  return fetch(`https://${shop}/admin/api/2026-10/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': token } });
}
