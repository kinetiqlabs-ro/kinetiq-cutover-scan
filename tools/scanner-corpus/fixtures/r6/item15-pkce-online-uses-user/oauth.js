export async function exchange(shop, code, verifier) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, code_verifier: verifier }) });
  const data = await r.json();
  return { token: data.access_token, user: data.associated_user };
}
