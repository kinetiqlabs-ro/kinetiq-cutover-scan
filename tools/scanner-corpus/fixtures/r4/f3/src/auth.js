export async function callback(shop, code) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    body: JSON.stringify({ client_id: process.env.KEY, client_secret: process.env.SECRET, code, expiring: '1' }),
  });
  const data = await r.json();
  await db.shop.upsert({ shop, accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000 });
}
