export async function saveTokens(shop: string, d: any) { await db.save(shop, d.access_token, d.refresh_token, d.expires_in); }
export async function refresh(shop: string, refreshToken: string) {
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, grant_type: 'refresh_token', refresh_token: refreshToken }) });
  return saveTokens(shop, await r.json());
}
