import { SHOPIFY_TOKEN_PATH } from './constants';
export async function callback(shop: string, code: string) {
  const r = await fetch(`https://${shop}${SHOPIFY_TOKEN_PATH}`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  const { access_token } = await r.json();
  return access_token;
}
