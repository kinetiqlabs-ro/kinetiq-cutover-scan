export async function callback(req, res) {
  const { shop, code } = req.query;
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: process.env.KEY, client_secret: process.env.SECRET, code }),
  });
  const data = await r.json();
  await db.shop.upsert({ shop, accessToken: data.access_token });
}
