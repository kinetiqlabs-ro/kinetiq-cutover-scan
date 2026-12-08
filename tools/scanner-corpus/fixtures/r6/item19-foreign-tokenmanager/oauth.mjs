export async function callback(shop, code) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: '1' }) });
  const { access_token, refresh_token } = await r.json();
  await db.save({ shop, access_token, refresh_token });
}
