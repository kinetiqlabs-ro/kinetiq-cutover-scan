export async function callback(shop, code, opts) {
  const body = { client_id: K, client_secret: S, code };
  if (opts.expiringEnabled) {
    log.debug('expiring tokens on');
    body.expiring = '1';
  }
  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify(body) });
  const d = await r.json(); save(d.access_token, d.refresh_token);
}
function refresh(){ return fetch(`https://${shop}/admin/oauth/access_token`, {method:'POST', body: JSON.stringify({client_id:K, client_secret:S, grant_type:'refresh_token', refresh_token: rt})}); }
