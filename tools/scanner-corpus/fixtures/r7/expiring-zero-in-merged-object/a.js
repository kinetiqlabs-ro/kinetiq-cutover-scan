const BASE = { client_id: ID, client_secret: SECRET, expiring: 0 };
export async function cb(shop, code) {
  return fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ ...BASE, code }) });
}
