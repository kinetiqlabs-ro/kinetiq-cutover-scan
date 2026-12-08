const TOKEN_PARAMS = { client_id: process.env.KEY, client_secret: process.env.SECRET, expiring: '1' };

export async function exchangeCode(shop, code) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({}, TOKEN_PARAMS, { code })) });
  const d = await r.json(); return save(shop, d.access_token, d.refresh_token);
}
export async function refresh(shop, rt) {
  return fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: process.env.KEY, client_secret: process.env.SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
}
