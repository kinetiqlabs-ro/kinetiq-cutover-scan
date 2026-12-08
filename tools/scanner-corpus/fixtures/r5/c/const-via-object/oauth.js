const TOKEN_PATH = '/admin/oauth/access_token';
const urls = { token: TOKEN_PATH };
export async function callback(shop, code) {
  const r = await fetch('https://' + shop + urls.token, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  return (await r.json()).access_token;
}
