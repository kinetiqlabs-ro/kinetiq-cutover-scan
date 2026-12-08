import { saveTokens } from '@acme/shopify-tokens';
export async function callback(shop: string, code: string) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: '1' }) });
  const d = await r.json();
  await saveTokens(shop, d);
}
