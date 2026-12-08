const TOKEN_PATH = '/admin/oauth/access_token';
export async function callback(shop, code) {
  const url = new URL(TOKEN_PATH, `https://${shop}`).toString();
  const r = await fetch(url, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  return (await r.json()).access_token;
}
