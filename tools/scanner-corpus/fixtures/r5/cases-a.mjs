const pkg = '{"name":"app","dependencies":{"express":"^4"}}';
const refresh = `export async function refresh(shop, rt) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });
  return r.json();
}
`;
export const cases = [
{ name: 'const-replace-js', expect: 'HIGH no expiring (const used via .replace)', files: { 'package.json': pkg, 'oauth.js': `const TOKEN_URL = 'https://SHOP/admin/oauth/access_token';
export async function callback(shop, code) {
  const r = await fetch(TOKEN_URL.replace('SHOP', shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });
  const { access_token } = await r.json();
  return access_token;
}
` } },
{ name: 'const-sub-ruby', expect: 'HIGH no expiring (ruby const .sub)', files: { 'Gemfile.lock': 'GEM\n', 'app/oauth.rb': `TOKEN_URL = "https://SHOP/admin/oauth/access_token".freeze
class Oauth
  def callback(shop, code)
    res = Net::HTTP.post_form(URI(TOKEN_URL.sub("SHOP", shop)), client_id: ID, client_secret: SECRET, code: code)
    JSON.parse(res.body)["access_token"]
  end
end
` } },
{ name: 'php-alias-oauth', expect: 'HIGH TOKEN_AUTH_LIB (aliased OAuth::callback)', files: { 'composer.json': '{"require":{"shopify/shopify-api":"^5.0"}}', 'src/Auth.php': `<?php
use Shopify¬Auth¬OAuth as ShopifyOAuth;
class AuthController {
  public function callback($request) {
    $session = ShopifyOAuth::callback($request->cookie(), $request->query());
    return $session;
  }
}
` } },
{ name: 'refresh-in-other-file', expect: 'no HIGH NO_REFRESH (refresh in sibling file via helper)', files: { 'package.json': pkg,
  'lib/urls.js': `export const tokenUrl = (shop) => °https://§{shop}/admin/oauth/access_token°;
`,
  'routes/callback.js': `import { tokenUrl } from '../lib/urls.js';
export async function callback(shop, code) {
  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });
  const { access_token, refresh_token, expires_in } = await r.json();
  await db.save({ shop, access_token, refresh_token, expires_in });
}
`,
  'jobs/refresh.js': `import { tokenUrl } from '../lib/urls.js';
export async function refreshShop(shop) {
  const row = await db.get(shop);
  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: row.refresh_token }) });
  await db.save({ shop, ...(await r.json()) });
}
` } },
{ name: 'refresh-py-other-file', expect: 'no HIGH NO_REFRESH (python refresh in separate module using helper)', files: { 'requirements.txt': 'flask',
  'app/shopify_urls.py': `def token_url(shop):
    return f"https://{shop}/admin/oauth/access_token"
`,
  'app/views.py': `import requests
from .shopify_urls import token_url
def callback(shop, code):
    r = requests.post(token_url(shop), data={"client_id": ID, "client_secret": SECRET, "code": code, "expiring": "1"})
    d = r.json()
    save(shop, d["access_token"], d["refresh_token"])
`,
  'app/tasks.py': `import requests
from .shopify_urls import token_url
def refresh(shop):
    row = load(shop)
    r = requests.post(token_url(shop), data={"client_id": ID, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": row.refresh_token})
    save(shop, **r.json())
` } },
{ name: 'google-refresh-silences', expect: 'HIGH NO_REFRESH (only Google refreshAccessToken exists)', files: { 'package.json': pkg,
  'oauth.js': `export async function callback(shop, code) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });
  const { access_token, refresh_token } = await r.json();
  await db.save({ shop, access_token, refresh_token });
}
`,
  'google.js': `import { google } from 'googleapis';
export async function refreshAccessToken(client) { return client.refreshAccessToken(); }
` } },
{ name: 'stripe-client-secret-expiring', expect: 'no token HIGH (stripe client_secret + coupon expiring)', files: { 'package.json': pkg,
  'shopify.js': `import '@shopify/shopify-api/adapters/node';
export const shopify = shopifyApi({ apiKey: K, apiSecretKey: S, scopes: ['read_products'] });
`,
  'billing.js': `export async function checkout(req) {
  const intent = await stripe.paymentIntents.create({ amount: 100 });
  const coupon = { code: 'WELCOME', expiring: true, days: 30 };
  return { client_secret: intent.client_secret, coupon };
}
` } },
{ name: 'instagram-oauth', expect: 'no HIGH (facebook graph /oauth/access_token, not Shopify)', files: { 'package.json': pkg,
  'instagram.js': `const GRAPH = 'https://graph.facebook.com/v19.0';
// Shopify app: sync Instagram posts into the shop
export async function igCallback(code) {
  const r = await fetch(°§{GRAPH}/oauth/access_token°, { method: 'POST', body: JSON.stringify({ client_id: FB_ID, client_secret: FB_SECRET, code, redirect_uri: R }) });
  return r.json();
}
export async function pushToShop(shop, token, q) {
  return fetch(°https://§{shop}/admin/api/2025-01/graphql.json°, { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body: q });
}
` } },
{ name: 'merged-same-name-other-fn', expect: 'HIGH (install body base has no expiring; migrate has)', files: { 'package.json': pkg,
  'oauth.js': `export async function migrate(shop, token) {
  const base = { client_id: ID, client_secret: SECRET, expiring: '1' };
  return fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ ...base, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }) });
}
export async function install(shop, code) {
  const base = { client_id: ID, client_secret: SECRET };
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ ...base, code }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'merged-conditional-const', expect: 'MEDIUM (expiring only when flag)', files: { 'package.json': pkg,
  'oauth.js': `const EXTRA = process.env.EXPIRING === 'on' ? { expiring: '1' } : {};
export async function install(shop, code) {
  const r = await fetch(°https://§{shop}/admin/oauth/access_token°, { method: 'POST', body: JSON.stringify({ ...EXTRA, client_id: ID, client_secret: SECRET, code }) });
  const { access_token, refresh_token } = await r.json();
  return { access_token, refresh_token };
}
` + refresh } },
{ name: 'php-method-defaults', expect: 'OK/MEDIUM (expiring comes from defaults() in same file)', files: { 'composer.json': '{"require":{"guzzlehttp/guzzle":"^7"}}',
  'src/Oauth.php': `<?php
class Oauth {
  private function defaults() { return ['client_id' => $this->id, 'client_secret' => $this->secret, 'expiring' => 1]; }
  public function callback($shop, $code) {
    $res = $this->http->post("https://{$shop}/admin/oauth/access_token", ['form_params' => array_merge($this->defaults(), ['code' => $code])]);
    $d = json_decode($res->getBody(), true);
    return [$d['access_token'], $d['refresh_token']];
  }
  public function refresh($shop, $rt) {
    return $this->http->post("https://{$shop}/admin/oauth/access_token", ['form_params' => ['client_id' => $this->id, 'client_secret' => $this->secret, 'grant_type' => 'refresh_token', 'refresh_token' => $rt]]);
  }
}
` } },
{ name: 'docstring-one-word', expect: 'no ScriptTag HIGH (docstring prose)', files: { 'requirements.txt': 'x', 'shopify.app.toml': 'name = "x"\nscopes = "read_products"\n',
  'app/migrate.py': `def cleanup(session):
    """
    Replaces ScriptTag.create() calls from v1 with the theme app embed.
    Previously we called
    ScriptTag.save() on install.
    """
    for t in shopify.ScriptTag.find():
        t.destroy()
` } },
{ name: 'export-default-scripttag', expect: 'HIGH SCRIPTTAG_REST (code)', files: { 'package.json': pkg, 'shopify.app.toml': 'name = "x"\n',
  'install.js': `export default async function install(session) {
  const tag = new shopify.rest.ScriptTag({ session });
  tag.src = 'https://cdn.example.com/w.js';
  tag.event = 'onload';
  await tag.save({ update: true });
}
const msg = 'Do not call ScriptTag.save in a loop';
` } },
{ name: 'scripttag-code-after-string', expect: 'HIGH (real ScriptTag.create after a string on the same line)', files: { 'package.json': pkg, 'shopify.app.toml': 'name = "x"\n',
  'install.js': `export async function install(session) { logger.info('installing script'); await ScriptTag.create({ session, src: SRC, event: 'onload' }); }
` } },
];
