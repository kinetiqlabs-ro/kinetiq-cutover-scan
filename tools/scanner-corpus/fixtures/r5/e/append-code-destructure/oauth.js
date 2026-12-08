export async function callback(shop, code) {
  const params = new URLSearchParams();
  params.append('client_id', ID);
  params.append('client_secret', SECRET);
  params.append('code', code);
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: params });
  const { access_token, refresh_token, expires_in } = await r.json();
  await db.save({ shop, access_token, refresh_token, expires_in });
}
