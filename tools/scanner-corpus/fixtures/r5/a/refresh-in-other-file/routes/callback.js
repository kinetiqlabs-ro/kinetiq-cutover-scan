import { tokenUrl } from '../lib/urls.js';
export async function callback(shop, code) {
  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });
  const { access_token, refresh_token, expires_in } = await r.json();
  await db.save({ shop, access_token, refresh_token, expires_in });
}
