export async function migrate(shop, token) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: process.env.KEY, client_secret: process.env.SECRET,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token,
      subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token', expiring: '1' }),
  });
  const data = await r.json();
  await db.shop.update({ shop, accessToken: data.access_token, refreshToken: data.refresh_token });
}
export async function refresh(shop, rt) {
  return fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: 'x', client_secret: 'y', grant_type: 'refresh_token', refresh_token: rt }) });
}
