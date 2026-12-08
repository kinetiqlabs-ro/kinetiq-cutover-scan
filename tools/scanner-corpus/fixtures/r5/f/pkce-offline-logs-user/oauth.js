export async function callback(shop, code, verifier) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, code_verifier: verifier }) });
  const data = await r.json();
  if (data.associated_user) log.warn('unexpected online token');
  await db.save({ shop, token: data.access_token });
}
