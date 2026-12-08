import { OktaAuth, TokenManager } from '@okta/okta-auth-js';
export async function nightly(shop, row, okta) {
  const userToken = await okta.tokenManager.getAccessToken();
  return fetch(`https://${shop}/admin/api/2026-10/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': row.accessToken, 'X-User': userToken } });
}
