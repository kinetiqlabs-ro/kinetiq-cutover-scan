const pkg = '{"name":"app","dependencies":{"express":"^4"}}';
const refresh = `export async function refresh(shop, rt) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
`;
const theme = { 'extensions/t/shopify.extension.toml': ['name = "t"', 'type = "theme"', ''].join(String.fromCharCode(10)) };
export const cases = [
{ name: 'body-var-spread-code', expect: 'OK (body var spreads TOKEN_PARAMS with expiring)', files: { 'package.json': pkg,
  'oauth.js': `const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function callback(shop, code) {
  const body = { ...TOKEN_PARAMS, code };
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify(body) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'body-var-spread-exchange', expect: 'OK (token exchange, body var spreads TOKEN_PARAMS)', files: { 'package.json': pkg,
  'migrate.js': `const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };
export async function migrate(shop, token) {
  const body = { ...TOKEN_PARAMS, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' };
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify(body) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'exported-const-other-file', expect: 'HIGH (callback without expiring; endpoint constant in constants.js)', files: { 'package.json': pkg,
  'src/constants.ts': `export const SHOPIFY_TOKEN_PATH = '/admin/oauth/access_token';
`,
  'src/oauth.ts': `import { SHOPIFY_TOKEN_PATH } from './constants';
export async function callback(shop: string, code: string) {
  const r = await fetch(°https://§{shop}§{SHOPIFY_TOKEN_PATH}°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  const { access_token } = await r.json();
  return access_token;
}
` } },
{ name: 'const-via-object', expect: 'HIGH (const goes through an urls object)', files: { 'package.json': pkg,
  'oauth.js': `const TOKEN_PATH = '/admin/oauth/access_token';
const urls = { token: TOKEN_PATH };
export async function callback(shop, code) {
  const r = await fetch('https://' + shop + urls.token, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  return (await r.json()).access_token;
}
` } },
{ name: 'const-new-url', expect: 'HIGH (new URL(TOKEN_PATH, base).toString())', files: { 'package.json': pkg,
  'oauth.js': `const TOKEN_PATH = '/admin/oauth/access_token';
export async function callback(shop, code) {
  const url = new URL(TOKEN_PATH, °https://§{shop}°).toString();
  const r = await fetch(url, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  return (await r.json()).access_token;
}
` } },
{ name: 'js-prompt-one-word', expect: 'no HIGH (prompt text in template literal)', files: { 'package.json': pkg, 'shopify.app.toml': 'name = "x"¬n',
  'prompt.js': `export const SYSTEM = °
You are a Shopify migration assistant.
Rules:
Avoid ScriptTag.create in new code.
Replace ScriptTag.save calls with an app embed.
°;
` } },
{ name: 'py-docstring-twowords', expect: 'no HIGH', files: { 'requirements.txt': 'x', 'shopify.app.toml': 'name = "x"¬n',
  'app/x.py': `def cleanup():
    """Old installs used ShopifyAPI ScriptTag.create here."""
    return None
` } },
{ name: 'toml-hash-in-multiline', expect: 'NETWORK_ACCESS_OK (declaration after a multi-line string with a hash)', files: { ...theme,
  'shopify.app.toml': `client_id = "x"
name = "x"
[build]
notes = """
Deploy with "care" # see wiki """
[network_access]
allowed_sources = ["https://api.example.com"]
` } },
{ name: 'toml-apostrophe-literal', expect: 'NETWORK_ACCESS_OK', files: { ...theme,
  'shopify.app.toml': `client_id = "x"
name = "it's"
[network_access]
allowed_sources = ['https://api.example.com']
` } },
{ name: 'toml-dotted-in-table', expect: 'MISSING (dotted key under another table)', files: { ...theme,
  'shopify.app.toml': `client_id = "x"
[access_scopes]
scopes = "read_products"
network_access.allowed_sources = []
` } },
{ name: 'toml-inline-multiline', expect: 'OK (inline table)', files: { ...theme,
  'shopify.app.toml': `client_id = "x"
network_access = { allowed_sources = ["https://api.example.com"] }
[access_scopes]
scopes = "read_products"
` } },
{ name: 'toml-subtable-before', expect: 'OK ([network_access] then [network_access.foo]?)', files: { ...theme,
  'shopify.app.toml': `client_id = "x"
[network_access.extra]
x = 1
[network_access]
allowed_sources = []
` } },
];
