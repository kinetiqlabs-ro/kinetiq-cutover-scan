import { SHOPIFY_TOKEN_PATH } from './constants';
export async function callback(shop: string, code: string) {
  const r = await fetch(`https://${shop}${SHOPIFY_TOKEN_PATH}`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 0 }) });
  return (await r.json()).access_token;
}
