import { tokenUrl } from '../lib/urls.js';
export async function refreshShop(shop) {
  const row = await db.get(shop);
  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: row.refresh_token }) });
  await db.save({ shop, ...(await r.json()) });
}
