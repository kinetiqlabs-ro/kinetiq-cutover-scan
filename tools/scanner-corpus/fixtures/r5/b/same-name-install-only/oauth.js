function migrateBody(token) {
  const base = { client_id: ID, client_secret: SECRET, expiring: '1' };
  return base;
}
export async function install(shop, code) {
  const base = { client_id: ID, client_secret: SECRET };
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: new URLSearchParams({ ...base, code }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
export async function refresh(shop, rt) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
