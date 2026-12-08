const TOKEN_URL = 'https://SHOP/admin/oauth/access_token';
export async function callback(shop, code) {
  const r = await fetch(TOKEN_URL.replace('SHOP', shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  const { access_token } = await r.json();
  return access_token;
}
