const pkg = '{"name":"app","dependencies":{"express":"^4"}}';
const refresh = `export async function refresh(shop, rt) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
`;
export const cases = [
{ name: 'shared-const-exchange-json', expect: 'OK (shared constant with expiring 1, token exchange)', files: { 'package.json': pkg,
  'migrate.js': `const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function migrate(shop, token) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...TOKEN_PARAMS, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }),
  });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'shared-const-exchange-urlsp', expect: 'OK (URLSearchParams)', files: { 'package.json': pkg,
  'migrate.js': `const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function migrate(shop, token) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: new URLSearchParams({ ...TOKEN_PARAMS, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'inline-exchange-plain', expect: 'OK (inline expiring, JSON.stringify)', files: { 'package.json': pkg,
  'migrate.js': `export async function migrate(shop, token) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, expiring: '1', grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'py-shared-exchange', expect: 'OK (python **TOKEN_PARAMS)', files: { 'requirements.txt': 'x',
  'app/migrate.py': `TOKEN_PARAMS = {"client_id": ID, "client_secret": SECRET, "expiring": "1"}
def migrate(shop, token):
    r = requests.post(f"https://{shop}/admin/oauth/access_token", json={**TOKEN_PARAMS, "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange", "subject_token": token, "subject_token_type": "urn:shopify:params:oauth:token-type:offline-access-token"})
    d = r.json()
    return d["access_token"], d["refresh_token"]
def refresh(shop, rt):
    return requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": ID, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": rt})
` } },
{ name: 'same-name-install-only', expect: 'HIGH install (its own base has no expiring)', files: { 'package.json': pkg,
  'oauth.js': `function migrateBody(token) {
  const base = { client_id: ID, client_secret: SECRET, expiring: '1' };
  return base;
}
export async function install(shop, code) {
  const base = { client_id: ID, client_secret: SECRET };
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: new URLSearchParams({ ...base, code }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
];
