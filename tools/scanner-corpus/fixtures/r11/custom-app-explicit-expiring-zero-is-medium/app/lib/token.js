export async function getToken(shop, code) {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: process.env.ID, client_secret: process.env.SECRET, code, expiring: 0 }),
  });
  return res.json();
}
