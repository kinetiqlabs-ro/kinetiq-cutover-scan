
export async function installLegacy(shop, code) {
  const body = { client_id: ID, client_secret: SECRET, code };
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}
export async function installNew(shop, code) {
  const body = { client_id: ID, client_secret: SECRET, code, expiring: '1' };
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}
export async function refresh(shop, rt) { return fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) }); }
