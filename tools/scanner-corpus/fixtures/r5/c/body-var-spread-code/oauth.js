const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function callback(shop, code) {
  const body = { ...TOKEN_PARAMS, code };
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify(body) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
export async function refresh(shop, rt) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
