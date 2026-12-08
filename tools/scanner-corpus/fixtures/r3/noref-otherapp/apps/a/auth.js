
export async function cb(shop, code) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: '1' }) });
  const { access_token } = await r.json();
  await db.shop.upsert({ shop, token: access_token });
}