const pkg = '{"name":"app","dependencies":{"express":"^4"}}';
const COMPOSER = JSON.stringify({ require: { 'kyon147/laravel-shopify': '^25.2' } });
const LOCK = JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: 'v25.3.0' }] });
const CFG = ["<?php", "return [", "  'expiring_offline_tokens' => (bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false),", "];", ""].join(String.fromCharCode(10));
export const cases = [
{ name: 'pkce-offline-logs-user', expect: 'HIGH (offline PKCE callback that logs associated_user if present)', files: { 'package.json': pkg,
  'oauth.js': `export async function callback(shop, code, verifier) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, code_verifier: verifier }) });
  const data = await r.json();
  if (data.associated_user) log.warn('unexpected online token');
  await db.save({ shop, token: data.access_token });
}
` } },
{ name: 'laravel-env-testing-only', expect: 'HIGH (only .env.testing turns it on)', files: { 'composer.json': COMPOSER, 'composer.lock': LOCK, 'config/shopify-app.php': CFG, '.env.testing': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=true', '.env.example': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=false' } },
{ name: 'okta-tokenmanager', expect: 'MEDIUM raw (Okta TokenManager unrelated)', files: { 'package.json': pkg,
  'jobs/sync.js': `import { OktaAuth, TokenManager } from '@okta/okta-auth-js';
export async function nightly(shop, row, okta) {
  const userToken = await okta.tokenManager.getAccessToken();
  return fetch(°https://§{shop}/admin/api/2026-10/graphql.json°, { method: 'POST', headers: { 'X-Shopify-Access-Token': row.accessToken, 'X-User': userToken } });
}
` } },
];
