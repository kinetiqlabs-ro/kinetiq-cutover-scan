const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function migrate(shop, token) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...TOKEN_PARAMS, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }),
  });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
export async function refresh(shop, rt) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
