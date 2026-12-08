import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scan, formatText } from '../kinetiq-cutover-scan.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'kinetiq-cutover-scan.mjs');

// Every temp dir is removed when the file's tests finish.
const TMP_DIRS = [];
function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  TMP_DIRS.push(d);
  return d;
}
after(() => {
  for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files) {
  const dir = tmpDir('scs-');
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}
const ids = (r) => r.findings.map((f) => f.id).sort();
// a real refresh handler in the app (a library helper call, not a request site), for fixtures that are about something else
const FRESH = { 'zz-fresh.js': 'export const keepFresh = (s) => ensureOfflineTokenIsNotExpired(s);\n' };

const REMIX_BASE = `import { shopifyApp, ApiVersion } from "@shopify/shopify-app-remix/server";
const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiVersion: ApiVersion.October25,
  future: {
    unstable_newEmbeddedAuthStrategy: true,%FLAG%
  },
});
export default shopify;
`;

test('remix template without flag -> HIGH TOKEN_FLAG_MISSING', () => {
  const r = scan(repo({ 'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '') }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING']);
  assert.equal(r.findings[0].line, 2);
});

test('remix template with flag true -> info only', () => {
  const r = scan(repo({ 'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '\n    expiringOfflineAccessTokens: true,') }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK']);
  assert.equal(r.counts.high, 0);
});

test('react-router template with flag false -> HIGH TOKEN_FLAG_FALSE', () => {
  const src = REMIX_BASE.replace('shopify-app-remix', 'shopify-app-react-router')
    .replace('%FLAG%', '\n    expiringOfflineAccessTokens: false,');
  const r = scan(repo({ 'app/shopify.server.ts': src }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_FALSE']);
});

test('flag set in a separate config file is honoured', () => {
  const r = scan(repo({
    'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '\n    ...futureFlags,'),
    'app/future.ts': 'export const futureFlags = { expiringOfflineAccessTokens: true };',
  }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK']);
});

test('express template without the flag -> HIGH TOKEN_FLAG_MISSING, no duplicate for its auth.callback()', () => {
  const r = scan(repo({
    'web/shopify.js': `import { shopifyApp } from "@shopify/shopify-app-express";\nconst s = shopifyApp({});`,
    'web/index.js': `app.get(shopify.config.auth.callbackPath, shopify.auth.callback(), redirect);`,
  }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING']);
});

const SCHEMA = (extra) => `model Session {\n  id String @id\n  shop String\n  accessToken String\n${extra}}\n`;

test('template with flag but Session model lacks refreshToken -> HIGH', () => {
  const src = REMIX_BASE.replace('%FLAG%', '\n    expiringOfflineAccessTokens: true,');
  const r = scan(repo({ 'app/shopify.server.ts': src, 'prisma/schema.prisma': SCHEMA('') }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_SESSION_NO_REFRESH_COLUMNS']);
  const ok = scan(repo({ 'app/shopify.server.ts': src, 'prisma/schema.prisma': SCHEMA('  refreshToken String?\n  refreshTokenExpires DateTime?\n') }));
  assert.deepEqual(ids(ok), ['TOKEN_FLAG_OK']);
});

test('old @shopify/shopify-app-remix major -> MEDIUM', () => {
  const r = scan(repo({
    'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', ''),
    'package.json': JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': '^3.7.0' } }, null, 2),
  }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING', 'TOKEN_REMIX_LIB_OLD']);
});

const RUBY_INIT = (flag) => `ShopifyApp.configure do |config|\n  config.embedded_app = true\nend\n\nShopifyAPI::Context.setup(\n  api_key: ShopifyApp.configuration.api_key,\n  is_embedded: true,${flag}\n)\n`;
const RUBY_SCHEMA = (extra) => `ActiveRecord::Schema[7.1].define(version: 1) do\n  create_table "shops", force: :cascade do |t|\n    t.string "shopify_domain", null: false\n    t.string "shopify_token", null: false\n${extra}  end\nend\n`;

test('Ruby: Context.setup without flag -> HIGH; old gems and shops table flagged', () => {
  const r = scan(repo({
    'config/initializers/shopify_app.rb': RUBY_INIT(''),
    'db/schema.rb': RUBY_SCHEMA(''),
    'Gemfile.lock': 'GEM\n  specs:\n    shopify_api (14.8.0)\n    shopify_app (22.5.1)\n',
  }));
  assert.deepEqual(ids(r), ['TOKEN_RUBY_FLAG_MISSING', 'TOKEN_RUBY_GEM_OLD', 'TOKEN_RUBY_GEM_OLD', 'TOKEN_SHOPS_NO_REFRESH_COLUMNS']);
  assert.equal(r.findings.find((f) => f.id === 'TOKEN_RUBY_FLAG_MISSING').line, 5);
});

test('Ruby: flag true, refresh columns, new gems -> info only', () => {
  const r = scan(repo({
    'config/initializers/shopify_app.rb': RUBY_INIT('\n  expiring_offline_access_tokens: true,'),
    'db/schema.rb': RUBY_SCHEMA('    t.datetime "expires_at"\n    t.string "refresh_token"\n    t.datetime "refresh_token_expires_at"\n'),
    'Gemfile.lock': 'GEM\n  specs:\n    shopify_api (16.4.0)\n    shopify_app (23.0.4)\n',
  }));
  assert.deepEqual(ids(r), ['TOKEN_RUBY_FLAG_OK']);
});

test('Ruby: config.script_tags set -> HIGH; empty array ignored', () => {
  const r = scan(repo({ 'config/initializers/shopify_app.rb': `ShopifyApp.configure do |config|\n  config.script_tags = [\n    { event: 'onload', src: 'https://x/app.js' }\n  ]\nend\n` }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_RUBY_CONFIG']);
  assert.equal(r.findings[0].line, 2);
  assert.equal(scan(repo({ 'a.rb': 'config.script_tags = []' })).findings.length, 0);
});

test('hand-rolled OAuth without expiring -> HIGH', () => {
  const r = scan(repo({ 'server/oauth.js': `
const res = await fetch(\`https://\${shop}/admin/oauth/access_token\`, {
  method: 'POST',
  body: new URLSearchParams({ client_id, client_secret, code }),
});` }));
  assert.deepEqual(ids(r), ['TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(r.findings[0].line, 2);
});

test('hand-rolled OAuth with expiring=1 and refresh handling -> info only', () => {
  const r = scan(repo({ ...FRESH, 'server/oauth.js': `
const body = new URLSearchParams({ client_id, client_secret, code, expiring: '1' });
await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body });
save(json.access_token, json.refresh_token, json.expires_in);` }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK']);
});

test('expiring=1 without any refresh handling -> HIGH TOKEN_NO_REFRESH', () => {
  const r = scan(repo({ 'server/oauth.js': `await fetch("https://shop.myshopify.com/admin/oauth/access_token", { method: 'POST', body: 'client_secret=s&expiring=1' });` }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK', 'TOKEN_NO_REFRESH']);
});

test('ruby/php/python syntaxes for expiring are recognised', () => {
  for (const [file, src] of [
    ['a.rb', `post("/admin/oauth/access_token", { code: code, expiring: 1 }); save(refresh_token)`],
    ['a.php', `$p = ["code" => $code, "expiring" => 0]; $u = "/admin/oauth/access_token";`],
    ['a.py', `requests.post(url + "/admin/oauth/access_token", data={"code": c, "expiring": "1", "x": refresh_token})`],
  ]) {
    const r = scan(repo({ ...FRESH, [file]: src }));
    const want = file === 'a.php' ? ['TOKEN_EXPIRING_ZERO'] : ['TOKEN_EXPIRING_OK'];
    assert.deepEqual(ids(r), want, file);
  }
});

test('refresh / rotation request (refresh_token, no code) -> LOW, not HIGH', () => {
  const r = scan(repo({ 'app/jobs/rotate.rb': `uri = URI("https://#{d}/admin/oauth/access_token")\npost_data = { client_id: k, client_secret: s, refresh_token: params[:refresh_token], access_token: t }` }));
  assert.deepEqual(ids(r), ['TOKEN_REFRESH_REQUEST']);
  const both = scan(repo({ 'a.js': `fetch(shop + "/admin/oauth/access_token", { body: JSON.stringify({ client_id, code, x }) }); const refresh_token = j.refresh_token;` }));
  assert.deepEqual(ids(both), ['TOKEN_NO_EXPIRING_PARAM']);
});

test('test folders and *.test.* files are skipped unless includeTests', () => {
  const MUT = 'admin.graphql(`mutation { scriptTagCreate(input: {src: "https://x"}) { scriptTag { id } } }`)';
  const files = { 'test/a.rb': `ShopifyAPI::ScriptTag.all`, 'src/b.test.ts': MUT, 'spec/c_spec.rb': MUT };
  assert.equal(scan(repo(files)).findings.length, 0);
  assert.equal(scan(repo(files), { includeTests: true }).findings.length, 3);
});

test('token exchange grant without expiring -> HIGH', () => {
  const r = scan(repo({ 'x.ts': `fetch(u, { method: 'POST', body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: t, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }) });` }));
  assert.deepEqual(ids(r), ['TOKEN_NO_EXPIRING_PARAM']);
});

test('expiring set in another file -> MEDIUM', () => {
  const r = scan(repo({
    ...FRESH,
    'a.ts': `fetch(shop + "/admin/oauth/access_token", { body })`,
    'params.ts': `export const extra = { client_secret: SECRET, expiring: 1 };\nexport const save = (j) => db.put(j.refresh_token);`,
  }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_ELSEWHERE']);
});

test('shopify-api library tokenExchange -> MEDIUM', () => {
  const r = scan(repo({ 'web/auth.ts': `const { session } = await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType });` }));
  assert.deepEqual(ids(r), ['TOKEN_LIB_CALL']);
});

test('REST script_tags.json -> HIGH', () => {
  const r = scan(repo({ 'web/st.js': `await client.post({ path: 'script_tags', data: { script_tag: { event: 'onload', src } } });` }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_REST']);
});

test('REST script_tags with order_status scope -> HIGH x2', () => {
  const r = scan(repo({ 'web/st.js': `fetch(\`/admin/api/2024-01/script_tags.json\`, { body: JSON.stringify({ script_tag: { src, display_scope: 'order_status' } }) });` }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_ORDER_STATUS', 'SCRIPTTAG_REST']);
});

test('Ruby ShopifyAPI::ScriptTag and shopify-api rest.ScriptTag -> HIGH', () => {
  assert.deepEqual(ids(scan(repo({ 'a.rb': `ShopifyAPI::ScriptTag.new(session: s)` }))), ['SCRIPTTAG_REST']);
  assert.deepEqual(ids(scan(repo({ 'a.js': `const st = new shopify.rest.ScriptTag({ session });` }))), ['SCRIPTTAG_REST']);
});

test('GraphQL scriptTagCreate with ALL scope -> HIGH x2; delete -> info', () => {
  const r = scan(repo({ 'q.graphql': `mutation { scriptTagCreate(input: { src: "https://x/y.js", displayScope: ALL }) { scriptTag { id } } }\nmutation { scriptTagDelete(id: $id) { deletedScriptTagId } }` }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_DELETE', 'SCRIPTTAG_GQL_WRITE', 'SCRIPTTAG_ORDER_STATUS']);
});

test('GraphQL scriptTags query alone -> LOW', () => {
  const r = scan(repo({ 'q.ts': 'const Q = `query { scriptTags(first: 10) { nodes { id src } } }`;' }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_GQL_QUERY']);
});

test('script tag scopes in shopify.app.toml -> LOW, not REST', () => {
  const r = scan(repo({ 'shopify.app.toml': `[access_scopes]\nscopes = "read_products,write_script_tags"\n` }));
  assert.deepEqual(ids(r), ['SCRIPTTAG_SCOPE']);
});

test('ignores node_modules, lockfiles and unrelated words', () => {
  const r = scan(repo({
    'node_modules/@shopify/x/index.js': `scriptTagCreate script_tags.json /admin/oauth/access_token`,
    'package-lock.json': `"script_tags.json"`,
    'src/ok.tsx': `// <Script tag="x" /> scriptTagged description_tags`,
  }));
  assert.equal(r.findings.length, 0);
});

test('clean repo -> no findings, exit 0; HIGH -> exit 1; bad path -> exit 2', () => {
  const clean = repo({ 'index.js': 'console.log(1)' });
  assert.equal(spawnSync(process.execPath, [CLI, clean]).status, 0);
  const bad = repo({ 'a.js': `fetch("/admin/api/2024-01/script_tags.json", { method: 'POST', body })` });
  const p = spawnSync(process.execPath, [CLI, bad, '--json'], { encoding: 'utf8' });
  assert.equal(p.status, 1);
  assert.equal(JSON.parse(p.stdout).counts.high, 1);
  assert.equal(spawnSync(process.execPath, [CLI, path.join(clean, 'nope')]).status, 2);
});

// ---------------- regressions from independent review (v0.2.0) ----------------

test('R1: commented-out flags do not count', () => {
  const src = REMIX_BASE.replace('%FLAG%', '\n    // expiringOfflineAccessTokens: true,');
  assert.deepEqual(ids(scan(repo({ 'app/shopify.server.ts': src }))), ['TOKEN_FLAG_MISSING']);
  const src2 = REMIX_BASE.replace('%FLAG%', '\n    /* TODO expiringOfflineAccessTokens: true */\n    expiringOfflineAccessTokens: false,');
  assert.deepEqual(ids(scan(repo({ 'app/shopify.server.ts': src2 }))), ['TOKEN_FLAG_FALSE']);
  const rb = RUBY_INIT('\n  # expiring_offline_access_tokens: true,');
  assert.deepEqual(ids(scan(repo({ 'config/initializers/shopify_app.rb': rb }))), ['TOKEN_RUBY_FLAG_MISSING']);
});

test('R2: monorepo — one app flag does not cover another', () => {
  const r = scan(repo({
    'apps/a/package.json': '{}', 'apps/b/package.json': '{}',
    'apps/a/app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '\n    expiringOfflineAccessTokens: true,'),
    'apps/b/app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', ''),
  }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING', 'TOKEN_FLAG_OK']);
  assert.equal(r.findings.find((f) => f.id === 'TOKEN_FLAG_MISSING').file, 'apps/b/app/shopify.server.ts');
});

test('R3: unrelated `expiring` keys do not affect token verdicts', () => {
  const r = scan(repo({
    'server/oauth.js': `fetch(shop + "/admin/oauth/access_token", { body: JSON.stringify({ client_id, code }) });`,
    'app/coupon.ts': `const coupon = { code: 'X', expiring: true }; const g = google.refresh_token;`,
  }));
  assert.deepEqual(ids(r), ['TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(scan(repo({ 'src/rewards.ts': `export const p = { expiring: true, days: 30 };` })).findings.length, 0);
});

test('R4: token issued inside a library -> MEDIUM (library unknown) or HIGH (source never sends expiring), and a note when no token code is found', () => {
  for (const [src, severity] of [
    [`import createShopifyAuth from '@shopify/koa-shopify-auth'; app.use(createShopifyAuth({ accessMode: 'offline' }));`, 'high'],
    [`provider :shopify, ENV['KEY'], ENV['SECRET']`, 'medium'],
    [`$session = Shopify\\Auth\\OAuth::callback($cookies, $query);`, 'high'],
    [`token = shopify.Session(shop, ver).request_token(params)`, 'high'],
    [`import "github.com/bold-commerce/go-shopify/v5"\ntoken, err := goshopify.App{}.GetAccessToken(ctx, shop, code)`, 'high'],
  ]) {
    const r = scan(repo({ [src.includes('goshopify') ? 'x.go' : 'x.js']: src }));
    assert.deepEqual(ids(r), ['TOKEN_AUTH_LIB'], src);
    assert.equal(r.findings[0].severity, severity, src);
  }
  const r = scan(repo({ 'index.js': 'console.log(1)' }));
  assert.equal(r.tokenCodeFound, false);
});

test('R5: template-style ScriptTag REST resources are caught', () => {
  for (const [f, src] of [
    ['a.ts', `const tag = new admin.rest.resources.ScriptTag({ session }); tag.src = u; await tag.save({ update: true });`],
    ['a.py', `tag = shopify.ScriptTag()\ntag.src = u\ntag.save()`],
    ['a.php', `$t = new ScriptTag($session); $t->save();`],
  ]) assert.deepEqual(ids(scan(repo({ [f]: src }))), ['SCRIPTTAG_REST'], f);
  assert.deepEqual(ids(scan(repo({ 'a.php': `$all = ScriptTag::all($session);` }))), ['SCRIPTTAG_REST_READ']);
});

test('R6: expiring sent in other syntaxes is not "missing"', () => {
  const cases = [
    [`v := url.Values{"code": {c}, "expiring": {"1"}}; u := "/admin/oauth/access_token"`, 'TOKEN_EXPIRING_OK'],
    [`req := TokenReq{Code: c, Expiring: 1} // /admin/oauth/access_token`.replace('// ', 'u := "') + '"', 'TOKEN_EXPIRING_OK'],
    [`requests.post(shop + "/admin/oauth/access_token", json={"code": c, "expiring": True})`, 'TOKEN_EXPIRING_UNCERTAIN'],
    ['fetch(`https://${shop}/admin/oauth/access_token?code=${c}&expiring=${EXP}`)', 'TOKEN_EXPIRING_UNCERTAIN'],
    [`body = { code, expiring: EXPIRING }; fetch(shop + "/admin/oauth/access_token")`, 'TOKEN_EXPIRING_UNCERTAIN'],
  ];
  for (const [src, want] of cases) {
    const r = scan(repo({ ...FRESH, 'x.go': src }));
    assert.deepEqual(ids(r), [want], src);
  }
});

test('R7: online-only token exchange is not flagged HIGH', () => {
  const r = scan(repo({ 'a.ts': `const p = { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', requested_token_type: 'urn:shopify:params:oauth:token-type:online-access-token' };` }));
  assert.deepEqual(ids(r), ['TOKEN_ONLINE_ONLY']);
});

test('R8: REST delete-only is LOW; locales, .d.ts and plain functions are ignored', () => {
  assert.deepEqual(ids(scan(repo({ 'a.js': 'await fetch(`/admin/api/2025-01/script_tags/${id}.json`, { method: "DELETE" });' }))), ['SCRIPTTAG_REST_READ']);
  assert.equal(scan(repo({
    'app/locales/en.json': '{"script_tags": "Storefront scripts"}',
    'app/types/admin.types.d.ts': `export type Mutation = { scriptTagCreate?: X }; export enum S { OrderStatus = 'ORDER_STATUS' }`,
    'app/theme.js': 'function scriptTags(theme) { return []; }',
  })).findings.length, 0);
});

test('R9: Ruby — nested Gemfile.lock, dynamic flag, hash-rocket scope, legacy scripttags config', () => {
  const r = scan(repo({
    'web/config/initializers/shopify_app.rb': RUBY_INIT('\n  expiring_offline_access_tokens: ENV["EXPIRING"],'),
    'web/Gemfile.lock': 'GEM\n  specs:\n    shopify_api (14.0.0)\n    shopify_app (22.0.0)\n',
  }));
  assert.deepEqual(ids(r), ['TOKEN_RUBY_FLAG_DYNAMIC', 'TOKEN_RUBY_GEM_OLD', 'TOKEN_RUBY_GEM_OLD']);
  const st = scan(repo({ 'a.rb': `ShopifyAPI::ScriptTag.create('src' => u, 'display_scope' => 'all')` }));
  assert.deepEqual(ids(st), ['SCRIPTTAG_ORDER_STATUS', 'SCRIPTTAG_REST']);
  assert.deepEqual(ids(scan(repo({ 'a.rb': `config.scripttags = [{ event: 'onload', src: u }]` }))), ['SCRIPTTAG_RUBY_CONFIG']);
});

test('R10: CLI runs when started through a symlink/junction', () => {
  const dir = tmpDir('scs-link-');
  const link = path.join(dir, 'jn');
  fs.symlinkSync(path.dirname(CLI), link, 'junction');
  const p = spawnSync(process.execPath, [path.join(link, 'kinetiq-cutover-scan.mjs'), '--version'], { encoding: 'utf8' });
  assert.match(p.stdout, /^\d+\.\d+\.\d+/);
});

test('R11: large file with many matches scans quickly', () => {
  const big = `fetch("/admin/oauth/access_token");\n` + 'x={expiring:0};\n'.repeat(60000);
  const t = Date.now();
  const r = scan(repo({ 'big.js': big }));
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  assert.equal(r.findings[0].id, 'TOKEN_EXPIRING_ZERO');
});

test('R12: BOM package.json, CR-only lines, and oversized files are reported', () => {
  const r = scan(repo({
    'package.json': '﻿' + JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': '^3.0.0' } }),
    'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '').replace(/\n/g, '\r'),
    'huge.js': 'x'.repeat(1_100_000),
  }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING', 'TOKEN_REMIX_LIB_OLD']);
  assert.equal(r.findings[0].line, 2);
  assert.deepEqual(r.skippedLarge, ['huge.js']);
});

// ------------------------------------------------------------ network_access

const APP = (extra = '') => `client_id = "abc"\nname = "x"\n\n[access_scopes]\nscopes = "read_products"\n${extra}`;
const THEME_EXT = 'type = "theme"\nname = "t"\n';
const net = (r) => ids(r).filter((i) => i.startsWith('NETWORK_ACCESS'));
const declared = '\n[network_access]\nallowed_sources = ["https://api.example.com"]\n';

test('network: theme extension without allowed_sources -> HIGH', () => {
  const r = scan(repo({ 'shopify.app.toml': APP(), 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.equal(r.findings[0].severity, 'high');
  assert.match(r.findings[0].message, /theme app extension/);
  assert.match(r.findings[0].message, /2026-12-08/);
  assert.match(r.findings[0].message, /2027-01-01/);
});

test('network: theme extension with allowed_sources -> INFO OK', () => {
  const r = scan(repo({ 'shopify.app.toml': APP(declared), 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_OK']);
  assert.equal(r.counts.high, 0);
});

test('network: ScriptTag usage is a trigger', () => {
  const r = scan(repo({
    'shopify.app.toml': APP(),
    'app/st.js': 'await fetch("/admin/api/2025-10/script_tags.json", { method: "POST", body });',
  }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.match(r.findings.find((f) => f.id === 'NETWORK_ACCESS_MISSING').message, /ScriptTag/);
});

test('network: [app_proxy] is a trigger', () => {
  const r = scan(repo({ 'shopify.app.toml': APP('\n[app_proxy]\nurl = "https://x.com/p"\nsubpath = "p"\nprefix = "apps"\n') }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.match(r.findings[0].message, /app_proxy/);
});

test('network: write_themes scope is a trigger', () => {
  const r = scan(repo({ 'shopify.app.toml': 'client_id = "a"\n[access_scopes]\nscopes = "read_products,write_themes"\n' }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.match(r.findings[0].message, /write_themes/);
});

test('network: web pixel needs write_open_pixels to trigger', () => {
  const pixel = { 'extensions/p/shopify.extension.toml': 'type = "web_pixel_extension"\nname = "p"\n' };
  assert.deepEqual(net(scan(repo({ 'shopify.app.toml': APP(), ...pixel }))), []);
  const r = scan(repo({ 'shopify.app.toml': 'client_id = "a"\n[access_scopes]\nscopes = "write_pixels,write_open_pixels"\n', ...pixel }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.match(r.findings[0].message, /write_open_pixels/);
});

test('network: empty allowed_sources counts as declared', () => {
  const r = scan(repo({ 'shopify.app.toml': APP('\n[network_access]\nallowed_sources = []\n'), 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_OK']);
  assert.match(r.findings[0].message, /empty list is only right/);
});

test('network: commented-out declaration does not count', () => {
  const r = scan(repo({
    'shopify.app.toml': APP('\n[network_access]\n# allowed_sources = ["https://api.example.com"]\n'),
    'extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  const r2 = scan(repo({
    'shopify.app.toml': APP('\n# [network_access]\n# allowed_sources = []\n'),
    'extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  assert.deepEqual(net(r2), ['NETWORK_ACCESS_MISSING']);
});

test('network: allowed_sources outside [network_access] does not count', () => {
  const r = scan(repo({
    'shopify.app.toml': APP('\n[other]\nallowed_sources = []\n'),
    'extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
});

test('network: monorepo, one app declared and one not', () => {
  const r = scan(repo({
    'apps/a/package.json': '{}', 'apps/a/shopify.app.toml': APP(declared), 'apps/a/extensions/t/shopify.extension.toml': THEME_EXT,
    'apps/b/package.json': '{}', 'apps/b/shopify.app.toml': APP(), 'apps/b/extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  const by = Object.fromEntries(r.findings.filter((f) => f.id.startsWith('NETWORK')).map((f) => [f.file, f.id]));
  assert.deepEqual(by, { 'apps/a/shopify.app.toml': 'NETWORK_ACCESS_OK', 'apps/b/shopify.app.toml': 'NETWORK_ACCESS_MISSING' });
});

test('network: several toml configs, only the ones missing it are reported', () => {
  const r = scan(repo({
    'shopify.app.toml': APP(declared),
    'shopify.app.staging.toml': APP(),
    'extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  const by = Object.fromEntries(r.findings.filter((f) => f.id.startsWith('NETWORK')).map((f) => [f.file, f.id]));
  assert.deepEqual(by, { 'shopify.app.toml': 'NETWORK_ACCESS_OK', 'shopify.app.staging.toml': 'NETWORK_ACCESS_MISSING' });
});

test('network: checkout-only app and content-only app -> no finding', () => {
  const r = scan(repo({
    'shopify.app.toml': APP(),
    'extensions/c/shopify.extension.toml': 'type = "ui_extension"\nname = "c"\n',
  }));
  assert.deepEqual(net(r), []);
});

test('network: no shopify.app toml -> nothing evaluated (existing behaviour unchanged)', () => {
  const r = scan(repo({ 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r), []);
});

test('network: valid entries produce no ENTRY finding', () => {
  const list = [
    'https://api.app.example.com', 'wss://chat.app.example.com', 'https://*.cdn.app.example.com', 'https://api.example.com:8443',
    'https://s3.amazonaws.com/my-bucket/', 'https://s3.us-west-2.amazonaws.com/my-bucket/', 'https://storage.googleapis.com/my-bucket/',
    'https://firebasestorage.googleapis.com/v0/b/my-app.appspot.com/', 'https://my-bucket.s3.amazonaws.com',
  ].map((x) => `"${x}"`).join(',\n  ');
  const r = scan(repo({
    'shopify.app.toml': APP(`\n[network_access]\nallowed_navigation_hosts = ["app.example.com"]\nallowed_sources = [\n  ${list}\n]\n`),
    'extensions/t/shopify.extension.toml': THEME_EXT,
  }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_OK']);
});

test('network: entry-rule violations are HIGH, one finding per entry, with line numbers', () => {
  const bad = {
    'https://API.example.com': /not lowercase/,
    'http://api.example.com': /scheme http/,
    'api.example.com': /no scheme/,
    'https://api.example.com/v1': /no path/,
    'https://api.example.com/': /trailing slash/,
    'https://api.example.com:443': /port 443/,
    'https://10.0.0.1': /IP/,
    'https://localhost:3000': /localhost/,
    'https://shop.myshopify.com': /Shopify/,
    'https://cdn.shopifycdn.com': /Shopify/,
    'https://s3.amazonaws.com': /shared domain/,
    'https://*.amazonaws.com': /shared domain/,
    'https://s3.amazonaws.com/my-bucket/folder/file.js': /no path/,
    'https://s3.amazonaws.com/my-bucket': /no path/,
  };
  const toml = APP(`\n[network_access]\nallowed_sources = [\n${Object.keys(bad).map((x) => `  "${x}",`).join('\n')}\n]\n`);
  const r = scan(repo({ 'shopify.app.toml': toml, 'extensions/t/shopify.extension.toml': THEME_EXT }));
  const entries = r.findings.filter((f) => f.id === 'NETWORK_ACCESS_ENTRY');
  assert.equal(entries.length, Object.keys(bad).length);
  for (const [v, re] of Object.entries(bad)) {
    const f = entries.find((e) => e.message.includes(`"${v}"`));
    assert.ok(f, v);
    assert.equal(f.severity, 'high');
    assert.match(f.message, re, v);
    assert.equal(toml.split('\n')[f.line - 1].trim(), `"${v}",`);
  }
  assert.equal(r.counts.high, Object.keys(bad).length);
});

test('network: allowed_navigation_hosts rules', () => {
  const r = scan(repo({
    'shopify.app.toml': APP('\n[network_access]\nallowed_navigation_hosts = ["app.example.com", "https://x.example.com", "Y.example.com", "z.example.com/p", "w.example.com:8080", "*.example.com", "127.0.0.1", "localhost", "a.myshopify.com"]\nallowed_sources = []\n'),
  }));
  const e = r.findings.filter((f) => f.id === 'NETWORK_ACCESS_ENTRY');
  assert.equal(e.length, 8);
  assert.ok(!e.some((f) => f.message.includes('"app.example.com"')));
});

test('network: entries are checked even without a trigger; commented entries ignored', () => {
  const r = scan(repo({ 'shopify.app.toml': APP('\n[network_access]\nallowed_sources = [\n  # "http://old.example.com",\n  "http://x.example.com", # trailing\n]\n') }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_ENTRY']);
});

test('network: more than 30 entries -> HIGH', () => {
  const many = Array.from({ length: 31 }, (_, i) => `"https://h${i}.example.com"`).join(', ');
  const r = scan(repo({ 'shopify.app.toml': APP(`\n[network_access]\nallowed_sources = [${many}]\n`) }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_ENTRY']);
  assert.match(r.findings[0].message, /maximum is 30/);
});

test('network: CLI exit code 1 on missing, text output has a Network section, JSON has area', () => {
  const dir = repo({ 'shopify.app.toml': APP(), 'extensions/t/shopify.extension.toml': THEME_EXT });
  const t = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
  assert.equal(t.status, 1);
  assert.match(t.stdout, /== Network access/);
  assert.match(t.stdout, /NETWORK_ACCESS_MISSING/);
  const j = JSON.parse(spawnSync(process.execPath, [CLI, dir, '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(j.findings[0].area, 'network');
});

// ------------------------------------------------------------ library minimums (webhook 500 fix)

const pkgJson = (deps) => JSON.stringify({ dependencies: deps });
const RR_BASE = REMIX_BASE.replace('shopify-app-remix', 'shopify-app-react-router').replace('%FLAG%', '\n    expiringOfflineAccessTokens: true,');
const RMX_OK = REMIX_BASE.replace('%FLAG%', '\n    expiringOfflineAccessTokens: true,');

test('remix ^4.1.0 (the flag minimum) is still below 6.0.5 -> MEDIUM that explains the webhook 500', () => {
  const r = scan(repo({ 'app/shopify.server.ts': RMX_OK, 'package.json': pkgJson({ '@shopify/shopify-app-remix': '^4.1.0' }) }));
  const f = r.findings.find((x) => x.id === 'TOKEN_REMIX_LIB_OLD');
  assert.ok(f);
  assert.equal(f.severity, 'medium');
  assert.match(f.message, /6\.0\.5/);
  assert.match(f.message, /500 for uninstalled shops/);
  assert.match(f.message, /4\.1\.0 is the minimum for the flag/);
});

test('remix: exact 6.0.4 flagged, ^6.0.0 / 6.0.5 / ~6.1.0 / >=6 not', () => {
  const run = (v) => ids(scan(repo({ 'app/shopify.server.ts': RMX_OK, 'package.json': pkgJson({ '@shopify/shopify-app-remix': v }) })));
  assert.deepEqual(run('6.0.4'), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  assert.deepEqual(run('>=4.1.0 <6.0.5'), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  assert.deepEqual(run('4.1.0 - 6.0.4'), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  for (const v of ['^6.0.0', '6.0.5', '~6.1.0', '~6.0.0', '6.0.x', '6.0', '6', '6.x', '>=6.0.5', '^7.0.0', '^6.0.4 || ^5.0.0', 'latest', 'workspace:*']) assert.deepEqual(run(v), ['TOKEN_FLAG_OK'], v);
});

test('react-router: ^3.0.1 and 4.0.2 flagged, ^4.0.0 and 4.0.3 not', () => {
  const run = (v) => ids(scan(repo({ 'app/shopify.server.ts': RR_BASE, 'package.json': pkgJson({ '@shopify/shopify-app-react-router': v }) })));
  assert.deepEqual(run('^3.0.1'), ['TOKEN_FLAG_OK', 'TOKEN_REACT_ROUTER_LIB_OLD']);
  assert.deepEqual(run('4.0.2'), ['TOKEN_FLAG_OK', 'TOKEN_REACT_ROUTER_LIB_OLD']);
  assert.deepEqual(run('^4.0.0'), ['TOKEN_FLAG_OK']);
  assert.deepEqual(run('4.0.3'), ['TOKEN_FLAG_OK']);
  const f = scan(repo({ 'app/shopify.server.ts': RR_BASE, 'package.json': pkgJson({ '@shopify/shopify-app-react-router': '^3.0.1' }) })).findings.find((x) => x.id === 'TOKEN_REACT_ROUTER_LIB_OLD');
  assert.equal(f.severity, 'medium');
  assert.match(f.message, /4\.0\.3/);
});

// ------------------------------------------------------------ review 2 fixes

test('react-router: flag minimum in the message is 1.1.0', () => {
  const f = scan(repo({ 'app/shopify.server.ts': RR_BASE, 'package.json': pkgJson({ '@shopify/shopify-app-react-router': '^3.0.1' }) }))
    .findings.find((x) => x.id === 'TOKEN_REACT_ROUTER_LIB_OLD');
  assert.match(f.message, /1\.1\.0 is the minimum for the flag/);
  assert.doesNotMatch(f.message, /3\.0\.1 is the minimum/);
});

test('lockfile-pinned versions: package-lock, pnpm-lock and yarn.lock are read for these two packages', () => {
  const run = (deps, lockName, lock, base = RMX_OK) => scan(repo({ 'app/shopify.server.ts': base, 'package.json': pkgJson(deps), [lockName]: lock }));
  const remix = '@shopify/shopify-app-remix';
  const rr = '@shopify/shopify-app-react-router';
  // npm: ^6.0.0 locked at 6.0.4 is flagged; locked at 6.0.5 is not, even when the range alone ("^4.1.0") would be
  let r = run({ [remix]: '^6.0.0' }, 'package-lock.json', JSON.stringify({ packages: { [`node_modules/${remix}`]: { version: '6.0.4' } } }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  assert.match(r.findings.find((f) => f.id === 'TOKEN_REMIX_LIB_OLD').message, /locked at 6\.0\.4 in package-lock\.json/);
  r = run({ [remix]: '^6.0.0' }, 'package-lock.json', JSON.stringify({ packages: { [`node_modules/${remix}`]: { version: '6.0.5' } } }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK']);
  // npm lockfile v1 layout
  r = run({ [remix]: '^6.0.0' }, 'package-lock.json', JSON.stringify({ dependencies: { [remix]: { version: '6.0.1' } } }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  // react-router ^4.0.0 locked at 4.0.2
  r = run({ [rr]: '^4.0.0' }, 'package-lock.json', JSON.stringify({ packages: { [`node_modules/${rr}`]: { version: '4.0.2' } } }), RR_BASE);
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REACT_ROUTER_LIB_OLD']);
  // pnpm (importers format and packages format)
  r = run({ [remix]: '^6.0.0' }, 'pnpm-lock.yaml', `importers:\n  .:\n    dependencies:\n      '${remix}':\n        specifier: ^6.0.0\n        version: 6.0.4(@types/react@18.3.1)\n`);
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  r = run({ [remix]: '^6.0.0' }, 'pnpm-lock.yaml', `packages:\n  /${remix}@6.0.4:\n    resolution: {integrity: x}\n`);
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  // yarn v1 and berry
  r = run({ [remix]: '^6.0.0' }, 'yarn.lock', `"${remix}@^6.0.0":\n  version "6.0.4"\n  resolved "https://x"\n`);
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  r = run({ [remix]: '^6.0.0' }, 'yarn.lock', `"${remix}@npm:^6.0.0":\n  version: 6.0.4\n`);
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD']);
  // a lockfile that does not mention the package changes nothing
  r = run({ [remix]: '^6.0.0' }, 'package-lock.json', JSON.stringify({ packages: { 'node_modules/other': { version: '1.0.0' } } }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_OK']);
});

const NA_THEME = { 'extensions/t/shopify.extension.toml': THEME_EXT };
const declaredBy = (toml) => net(scan(repo({ 'shopify.app.toml': toml, ...NA_THEME })));

test('network: inline table, dotted key and quoted key all count as a declaration', () => {
  assert.deepEqual(declaredBy('client_id = "x"\nnetwork_access = { allowed_sources = [] }\n[access_scopes]\nscopes = "write_products"\n'), ['NETWORK_ACCESS_OK']);
  assert.deepEqual(declaredBy('client_id = "x"\nnetwork_access.allowed_sources = []\n[access_scopes]\nscopes = "write_products"\n'), ['NETWORK_ACCESS_OK']);
  assert.deepEqual(declaredBy('client_id = "x"\n[network_access]\n"allowed_sources" = []\n'), ['NETWORK_ACCESS_OK']);
  assert.deepEqual(declaredBy("client_id = \"x\"\n[network_access]\n'allowed_sources' = []\n"), ['NETWORK_ACCESS_OK']);
  assert.deepEqual(declaredBy('client_id = "x"\nnetwork_access = { allowed_navigation_hosts = ["a.example.com"], "allowed_sources" = ["https://api.example.com"] }\n'), ['NETWORK_ACCESS_OK']);
});

test('network: inline / dotted entries are still checked; look-alikes are not declarations', () => {
  assert.deepEqual(declaredBy('client_id = "x"\nnetwork_access = { allowed_sources = ["http://x.example.com"] }\n'), ['NETWORK_ACCESS_ENTRY', 'NETWORK_ACCESS_OK']);
  assert.deepEqual(declaredBy('client_id = "x"\nnetwork_access.allowed_sources = ["HTTPS://x.example.com"]\n').includes('NETWORK_ACCESS_ENTRY'), true);
  assert.deepEqual(declaredBy('client_id = "x"\n[network_access]\n[network_access.foo]\nallowed_sources = []\n'), ['NETWORK_ACCESS_MISSING']);
  assert.deepEqual(declaredBy('client_id = "x"\n[[network_access]]\nallowed_sources = []\n'), ['NETWORK_ACCESS_MISSING']);
  assert.deepEqual(declaredBy('client_id = "x"\nother = { allowed_sources = [] }\n'), ['NETWORK_ACCESS_MISSING']);
  assert.deepEqual(declaredBy('client_id = "x"\n# network_access = { allowed_sources = [] }\n'), ['NETWORK_ACCESS_MISSING']);
  assert.deepEqual(declaredBy('client_id = "x"\n[other]\nnetwork_access.allowed_sources = []\n'), ['NETWORK_ACCESS_MISSING']);
});

test('network: wildcards on the documented storage hosts and bare public suffixes are HIGH; other shared hosts are MEDIUM', () => {
  const bad = ['https://*.s3.amazonaws.com', 'https://*.s3.us-west-2.amazonaws.com', 'https://*.storage.googleapis.com'];
  const broad = ['https://*.cloudfront.net', 'https://*.herokuapp.com', 'https://herokuapp.com', 'https://*.github.io', 'https://github.io'];
  const r = scan(repo({ 'shopify.app.toml': `[network_access]\nallowed_sources = [${[...bad, ...broad].map((x) => `"${x}"`).join(', ')}]\nallowed_navigation_hosts = ["github.io", "herokuapp.com", "com", "app.example.com"]\n` }));
  const e = r.findings.filter((f) => f.id === 'NETWORK_ACCESS_ENTRY');
  assert.equal(e.length, bad.length + broad.length + 2);
  const high = e.filter((f) => f.severity === 'high');
  assert.equal(high.length, bad.length + 2);
  for (const v of bad) assert.ok(high.find((f) => f.message.includes(`"${v}"`) && /shared domain|public suffix/.test(f.message)), v);
  for (const v of broad) assert.ok(e.find((f) => f.severity === 'medium' && f.message.includes(`"${v}"`) && /too broad/.test(f.message)), v);
  assert.equal(e.filter((f) => /public suffix on its own/.test(f.message)).length, 2);
  // own hosts under those domains stay valid
  const ok = scan(repo({ 'shopify.app.toml': '[network_access]\nallowed_sources = ["https://my-app.herokuapp.com", "https://d111.cloudfront.net", "https://my-bucket.s3.amazonaws.com", "https://my-app.github.io"]\nallowed_navigation_hosts = ["my-app.herokuapp.com"]\n' }));
  assert.deepEqual(ok.findings.map((f) => f.id), []);
  assert.equal(r.counts.high, bad.length + 2);
});

test('network: cleanup-only app (ScriptTag read/delete) does not trigger MISSING', () => {
  const r = scan(repo({
    'shopify.app.toml': APP(),
    'app/cleanup.js': 'const url = "/admin/api/2025-10/script_tags.json";\nconst res = await admin.rest.get({ path: url });\nawait admin.graphql(`mutation { scriptTagDelete(id: "gid://shopify/ScriptTag/1") { deletedScriptTagId } }`);\n',
  }));
  assert.ok(r.findings.some((f) => f.id === 'SCRIPTTAG_REST_READ'));
  assert.deepEqual(net(r), []);
  const w = scan(repo({ 'shopify.app.toml': APP(), 'app/st.js': 'await admin.graphql(`mutation { scriptTagCreate(input: {src: "https://x"}) { scriptTag { id } } }`);' }));
  assert.deepEqual(net(w), ['NETWORK_ACCESS_MISSING']);
});

test('no token-looking value from scanned files is ever printed (text, JSON, CLI)', () => {
  const tok = 'shpat_' + 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const sec = 'shpss_' + '0123456789abcdef0123456789abcdef';
  const refresh = 'shprt_' + 'f00dfeed1234567890abcdef12345678';
  const dir = repo({
    '.env': `SHOPIFY_ACCESS_TOKEN=${tok}\nSHOPIFY_API_SECRET=${sec}\nREFRESH_TOKEN=${refresh}\n`,
    'package.json': pkgJson({ '@shopify/shopify-app-remix': '^3.0.0' }),
    'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', '') + `\nconst t = "${tok}"; const s = "${sec}";\n`,
    'app/oauth.js': `const r = await fetch("https://x.myshopify.com/admin/oauth/access_token", { method: "POST", body: JSON.stringify({ client_id: "k", client_secret: "${sec}", code, refresh_token: "${refresh}", access_token: "${tok}" }) });\n`,
    'app/st.js': `await fetch("/admin/api/2025-10/script_tags.json", { method: "POST", body: JSON.stringify({ script_tag: { src: "https://x/${tok}.js" } }) });\n`,
    'shopify.app.toml': `client_id = "x"\n[access_scopes]\nscopes = "write_script_tags,write_themes"\n[network_access]\nallowed_sources = ["https://x.example.com"]\n`,
    'extensions/t/shopify.extension.toml': THEME_EXT,
  });
  const r = scan(dir);
  assert.ok(r.findings.length > 3);
  const all = [formatText(r), JSON.stringify(r), spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' }).stdout,
    spawnSync(process.execPath, [CLI, dir, '--json'], { encoding: 'utf8' }).stdout].join('\n');
  for (const secret of [tok, sec, refresh, tok.slice(6), sec.slice(6), refresh.slice(6)]) assert.ok(!all.includes(secret), secret);
});

test('LICENSE is MIT and names the company', () => {
  const lic = fs.readFileSync(path.join(path.dirname(CLI), 'LICENSE'), 'utf8');
  assert.match(lic, /^MIT License/);
  assert.match(lic, /Copyright \(c\) 2026 KINETIQ LABS S\.R\.L\./);
});

// ------------------------------------------------------------ 0.4.0 review fixes

import { printable, stripComments, ID, VERSION, EXIT } from '../kinetiq-cutover-scan.mjs';

const timed = (fn) => { const t = Date.now(); const v = fn(); return { v, ms: Date.now() - t }; };
const SCANNER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('perf: adversarial single-line and newline-heavy inputs scan in about a second', () => {
  const KB900 = 900 * 1024;
  const rep = (unit) => unit.repeat(Math.floor(KB900 / unit.length));
  const patterns = ['script_tags/x', 'expiring=', 'ScriptTag', 'path: ', 'scopes = "', '=/[', '/a', '"', "'", '`', 'new ScriptTag(',
    'shopifyApp(', '@shopify/shopify-app-remix"', 'access_token', ' ', '\n', 'scope_tags', '/script_tags'];
  for (const unit of patterns) {
    for (const [name, content] of [['a.js', rep(unit)], ['a.rb', rep(unit)]]) {
      const { ms } = timed(() => scan(repo({ [name]: content })));
      assert.ok(ms < 1000, `${JSON.stringify(unit)} in ${name} took ${ms} ms`);
    }
  }
  // the original repro: schema.rb with a shops table that never ends, newline-heavy
  const dir = repo({
    'config.rb': 'ShopifyAPI::Context.setup(api_key: "x", expiring_offline_access_tokens: true)\n',
    'db/schema.rb': 'create_table "shops"\n' + '\n'.repeat(900 * 1024),
  });
  const { ms } = timed(() => scan(dir));
  assert.ok(ms < 1000, `schema.rb took ${ms} ms`);
});

test('shops table without refresh_token is still found (linear parser)', () => {
  const dir = repo({
    'config.rb': 'ShopifyAPI::Context.setup(api_key: "x", expiring_offline_access_tokens: true)\n',
    'db/schema.rb': 'create_table "shops", force: :cascade do |t|\n  t.string "shopify_domain"\nend\n',
  });
  assert.ok(ids(scan(dir)).includes('TOKEN_SHOPS_NO_REFRESH_COLUMNS'));
  const ok = repo({
    'config.rb': 'ShopifyAPI::Context.setup(api_key: "x", expiring_offline_access_tokens: true)\n',
    'db/schema.rb': 'create_table "shops", force: :cascade do |t|\n  t.string "refresh_token"\nend\n',
  });
  assert.ok(!ids(scan(ok)).includes('TOKEN_SHOPS_NO_REFRESH_COLUMNS'));
});

test('limits: file-count and total-bytes caps skip the rest and say so', () => {
  const dir = repo({ 'a.js': 'x', 'b.js': 'x', 'c.js': 'x', 'd.js': 'x', 'e.js': 'x' });
  const r = scan(dir, { limits: { maxFiles: 3 } });
  assert.equal(r.filesScanned, 3);
  assert.equal(r.skippedByLimit.files, 2);
  assert.match(formatText(r), /2 file\(s\).*not scanned because the repo exceeds the scan limits/);
  const r2 = scan(dir, { limits: { maxTotalBytes: 2 } });
  assert.equal(r2.filesScanned, 2);
  assert.equal(r2.skippedByLimit.files, 3);
  assert.equal(scan(dir).skippedByLimit.files, 0);
});

test('memory: a repo bigger than the heap is scanned file by file', () => {
  const dir = tmpDir('scs-big-');
  const chunk = 'const value = computeSomething(a, b, c); // keep this line\n'.repeat(12000); // ~700 KB
  for (let i = 0; i < 100; i++) fs.writeFileSync(path.join(dir, `f${i}.js`), chunk + `\n// ${i}\n`);
  const r = spawnSync(process.execPath, ['--max-old-space-size=48', CLI, dir, '--json'], { encoding: 'utf8', maxBuffer: 50_000_000 });
  assert.equal(r.status, 0, r.stderr.slice(0, 300));
  assert.equal(JSON.parse(r.stdout).filesScanned, 100);
});

test('lockfile: a symlinked package-lock.json pointing outside the repo is not read', (t) => {
  const outside = tmpDir('scs-out-');
  const lock = path.join(outside, 'secret.json');
  fs.writeFileSync(lock, JSON.stringify({ packages: { 'node_modules/@shopify/shopify-app-remix': { version: '6.0.1' } } }));
  const dir = repo({
    'package.json': JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': '^6.0.0' } }),
    'app/shopify.server.ts': RMX_OK,
  });
  try { fs.symlinkSync(lock, path.join(dir, 'package-lock.json'), 'file'); } catch { t.skip('cannot create symlinks here'); return; }
  const r = scan(dir);
  assert.ok(!ids(r).includes('TOKEN_REMIX_LIB_OLD'), 'outside lockfile must not be followed');
  // an in-repo regular lockfile still works
  fs.rmSync(path.join(dir, 'package-lock.json'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), fs.readFileSync(lock));
  assert.ok(ids(scan(dir)).includes('TOKEN_REMIX_LIB_OLD'));
});

test('terminal escapes from scanned values are shown escaped in text output', () => {
  const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7), RLO = String.fromCharCode(0x202e);
  assert.equal(printable(`a${ESC}]0;pwn${BEL}b`), 'a\\x1b]0;pwn\\x07b');
  assert.equal(printable(`x${RLO}y`), 'x\\u{202e}y');
  assert.equal(printable('plain text, ünïcode ok'), 'plain text, ünïcode ok');
  const dir = repo({
    'app/oauth.js': `fetch("/admin/oauth/access_token?code=1&expiring=${ESC}[31mRED${ESC}]0;pwn${BEL}"); const refresh_token = 1;`,
    'shopify.app.toml': `client_id = "x"\n[network_access]\nallowed_sources = ["http://x.example.com/${ESC}[2Jboom"]\n`,
  });
  const r = scan(dir);
  const text = formatText(r);
  assert.ok(r.findings.some((f) => f.message.includes(ESC)), 'fixture must actually carry the escape into a finding');
  assert.ok(!text.includes(ESC) && !text.includes(BEL));
  assert.match(text, /\\x1b/);
  const cli = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' }).stdout;
  assert.ok(!cli.includes(ESC) && !cli.includes(BEL));
  assert.ok(JSON.stringify(r).includes('\\u001b')); // JSON stays escaped by JSON itself
});

test('quoted values are truncated', () => {
  const long = 'x'.repeat(500);
  const r = scan(repo({ 'shopify.app.toml': `[network_access]\nallowed_sources = ["http://${long}.example.com"]\n` }));
  const f = r.findings.find((x) => x.id === 'NETWORK_ACCESS_ENTRY');
  assert.ok(f.message.length < 400);
});

test('ScriptTag cleanup file with an unrelated .create( nearby is not a write', () => {
  const src = [
    'async function cleanup(admin, db) {',
    '  const all = await admin.rest.resources.ScriptTag.all({ session });',
    '  for (const t of all.data) await admin.rest.resources.ScriptTag.delete({ session, id: t.id });',
    '  await db.auditLog.create({ data: { action: "cleanup" } });',
    '}',
  ].join('\n');
  const r = scan(repo({ 'shopify.app.toml': APP(), 'app/cleanup.js': src }));
  assert.ok(ids(r).includes('SCRIPTTAG_REST_READ'));
  assert.ok(!ids(r).includes('SCRIPTTAG_REST'));
  assert.deepEqual(net(r), []);
  assert.equal(r.counts.high, 0);
  // a real create in the same file is still found even when a read comes first
  const both = scan(repo({ 'app/x.js': src + '\nawait ScriptTag.create({ src: "https://x" });\n' + 'x'.repeat(2000) }));
  assert.ok(ids(both).includes('SCRIPTTAG_REST'));
});

test('regex literals do not hide a commented-out flag from the comment stripper', () => {
  const src = REMIX_BASE.replace('%FLAG%', '\n    // expiringOfflineAccessTokens: true,')
    .replace('const shopify', 'const clean = (s) => s.replace(/`/g, "");\nconst shopify');
  const r = scan(repo({ 'app/shopify.server.ts': src }));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING']);
  assert.equal(r.counts.high, 1);
});

test('stripComments: regex literals vs division vs strings', () => {
  const blank = (t, f = 'a.js') => stripComments(t, f);
  assert.equal(blank('const r = /\\/\\//; // c'), 'const r = /\\/\\//;     ');
  assert.equal(blank('const r = /[/]"/; // c'), 'const r = /[/]"/;     ');
  assert.equal(blank('x = a / b; // c\ny = 1'), 'x = a / b;     \ny = 1');
  assert.equal(blank('if (/`/.test(s)) {} // c'), 'if (/`/.test(s)) {}     ');
  assert.equal(blank('return /a"b/g.test(x); // c'), 'return /a"b/g.test(x);     ');
  assert.equal(blank('const u = "http://x.example"; // c'), 'const u = "http://x.example";     ');
  assert.equal(blank('let n = total\n  / count; // c'), 'let n = total\n  / count;     ');
});

test('CLI: unknown options and extra paths exit 64 with usage; help and version exit 0', () => {
  const dir = repo({ 'a.js': 'x' });
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  let r = run(dir, '--jsn');
  assert.equal(r.status, 64);
  assert.match(r.stderr, /Unknown option: --jsn/);
  assert.match(r.stderr, /Usage: kinetiq-cutover-scan/);
  assert.equal(r.stdout, '');
  assert.equal(run('-x').status, 64);
  assert.equal(run(dir, dir).status, 64);
  assert.equal(run('--help').status, 0);
  assert.match(run('--help').stdout, /64 usage error/);
  assert.equal(run('--version').stdout.trim(), VERSION);
  assert.equal(run(dir).status, 0);
  assert.equal(run(dir, '--json').status, 0);
  assert.equal(run(path.join(dir, 'does-not-exist')).status, 2);
  assert.equal(run('--', dir).status, 0);
  const high = repo({ 'shopify.app.toml': APP(), ...NA_THEME });
  assert.equal(run(high).status, 1);
  assert.deepEqual(EXIT, { OK: 0, HIGH: 1, ERROR: 2, USAGE: 64 });
});

test('a copy of the scanner inside the scanned repo is skipped and reported', () => {
  const self = fs.readFileSync(path.join(SCANNER_DIR, 'kinetiq-cutover-scan.mjs'), 'utf8');
  const r = scan(repo({ 'tools/kinetiq-cutover-scan.mjs': self, 'package.json': '{}' }));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.skippedSelf, ['tools/kinetiq-cutover-scan.mjs']);
  assert.match(formatText(r), /copy\/copies of this scanner were skipped/);
  // a same-named file without the scanner header is scanned like any other
  const other = scan(repo({ 'tools/kinetiq-cutover-scan.mjs': 'const u = "/admin/api/2025-10/script_tags.json"; fetch(u, { method: "POST" });\n' }));
  assert.deepEqual(other.skippedSelf, []);
  assert.ok(ids(other).includes('SCRIPTTAG_REST'));
});

test('scanning the real scanner folder itself reports no HIGH', () => {
  const r = scan(SCANNER_DIR);
  assert.equal(r.counts.high, 0);
});

test('script-tag scope named in an error message is not a scope request; a scopes declaration is', () => {
  const prose = scan(repo({ 'tools/c.mjs': "throw new Error('the token may lack read_script_tags / write_script_tags');\n" }));
  assert.ok(!ids(prose).includes('SCRIPTTAG_SCOPE'));
  const decl = scan(repo({ 'config.js': 'export const config = {\n  scopes: "read_products,write_script_tags",\n};\n' }));
  assert.ok(ids(decl).includes('SCRIPTTAG_SCOPE'));
  const env = scan(repo({ '.env': 'SCOPES=read_products,write_script_tags\n' }));
  assert.ok(ids(env).includes('SCRIPTTAG_SCOPE'));
});

test('shared-host remediation is host-appropriate', () => {
  const msg = (v) => scan(repo({ 'shopify.app.toml': `[network_access]\nallowed_sources = ["${v}"]\n` })).findings.find((f) => f.id === 'NETWORK_ACCESS_ENTRY').message;
  assert.doesNotMatch(msg('https://*.herokuapp.com'), /bucket|s3/i);
  assert.match(msg('https://*.herokuapp.com'), /my-app\.herokuapp\.com/);
  assert.doesNotMatch(msg('https://*.cloudfront.net'), /bucket|s3\./i);
  assert.match(msg('https://s3.amazonaws.com'), /bucket/);
  assert.match(msg('https://*.storage.googleapis.com'), /bucket/);
});

test('finding codes are centralised constants and every emitted id is one of them', () => {
  assert.equal(ID.NETWORK_ACCESS_MISSING, 'NETWORK_ACCESS_MISSING');
  assert.ok(Object.isFrozen(ID));
  const known = new Set(Object.values(ID));
  const r = scan(repo({
    'shopify.app.toml': APP('\n[network_access]\nallowed_sources = ["http://a.example.com"]\n'), ...NA_THEME,
    'app/shopify.server.ts': REMIX_BASE.replace('%FLAG%', ''),
    'app/st.js': 'await admin.graphql(`mutation { scriptTagCreate(input: {}) { scriptTag { id } } }`);',
  }));
  assert.ok(r.findings.length >= 4);
  for (const f of r.findings) assert.ok(known.has(f.id), f.id);
});

test('CHANGELOG has a section for the current version', () => {
  const log = fs.readFileSync(path.join(SCANNER_DIR, 'CHANGELOG.md'), 'utf8');
  assert.ok(log.includes(`## ${VERSION}`));
  assert.equal(VERSION, '0.7.0');
});

// ------------------------------------------------------------ 0.4.0 regression-review fixes

const bigRepoScan = (files) => timed(() => scan(repo(files)));
const REMIX_PKG = '@shopify/shopify-app-remix';
const TEMPLATE_FILES = { 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '^6.0.0' } }), 'app/shopify.server.ts': RMX_OK };

test('perf: lockfiles, package.json ranges and config files with hostile whitespace scan in under a second each', () => {
  const MB = 1024 * 1024;
  const cases = {
    'yarn.lock key + blank lines': { ...TEMPLATE_FILES, 'yarn.lock': `"${REMIX_PKG}@^6.0.0":\n` + ' \n'.repeat(MB / 2) },
    'pnpm-lock.yaml key + blank lines': { ...TEMPLATE_FILES, 'pnpm-lock.yaml': `importers:\n  '${REMIX_PKG}':\n` + ' \n'.repeat(MB / 2) },
    'pnpm-lock.yaml repeated keys': { ...TEMPLATE_FILES, 'pnpm-lock.yaml': `'${REMIX_PKG}':\n  specifier: ^6.0.0\n`.repeat(MB / 40) },
    'yarn.lock repeated keys': { ...TEMPLATE_FILES, 'yarn.lock': `"${REMIX_PKG}@^6.0.0":\n \n`.repeat(MB / 40) },
    'package-lock.json spaces': { ...TEMPLATE_FILES, 'package-lock.json': '{' + ' '.repeat(MB) + '}' },
    'package.json range of spaces': { 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '1.0.0' + ' '.repeat(900_000) + 'x' } }), 'app/shopify.server.ts': RMX_OK },
    'package.json range of hyphens': { 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '1.0.0 ' + '- '.repeat(400_000) } }), 'app/shopify.server.ts': RMX_OK },
    'toml spaces after header': { 'shopify.app.toml': '[network_access]' + ' '.repeat(900_000) + '\n', ...NA_THEME },
    'toml many headers': { 'shopify.app.toml': '[network_access]\n'.repeat(50_000), ...NA_THEME },
    'toml long entry': { 'shopify.app.toml': '[network_access]\nallowed_sources = ["http://' + 'a:1'.repeat(300_000) + '"]\n' },
    'toml many entries': { 'shopify.app.toml': '[network_access]\nallowed_sources = [' + '"https://a.example.com",'.repeat(40_000) + ']\n' },
    'Gemfile.lock': { 'Gemfile.lock': '    shopify_api ('.repeat(60_000), 'config.rb': 'ShopifyAPI::Context.setup(api_key: "x")\n' },
  };
  for (const [name, files] of Object.entries(cases)) {
    const { ms } = bigRepoScan(files);
    assert.ok(ms < 1000, `${name} took ${ms} ms`);
  }
});

test('perf: more hostile single lines (rules that read call arguments and flags)', () => {
  const rep = (unit) => unit.repeat(Math.floor(900 * 1024 / unit.length));
  const units = ['script_tags.json(', '(script_tags/x', 'x = "script_tags.json', 'path: "script_tags', 'ScriptTag.', 'config.script_tags = [ ', 'expiring ', 'expiring= ',
    'expiringOfflineAccessTokens ', 'refresh_token ', 'display_scope ', 'scriptTags ( ', 'ShopifyAPI::Context.setup ', 'scopes = "', 'write_script_tags ', 'new  ', ' - '];
  for (const unit of units) {
    for (const name of ['a.js', 'a.rb', 'a.php']) {
      const { ms } = timed(() => scan(repo({ [name]: rep(unit) })));
      assert.ok(ms < 1000, `${JSON.stringify(unit)} in ${name} took ${ms} ms`);
    }
  }
});

test('lockfile line walk still finds the locked version in pnpm and yarn files', () => {
  const run = (name, lock) => ids(scan(repo({ ...TEMPLATE_FILES, [name]: lock })));
  const old = ['TOKEN_FLAG_OK', 'TOKEN_REMIX_LIB_OLD'];
  assert.deepEqual(run('pnpm-lock.yaml', `importers:\n  .:\n    dependencies:\n      '${REMIX_PKG}':\n        specifier: ^6.0.0\n        version: 6.0.4(@types/react@18.3.1)\n`), old);
  assert.deepEqual(run('pnpm-lock.yaml', `importers:\n  .:\n    dependencies:\n      '${REMIX_PKG}':\n        specifier: ^6.0.0\n        version: 6.0.5\n`), ['TOKEN_FLAG_OK']);
  assert.deepEqual(run('yarn.lock', `"${REMIX_PKG}@^6.0.0":\n  version "6.0.4"\n`), old);
  assert.deepEqual(run('yarn.lock', `"${REMIX_PKG}@^6.0.0":\r\n  version "6.0.4"\r\n`), old);
  assert.deepEqual(run('yarn.lock', `"${REMIX_PKG}@npm:^6.0.0":\n  version: 6.0.4\n`), old);
  assert.deepEqual(run('yarn.lock', `"${REMIX_PKG}@^6.0.0":\n  version "6.0.9"\n`), ['TOKEN_FLAG_OK']);
});

const CLEANUP = (extra) => `import { shopify } from './shopify.server';
export async function cleanup(session) {
  const tags = await shopify.rest.ScriptTag.all({ session });
  for (const t of tags.data) {
    await shopify.rest.ScriptTag.delete({ session, id: t.id });
  }
  ${extra}
}
`;

test('cleanup files with look-alike write words next to ScriptTag.all/delete stay LOW (no HIGH, no network trigger)', () => {
  const extras = {
    c1: "await db.auditLog.create({ data: { action: 'cleanup' } });",
    c2: "await db.auditLog.create({ data: { action: 'script_tag_cleanup' } });",
    c3: "console.log('post-cleanup: done');",
    c4: "return json({ body: 'removed' });",
    c5: "await fetch('https://hooks.example.com/notify', { method: 'POST', body: 'done' });",
    c6: "await db.session.save(session); await logger.put('x');",
  };
  for (const [name, extra] of Object.entries(extras)) {
    const r = scan(repo({ 'shopify.app.toml': APP(), 'app/cleanup.js': CLEANUP(extra) }));
    assert.deepEqual(ids(r).filter((i) => i.startsWith('SCRIPTTAG')), ['SCRIPTTAG_REST_READ'], name);
    assert.equal(r.findings.find((f) => f.id === 'SCRIPTTAG_REST_READ').severity, 'low', name);
    assert.deepEqual(net(r), [], name);
    assert.equal(r.counts.high, 0, name);
  }
});

test('genuine ScriptTag writes are still HIGH', () => {
  const writes = {
    'fetch POST': 'await fetch(`https://${shop}/admin/api/2025-10/script_tags.json`, { method: "POST", headers, body: JSON.stringify({ script_tag: { event: "onload", src } }) });',
    'fetch method post lower': "await fetch('/admin/api/2025-10/script_tags.json', { method: 'post' });",
    'rest client post': "await client.post({ path: 'script_tags', data: { script_tag: { src } } });",
    'python requests.post': 'requests.post(shop + "/admin/api/2025-10/script_tags.json", json=payload)',
    'php client post': "$client->post('script_tags.json', $body);",
    'ScriptTag.create': 'await shopify.rest.ScriptTag.create({ session, src });',
    'ruby ScriptTag.create': 'ShopifyAPI::ScriptTag.create(event: "onload", src: src)',
    'new ScriptTag + save': 'const t = new admin.rest.resources.ScriptTag({ session }); t.src = src; await t.save();',
    'url variable then fetch': 'const url = "/admin/api/2025-10/script_tags.json";\nconst res = await fetch(url, { method: "POST", body });',
    'request object with method': "const req = { path: 'script_tags', method: 'post', data };\nawait client.request(req);",
    'graphql scriptTagCreate': 'await admin.graphql(`mutation { scriptTagCreate(input: { src: "https://x" }) { scriptTag { id } } }`);',
  };
  for (const [name, src] of Object.entries(writes)) {
    const r = scan(repo({ 'shopify.app.toml': APP(), 'app/st.js': src }));
    const hit = ids(r).filter((i) => i === 'SCRIPTTAG_REST' || i === 'SCRIPTTAG_GQL_WRITE');
    assert.equal(hit.length, 1, `${name}: ${ids(r)}`);
    assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING'], name);
  }
  // reads through the same shapes are not writes
  const reads = {
    'fetch GET': "await fetch('/admin/api/2025-10/script_tags.json');",
    'rest get': "await client.get({ path: 'script_tags' });",
    'rest delete': "await client.delete({ path: 'script_tags/123' });",
    'fetch DELETE': "await fetch('/admin/api/2025-10/script_tags/1.json', { method: 'DELETE' });",
    'url variable then GET': 'const url = "/admin/api/2025-10/script_tags.json";\nconst res = await fetch(url);',
  };
  for (const [name, src] of Object.entries(reads)) {
    const r = scan(repo({ 'app/st.js': src }));
    assert.deepEqual(ids(r), ['SCRIPTTAG_REST_READ'], name);
  }
});

test('--json escapes bidi, C1 and zero-width characters that JSON.stringify leaves raw', () => {
  const RLO = String.fromCharCode(0x202e), NEL = String.fromCharCode(0x85), ZWSP = String.fromCharCode(0x200b), LS = String.fromCharCode(0x2028), DEL = String.fromCharCode(0x7f);
  const dir = repo({
    'shopify.app.toml': `[network_access]\nallowed_sources = ["http://x${RLO}${NEL}${ZWSP}${LS}${DEL}.example.com"]\n`,
  });
  const out = spawnSync(process.execPath, [CLI, dir, '--json'], { encoding: 'utf8' }).stdout;
  for (const ch of [RLO, NEL, ZWSP, LS, DEL]) assert.ok(!out.includes(ch), `raw U+${ch.charCodeAt(0).toString(16)} in JSON output`);
  for (const esc of ['\\u202e', '\\u0085', '\\u200b', '\\u2028', '\\u007f']) assert.ok(out.includes(esc), esc);
  const parsed = JSON.parse(out);
  assert.ok(parsed.findings[0].message.includes(RLO), 'escaping must round-trip through JSON.parse');
  assert.equal(out.split('\n').length > 5, true, 'pretty-printing newlines are kept');
});

// ---------------------------------------------------------------- 0.5.0 regression tests (one group per reviewed item)

const find = (r, id) => r.findings.filter((f) => f.id === id);
const sev = (r, id) => find(r, id).map((f) => f.severity);
const PJ_API = '{"name":"x","dependencies":{"@shopify/shopify-api":"^12.0.0"}}';

test('0.5 #1 library tokenExchange for an offline token without expiring: true -> HIGH; with it -> INFO OK', () => {
  const bad = scan(repo({ 'package.json': PJ_API, 'lib/verify.ts': `export async function g(shop, sessionToken) {
  const { session } = await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken });
  return session;
}` }));
  assert.deepEqual(ids(bad), ['TOKEN_LIB_CALL']);
  assert.deepEqual(sev(bad, 'TOKEN_LIB_CALL'), ['high']);
  const good = scan(repo({ 'package.json': PJ_API, 'lib/verify.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });\nawait shopify.auth.refreshToken({ shop, refreshToken });` }));
  assert.deepEqual(ids(good), ['TOKEN_EXPIRING_OK']);
  assert.equal(good.counts.high + good.counts.medium, 0);
  const off = scan(repo({ 'lib/verify.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: false });` }));
  assert.deepEqual(ids(off), ['TOKEN_EXPIRING_ZERO']);
});

test('0.5 #1 library tokenExchange: online only -> no finding; token type from a variable -> MEDIUM; ternary online/offline -> HIGH', () => {
  assert.deepEqual(ids(scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OnlineAccessToken });` }))), []);
  assert.deepEqual(sev(scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType });` })), 'TOKEN_LIB_CALL'), ['medium']);
  const t = scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: online ? RequestedTokenType.OnlineAccessToken : RequestedTokenType.OfflineAccessToken });` }));
  assert.deepEqual(sev(t, 'TOKEN_LIB_CALL'), ['high']);
});

test('0.5 #1 library auth.callback without expiring: true -> HIGH; with it -> OK', () => {
  const bad = scan(repo({ 'pages/api/auth/callback.ts': `export default async function h(req, res) {\n  const { session } = await shopify.auth.callback({ rawRequest: req, rawResponse: res });\n}` }));
  assert.deepEqual(sev(bad, 'TOKEN_LIB_CALL'), ['high']);
  const good = scan(repo({ 'pages/api/auth/callback.ts': `export default async function h(req, res) {\n  const { session } = await shopify.auth.callback({ rawRequest: req, rawResponse: res, expiring: true });\n  await shopify.config.sessionStorage.storeSession(session);\n}`, 'jobs/refresh.ts': 'await shopify.auth.refreshToken({ shop, refreshToken });' }));
  assert.deepEqual(ids(good), ['TOKEN_EXPIRING_OK']);
});

const TWO_REQUESTS = `export async function install(shop, code) {
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body: JSON.stringify({ client_id, client_secret, code }) });
  return r.json();
}
export async function migrate(shop, token) {
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body: JSON.stringify({ client_id, client_secret, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, expiring: 1 }) });
  const j = await r.json(); return { access: j.access_token, refresh: j.refresh_token };
}`;

test('0.5 #2 one expiring=1 does not approve the other token request in the same file', () => {
  const r = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'src/oauth.js': TWO_REQUESTS }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK', 'TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM')[0].line, 2);
  assert.equal(r.counts.high, 1);
  // reversed order: the covered request comes first
  const rev = TWO_REQUESTS.split('export async function').filter(Boolean).reverse().map((x) => 'export async function' + x).join('\n');
  const r2 = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'src/oauth.js': rev }));
  assert.deepEqual(ids(r2), ['TOKEN_EXPIRING_OK', 'TOKEN_NO_EXPIRING_PARAM']);
});

test('0.5 #2 PHP array body: expiring in the array covers that request', () => {
  const r = scan(repo({ 'a.php': `<?php\n$x = $client->post('/admin/oauth/access_token', ['client_id' => $id, 'client_secret' => $s, 'code' => $c, 'expiring' => 1]);\n$y = $client->post('/admin/oauth/access_token', ['client_id' => $id, 'client_secret' => $s, 'code' => $c]);\n` }));
  assert.ok(find(r, 'TOKEN_NO_EXPIRING_PARAM').length === 1 && find(r, 'TOKEN_EXPIRING_OK').length === 1);
});

test('0.5 #3 client_credentials grant is not an offline-token request', () => {
  const r = scan(repo({ 'src/appOnlyToken.ts': `export async function t(shop: string, assertion: string) {
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_assertion: assertion }) });
  return r.json();
}` }));
  assert.equal(r.counts.high, 0);
  assert.deepEqual(ids(r), []);
});

test('0.5 #3 non-Shopify RFC 8693 token exchange is ignored; the same URN with Shopify token types is still judged', () => {
  const okta = scan(repo({ 'src/okta.ts': `fetch('https://example.okta.com/oauth2/default/v1/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: t, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: 'api://x' }) });` }));
  assert.deepEqual(ids(okta), []);
  const shopify = scan(repo({ 'src/x.ts': `fetch(u, { method: 'POST', body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: t, requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token' }) });` }));
  assert.deepEqual(ids(shopify), ['TOKEN_NO_EXPIRING_PARAM']);
});

const NET_APP = (entries) => ({
  'shopify.app.toml': `client_id = "x"\n[network_access]\nallowed_sources = [${entries.map((e) => JSON.stringify(e)).join(', ')}]\n`,
  'extensions/w/shopify.extension.toml': 'name = "w"\ntype = "theme"\n',
  'package.json': '{"name":"x"}',
});
const entryProblems = (e) => scan(repo(NET_APP([e]))).findings.filter((f) => f.id === 'NETWORK_ACCESS_ENTRY');

test('0.5 #4 allowed_sources: positive grammar rejects malformed entries', () => {
  const bad = ['https://api.example.com?x=1', 'https://user@api.example.com', 'https://*.com', 'https://intranet', 'https://api.example.com.',
    'https://api_x.example.com', 'https://api.example.com#f', 'https://ex ample.com', '', 'https://', 'https://.example.com',
    'https://api.example.com:99999', 'https://api.example.com:0', 'https://api.example.com:abc', 'https://*.s3.amazonaws.com', 'https://cdn.shopify.com',
    'https://api..example.com', 'https://-a.example.com', 'http://api.example.com', 'api.example.com', 'https://a.*.example.com', 'https://*.'];
  for (const e of bad) {
    const f = entryProblems(e);
    assert.ok(f.some((x) => x.severity === 'high'), `expected HIGH for ${JSON.stringify(e)}`);
  }
});

test('0.5 #4 allowed_sources: valid entries (port, wss, wildcard, bucket path) are accepted', () => {
  for (const e of ['https://api.example.com', 'https://api.example.com:8443', 'wss://ws.example.com', 'https://*.example.com', 'https://a-b.example.co.uk',
    'https://s3.amazonaws.com/my-bucket/', 'https://my-bucket.s3.amazonaws.com', 'https://fonts.googleapis.com', 'https://x1.example.com:65535']) {
    assert.deepEqual(entryProblems(e), [], e);
  }
});

test('0.5 #4 allowed_sources: *.co.uk style wildcard on a public-suffix-like host is MEDIUM "too broad"', () => {
  const f = entryProblems('https://*.co.uk');
  assert.deepEqual(f.map((x) => x.severity), ['medium']);
  assert.match(f[0].message, /too broad/);
  assert.deepEqual(entryProblems('https://*.example.co.uk'), []);
});

test('0.5 #5 express: below 8.0.0 -> HIGH upgrade; >= 8 judged by the flag like Remix', () => {
  const pj = (v) => `{"name":"x","dependencies":{"@shopify/shopify-app-express":"${v}"}}`;
  const src = (flag) => `import { shopifyApp } from "@shopify/shopify-app-express";\nconst shopify = shopifyApp({ ${flag}api: { apiVersion: "2026-10" } });`;
  const old = scan(repo({ 'package.json': pj('^7.0.0'), 'web/shopify.js': src('') }));
  assert.deepEqual(ids(old), ['TOKEN_EXPRESS_LIB_OLD']);
  assert.deepEqual(sev(old, 'TOKEN_EXPRESS_LIB_OLD'), ['high']);
  assert.match(old.findings[0].fix, /8\.0\.0/);
  assert.deepEqual(ids(scan(repo({ 'package.json': pj('^8.0.0'), 'web/shopify.js': src('') }))), ['TOKEN_FLAG_MISSING']);
  assert.deepEqual(ids(scan(repo({ 'package.json': pj('^8.0.0'), 'web/shopify.js': src('future: { expiringOfflineAccessTokens: true }, ') }))), ['TOKEN_FLAG_OK']);
  assert.deepEqual(ids(scan(repo({ 'package.json': pj('^8.0.0'), 'web/shopify.js': src('future: { expiringOfflineAccessTokens: false }, ') }))), ['TOKEN_FLAG_FALSE']);
});

const REMIX_SRV = `import { shopifyApp } from "@shopify/shopify-app-remix/server";\nconst s = shopifyApp({ future: { expiringOfflineAccessTokens: true } });`;
const PRISMA_OK = 'model Session {\n id String @id\n refreshToken String?\n refreshTokenExpires DateTime?\n}\n';
const remixPj = (range) => `{"name":"a","dependencies":{"@shopify/shopify-app-remix":"${range}"}}`;
const oldIds = (r) => r.findings.filter((f) => f.id === 'TOKEN_REMIX_LIB_OLD');

test('0.5 #6 lockfile: npm workspace root lockfile is found from the app folder', () => {
  const r = scan(repo({
    'package.json': '{"name":"root","private":true,"workspaces":["apps/*"]}',
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@shopify/shopify-app-remix': { version: '6.0.4' } } }),
    'apps/a/package.json': remixPj('^6.0.0'), 'apps/a/app/shopify.server.ts': REMIX_SRV, 'apps/a/prisma/schema.prisma': PRISMA_OK,
  }));
  assert.equal(oldIds(r).length, 1);
  assert.match(oldIds(r)[0].message, /locked at 6\.0\.4 in package-lock\.json/);
});

test('0.5 #6 lockfile: pnpm importer is matched by the app path, not the first importer', () => {
  const lock = (a, b) => `lockfileVersion: '9.0'\n\nimporters:\n\n  apps/a:\n    dependencies:\n      '@shopify/shopify-app-remix':\n        specifier: ^6.0.0\n        version: ${a}(react@18)\n\n  apps/b:\n    dependencies:\n      '@shopify/shopify-app-remix':\n        specifier: ^6.0.0\n        version: ${b}\n\npackages:\n\n  '@shopify/shopify-app-remix@6.0.8':\n    resolution: {integrity: sha512-x}\n`;
  const files = (a, b) => ({
    'package.json': '{"name":"root","private":true}', 'pnpm-workspace.yaml': 'packages:\n  - apps/*\n', 'pnpm-lock.yaml': lock(a, b),
    'apps/a/package.json': remixPj('^6.0.0'), 'apps/a/app/shopify.server.ts': REMIX_SRV, 'apps/a/prisma/schema.prisma': PRISMA_OK,
    'apps/b/package.json': remixPj('^6.0.0'), 'apps/b/app/shopify.server.ts': REMIX_SRV, 'apps/b/prisma/schema.prisma': PRISMA_OK,
  });
  const r = scan(repo(files('6.0.4', '6.0.8')));
  assert.deepEqual(oldIds(r).map((f) => f.file), ['apps/a/package.json']);
  const r2 = scan(repo(files('6.0.8', '6.0.4')));
  assert.deepEqual(oldIds(r2).map((f) => f.file), ['apps/b/package.json']);
});

test('0.5 #6 lockfile: bun.lock (JSONC text) is parsed', () => {
  const lock = '{\n  // bun text lockfile\n  "lockfileVersion": 1,\n  "packages": {\n    "@shopify/shopify-app-remix": ["@shopify/shopify-app-remix@6.0.4", "", {}, "sha512-x"],\n  },\n}\n';
  const r = scan(repo({ 'package.json': remixPj('^6.0.0'), 'bun.lock': lock, 'app/shopify.server.ts': REMIX_SRV, 'prisma/schema.prisma': PRISMA_OK }));
  assert.equal(oldIds(r).length, 1);
  assert.match(oldIds(r)[0].message, /bun\.lock/);
  const fine = scan(repo({ 'package.json': remixPj('^6.0.0'), 'bun.lock': lock.replace(/6\.0\.4/, '6.0.8'), 'app/shopify.server.ts': REMIX_SRV, 'prisma/schema.prisma': PRISMA_OK }));
  assert.equal(oldIds(fine).length, 0);
});

test('0.5 #6 lockfile: a lockfile above the scan root is never read', () => {
  const outer = repo({
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@shopify/shopify-app-remix': { version: '6.0.4' } } }),
    'apps/a/package.json': remixPj('^6.0.0'), 'apps/a/app/shopify.server.ts': REMIX_SRV, 'apps/a/prisma/schema.prisma': PRISMA_OK,
  });
  assert.equal(oldIds(scan(outer)).length, 1);
  assert.equal(oldIds(scan(path.join(outer, 'apps', 'a'))).length, 0);
});

test('0.5 #7 ScriptTag writes: go-shopify, shopify-api-php REST post, laravel-shopify config -> HIGH and network triggers', () => {
  const go = scan(repo({ 'main.go': `package main\nfunc install(c *goshopify.Client) {\n  c.ScriptTag.Create(ctx, goshopify.ScriptTag{Src: "https://x.example.com/w.js", Event: "onload"})\n}` }));
  assert.deepEqual(sev(go, 'SCRIPTTAG_REST'), ['high']);
  const php = scan(repo({ 'app/Install.php': `<?php\n$client = new Rest($shop, $token);\n$client->post('script_tags', ['script_tag' => ['event' => 'onload', 'src' => $src]]);\n` }));
  assert.deepEqual(sev(php, 'SCRIPTTAG_REST'), ['high']);
  const cfg = `<?php\nreturn [\n  'scripttags' => [\n    [ 'src' => env('X', 'https://some-app.com/some-script.js'), 'event' => 'onload' ],\n  ],\n];\n`;
  const lar = scan(repo({ 'config/shopify-app.php': cfg }));
  assert.deepEqual(sev(lar, 'SCRIPTTAG_RUBY_CONFIG'), ['high']);
  assert.deepEqual(ids(scan(repo({ 'config/shopify-app.php': `<?php\nreturn [\n  'scripttags' => [\n    // none\n  ],\n  'job_queues' => ['scripttags' => env('Q', null)],\n];\n` }))), []);
  // read: the PHP client listing script tags is still a read
  assert.deepEqual(sev(scan(repo({ 'a.php': `<?php\n$client->get('script_tags');\n` })), 'SCRIPTTAG_REST_READ'), ['low']);
  // and they trigger the network_access requirement
  const net = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'package.json': '{"name":"x"}', 'config/shopify-app.php': cfg }));
  assert.deepEqual(ids(net).filter((i) => i.startsWith('NETWORK')), ['NETWORK_ACCESS_MISSING']);
  const net2 = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'package.json': '{"name":"x"}', 'main.go': go ? `package main\nfunc f(c *goshopify.Client) { c.ScriptTag.Create(ctx, s) }` : '' }));
  assert.deepEqual(ids(net2).filter((i) => i.startsWith('NETWORK')), ['NETWORK_ACCESS_MISSING']);
});

const remixWith = (body) => ({ 'package.json': remixPj('6.0.6'), 'app/shopify.server.ts': `import { shopifyApp } from "@shopify/shopify-app-remix/server";\n${body}` });

test('0.5 #8 flag: a later false wins over an earlier true (spread inside future)', () => {
  const r = scan(repo(remixWith(`const base = { expiringOfflineAccessTokens: true };\nconst s = shopifyApp({ apiKey: "x", future: { ...base, expiringOfflineAccessTokens: false } });`)));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_FALSE']);
  const two = scan(repo(remixWith(`const a = shopifyApp({ future: { expiringOfflineAccessTokens: true } });\nconst b = shopifyApp({ future: { expiringOfflineAccessTokens: false } });`)));
  assert.deepEqual(ids(two), ['TOKEN_FLAG_FALSE']);
});

test('0.5 #8 flag: a match outside a future object does not count', () => {
  const r = scan(repo(remixWith(`const s = shopifyApp({ apiKey: "x" });\nexport const featureMatrix = { expiringOfflineAccessTokens: true };`)));
  assert.deepEqual(ids(r), ['TOKEN_FLAG_MISSING']);
  // a `future` object kept in a variable still counts
  const viaVar = scan(repo(remixWith(`export const future = { expiringOfflineAccessTokens: true };\nconst s = shopifyApp({ apiKey: "x", future });`)));
  assert.deepEqual(ids(viaVar), ['TOKEN_FLAG_OK']);
});

const APP_TOML_THEME = (toml) => ({ 'shopify.app.toml': toml, 'extensions/w/shopify.extension.toml': 'name = "w"\ntype = "theme"\n', 'package.json': '{"name":"x"}' });

test('0.5 #9 TOML: [ network_access ], ["network_access"] and [network_access] # comment headers', () => {
  for (const hdr of ['[ network_access ]', '["network_access"]', "['network_access']", '[network_access] # storefront origins']) {
    const r = scan(repo(APP_TOML_THEME(`client_id = "x"\n${hdr}\nallowed_sources = ["https://api.example.com"]\n`)));
    assert.deepEqual(ids(r), ['NETWORK_ACCESS_OK'], hdr);
  }
});

test('0.5 #9 TOML: multiline basic and literal strings in allowed_sources', () => {
  const r = scan(repo(APP_TOML_THEME(`client_id = "x"\n[network_access]\nallowed_sources = ["""https://api.example.com""", '''https://cdn.example.com''']\n`)));
  assert.deepEqual(ids(r), ['NETWORK_ACCESS_OK']);
  assert.match(r.findings[0].message, /2 entries/);
  const bad = scan(repo(APP_TOML_THEME(`client_id = "x"\n[network_access]\nallowed_sources = ["""http://api.example.com"""]\n`)));
  assert.ok(bad.findings.some((f) => f.id === 'NETWORK_ACCESS_ENTRY'));
});

test('0.5 #12 memory: no per-match list of expiring hits is kept; cross-file facts still work', () => {
  const src = fs.readFileSync(CLI, 'utf8');
  assert.ok(!src.includes('repoExpiring'));
  const files = { ...FRESH, 'package.json': '{"name":"x"}', 'a.ts': 'fetch(shop + "/admin/oauth/access_token", { body })' };
  for (let i = 0; i < 40; i++) files[`p${i}.ts`] = `export const extra${i} = { client_secret: SECRET, expiring: 1 };\nexport const save${i} = (j) => db.put(j.refresh_token);`;
  const r = scan(repo(files));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_ELSEWHERE']);
  assert.match(r.findings[0].message, /p0\.ts:1/);
});

test('0.5 #13 test-helper folders are skipped; a path string for shopify-app.php is not a laravel-shopify hit', () => {
  const t = scan(repo({
    'packages/a/__e2etests__/x.ts': `fetch(u + "/admin/oauth/access_token", { body })`,
    'packages/a/__test-helpers__/y.ts': `fetch(u + "/admin/oauth/access_token", { body })`,
    'packages/a/__test-helpers/z.ts': `fetch(u + "/admin/oauth/access_token", { body })`,
  }));
  assert.deepEqual(ids(t), []);
  const inc = scan(repo({ 'packages/a/__e2etests__/x.ts': `fetch(u + "/admin/oauth/access_token", { body })` }), { includeTests: true });
  assert.deepEqual(ids(inc), ['TOKEN_NO_EXPIRING_PARAM']);
  const fixer = scan(repo({ '.php-cs-fixer.dist.php': `<?php\n$finder = Finder::create()->in(__DIR__)->notPath([\n  'src/resources/config/shopify-app.php',\n]);\n` }));
  assert.deepEqual(ids(fixer), []);
  const real = scan(repo({ 'a.php': `<?php\n$cfg = require 'shopify-app.php';\n` }));
  assert.deepEqual(ids(real), ['TOKEN_AUTH_LIB']);
});

test('0.5 #14 extension-level network_access: MEDIUM, not HIGH MISSING; entries are validated', () => {
  const files = (entry) => ({
    'shopify.app.toml': 'client_id = "x"\n',
    'extensions/w/shopify.extension.toml': `name = "w"\ntype = "theme"\n[extensions.capabilities.network_access]\nallowed_sources = ["${entry}"]\n`,
    'package.json': '{"name":"x"}',
  });
  const r = scan(repo(files('https://api.example.com')));
  assert.deepEqual(ids(r), ['NETWORK_ACCESS_EXTENSION_ONLY']);
  assert.deepEqual(sev(r, 'NETWORK_ACCESS_EXTENSION_ONLY'), ['medium']);
  assert.equal(r.counts.high, 0);
  assert.match(r.findings[0].message, /shopify\.app\.toml/);
  const bad = scan(repo(files('https://intranet')));
  assert.deepEqual(ids(bad).sort(), ['NETWORK_ACCESS_ENTRY', 'NETWORK_ACCESS_EXTENSION_ONLY']);
  assert.equal(find(bad, 'NETWORK_ACCESS_ENTRY')[0].file, 'extensions/w/shopify.extension.toml');
  // app-level declaration still wins
  const both = scan(repo({ ...files('https://api.example.com'), 'shopify.app.toml': 'client_id = "x"\n[network_access]\nallowed_sources = []\n' }));
  assert.deepEqual(ids(both), ['NETWORK_ACCESS_OK']);
});

test('0.5 #15 empty path argument exits 64 (does not scan the current folder)', () => {
  const res = spawnSync(process.execPath, [CLI, ''], { encoding: 'utf8', cwd: repo({ 'package.json': '{}' }) });
  assert.equal(res.status, 64);
  assert.match(res.stderr, /Empty path/);
  assert.equal(res.stdout, '');
});

test('0.5 #16 raw stored token used in a background job -> MEDIUM TOKEN_RAW_SESSION_USE', () => {
  const job = `import { sessionStorage } from "../shopify.server";
export async function nightlySync(shop) {
  const session = await sessionStorage.loadSession(\`offline_\${shop}\`);
  const res = await fetch(\`https://\${shop}/admin/api/2025-10/graphql.json\`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": session.accessToken, "Content-Type": "application/json" },
    body: JSON.stringify({ query: "{ shop { name } }" }),
  });
  return res.json();
}`;
  const r = scan(repo({ 'app/jobs/sync.server.ts': job }));
  assert.deepEqual(ids(r), ['TOKEN_RAW_SESSION_USE']);
  assert.deepEqual(sev(r, 'TOKEN_RAW_SESSION_USE'), ['medium']);
  assert.match(r.findings[0].fix, /unauthenticated\.admin/);
  // findSessionsByShop + .accessToken without the header is also reported
  assert.deepEqual(ids(scan(repo({ 'a.ts': `const [s] = await storage.findSessionsByShop(shop);\nuse(s.accessToken);` }))), ['TOKEN_RAW_SESSION_USE']);
  // the supported path is not flagged
  assert.deepEqual(ids(scan(repo({ 'a.ts': `const { admin } = await unauthenticated.admin(shop);\nawait admin.graphql(q);` }))), []);
  assert.deepEqual(ids(scan(repo({ 'a.ts': `const s = await storage.loadSession(id);\nconst { admin } = await unauthenticated.admin(s.shop);\nconsole.log(s.accessToken ? 'has token' : 'none');` }))), []);
  // config / docs files are not app code
  assert.deepEqual(ids(scan(repo({ 'notes.json': '{"h":"X-Shopify-Access-Token"}' }))), []);
});

test('0.5 #17 a copy of the Kinetiq Cutover Kit inside the app is skipped, with an INFO note', () => {
  const files = {
    'shopify.app.toml': 'client_id = "x"\n[network_access]\nallowed_sources = []\n',
    'package.json': '{"name":"x"}',
    'kit/LICENSE.md': '# Kinetiq Cutover Kit: License\n\nterms\n',
    'kit/README.md': '# Kinetiq Cutover Kit 1.1.0\n',
    'kit/scripttags/theme-app-extension/shopify.extension.toml': 'name = "w"\ntype = "theme"\n',
    'kit/scripttags/tools/cleanup.mjs': `await fetch(url, { method: 'POST', body: JSON.stringify({ script_tag: {} }) }); // /admin/script_tags.json`,
    'extensions/mine/shopify.extension.toml': 'name = "m"\ntype = "web_pixel_extension"\n',
  };
  const r = scan(repo(files));
  assert.deepEqual(r.skippedKit, ['kit']);
  assert.equal(r.counts.high, 0);
  assert.ok(!r.findings.some((f) => f.file.startsWith('kit/')));
  assert.match(formatText(r), /INFO: 1 folder\(s\) holding a copy of the Kinetiq Cutover Kit were skipped/);
  // recognised by README alone as well, under another folder name
  const r2 = scan(repo({ 'vendor-kit/README.md': '# Kinetiq Cutover Kit 2.0\n', 'vendor-kit/x.ts': `fetch(u + "/admin/oauth/access_token", { body })`, 'package.json': '{}' }));
  assert.deepEqual(r2.skippedKit, ['vendor-kit']);
  assert.deepEqual(ids(r2), []);
  // an unrelated README does not hide a folder
  const r3 = scan(repo({ 'lib/README.md': '# My lib\n', 'lib/x.ts': `fetch(u + "/admin/oauth/access_token", { body })` }));
  assert.deepEqual(r3.skippedKit, []);
  assert.deepEqual(ids(r3), ['TOKEN_NO_EXPIRING_PARAM']);
  // scanning the kit folder itself still scans it
  const kitRoot = repo({ 'README.md': '# Kinetiq Cutover Kit 1.1.0\n', 'x.ts': `fetch(u + "/admin/oauth/access_token", { body })` });
  assert.deepEqual(scan(kitRoot).skippedKit, []);
});

test('0.5 #18 README documents a test command that works on Node 22+, and only *.test.mjs files are tests', () => {
  const readme = fs.readFileSync(path.join(SCANNER_DIR, 'README.md'), 'utf8');
  assert.ok(readme.includes('node --test "test/**/*.test.mjs"'));
  assert.ok(!/node --test test\/\s*$/m.test(readme));
  const files = fs.readdirSync(path.join(SCANNER_DIR, 'test'), { recursive: true }).map(String).filter((f) => /\.(m?js)$/.test(f));
  for (const f of files) assert.ok(/\.test\.mjs$/.test(f), `${f} would be picked up as a test by the glob but is not named *.test.mjs, or a helper lives next to the tests`);
});

test('0.5 #2b URN in a constant declaration is not a request site; generic post(shop, params) helper is judged with its callers', () => {
  const client = `const GRANT_URN = 'urn:ietf:params:oauth:grant-type:token-exchange';
const OFFLINE_URN = 'urn:shopify:params:oauth:token-type:offline-access-token';

export function makeTokenApi(id, secret, send) {
  const callShopify = async (host, extra) => {
    const response = await send(\`https://\${host}/admin/oauth/access_token\`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: id, client_secret: secret, ...extra }).toString(),
    });
    return response.json();
  };
  return {
    upgrade: (host, token) => callShopify(host, { grant_type: GRANT_URN, subject_token: token, subject_token_type: OFFLINE_URN, expiring: '1' }),
    renew: (host, rt) => callShopify(host, { grant_type: 'refresh_token', refresh_token: rt }),
  };
}`;
  const r = scan(repo({ 'package.json': '{"name":"x"}', 'src/oauth-client.mjs': client }));
  assert.equal(r.counts.high, 0);
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK']);
  // without expiring in the body the generic helper is still reported
  const bad = scan(repo({ 'package.json': '{"name":"x"}', 'src/oauth-client.mjs': client.replace(", expiring: '1'", '') }));
  assert.ok(bad.findings.some((f) => f.id === 'TOKEN_NO_EXPIRING_PARAM'));
});

// ---------------------------------------------------------------- 0.6.0 regression tests (one block per review item)

const REMIX_PJSON = '{"name":"a","dependencies":{"@shopify/shopify-app-remix":"^6.0.5"}}';
const MUT = 'admin.graphql(`mutation { scriptTagCreate(input: {src: "https://x"}) { scriptTag { id } } }`)';

test('0.6 #1 words inside strings, docstrings, heredocs and markdown are not code (no false HIGH)', () => {
  const r = scan(repo({
    'package.json': '{"name":"x"}',
    'app/errors.js': 'export const MESSAGES = { legacy: "This app no longer calls scriptTagCreate; script tags were removed in v3.", doc: `Call scriptTagUpdate(input) to ...` };',
    'app/cleanup.js': 'logger.info("Removed legacy tags; they were created with scriptTagCreate");',
    'app/auth.py': 'def finish(shop, params):\n    """Finish OAuth: Shopify\'s /admin/oauth/access_token is called by the client with expiring=1."""\n    return client.exchange(shop, params)\n',
    'lib/x.rb': 'module X\n  HELP = <<~TXT\n    Tokens come from POST /admin/oauth/access_token (see scriptTagCreate docs).\n  TXT\nend\n',
    'src/embedded.ts': 'export const text = `\n## Tokens\nExchange the code at `/admin/oauth/access_token` and never call scriptTagCreate.\n`;\n',
  }));
  assert.deepEqual(ids(r), []);
  assert.equal(r.counts.high, 0);
});

test('0.6 #1 Admin schema files (SDL, introspection JSON, codegen types) are not app code', () => {
  const r = scan(repo({
    'package.json': '{"name":"x"}',
    'app/graphql/schema.graphql': 'type Mutation {\n  """Creates a new script tag."""\n  scriptTagCreate(input: ScriptTagInput!): ScriptTagCreatePayload\n  scriptTagDelete(id: ID!): ScriptTagDeletePayload\n}\ntype QueryRoot {\n  scriptTags(first: Int, after: String, src: URL): ScriptTagConnection!\n}\n',
    'schema.json': JSON.stringify({ data: { __schema: { types: [{ name: 'Mutation', fields: [{ name: 'scriptTagCreate' }] }] } } }, null, 2),
    'app/types/admin.types.ts': 'export type Mutation = {\n  scriptTagCreate?: Maybe<ScriptTagCreatePayload>;\n  scriptTagUpdate?: Maybe<ScriptTagUpdatePayload>;\n};\n',
    'app/types/generated.ts': 'export type M = {\n  scriptTagCreate?: Maybe<Foo>;\n};\n',
  }));
  assert.deepEqual(ids(r), []);
});

test('0.6 #1 real GraphQL operations and URL request targets are still found', () => {
  const w = scan(repo({ 'a.js': MUT, 'b.graphql': 'mutation Add($input: ScriptTagInput!) {\n  scriptTagCreate(input: $input) { scriptTag { id } }\n}\n', 'c.js': 'const q = gql`mutation scriptTagCreate($i: ScriptTagInput!) { scriptTagCreate(input: $i) { scriptTag { id } } }`;' }));
  assert.deepEqual(w.findings.filter((f) => f.id === 'SCRIPTTAG_GQL_WRITE').map((f) => f.file).sort(), ['a.js', 'b.graphql', 'c.js']);
  const q = scan(repo({ 'a.js': 'await admin.graphql(`{ scriptTags(first: 5) { edges { node { id } } } }`);', 'b.js': 'await admin.graphql(`query Tags { scriptTags(first: 5) { edges { node { id } } } }`);' }));
  assert.deepEqual(ids(q), ['SCRIPTTAG_GQL_QUERY', 'SCRIPTTAG_GQL_QUERY']);
  const t = scan(repo({ 'package.json': '{"name":"x"}', 'a.js': 'await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ client_id, client_secret, code }) });' }));
  assert.deepEqual(ids(t), ['TOKEN_NO_EXPIRING_PARAM']);
});

test('0.6 #2a libraries whose current source never sends expiring are HIGH, with the dated wording', () => {
  for (const [file, src] of [
    ['x.js', "import createShopifyAuth from '@shopify/koa-shopify-auth'; app.use(createShopifyAuth({ accessMode: 'offline' }));"],
    ['x.php', '<?php $session = Shopify\\Auth\\OAuth::callback($cookies, $query);'],
    ['x.py', 'import shopify\ntoken = shopify.Session(shop, ver).request_token(params)\n'],
    ['x.go', 'package x\nimport goshopify "github.com/bold-commerce/go-shopify/v5"\nfunc f() { token, err := goshopify.NewClient(app, shop, "").App.GetAccessToken(ctx, shop, code) }\n'],
  ]) {
    const r = scan(repo({ [file]: src }));
    const f = r.findings.find((x) => x.id === 'TOKEN_AUTH_LIB');
    assert.ok(f, file);
    assert.equal(f.severity, 'high', file);
    assert.match(f.message, /this library's current source does not request expiring offline tokens \(checked December 2026\)/);
  }
  // a generic method name in a file that never mentions Shopify is not reported
  assert.deepEqual(ids(scan(repo({ 'x.py': 'token = oauth.request_token(params)\n' }))), []);
  // omniauth stays MEDIUM (cannot be judged)
  assert.equal(scan(repo({ 'x.rb': "provider :shopify, ENV['K'], ENV['S']" })).findings[0].severity, 'medium');
});

test('0.6 #2b shopify-api 5/6 style (Shopify.Auth.beginAuth / validateAuthCallback) and @shopify/shopify-api below 12.2.0', () => {
  const cb = 'import Shopify from "@shopify/shopify-api";\nexport default async function h(req, res) {\n  const session = await Shopify.Auth.validateAuthCallback(req, res, req.query);\n}\n';
  const r = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^5.1.0"}}', 'pages/api/callback.ts': cb }));
  assert.deepEqual(ids(r), ['TOKEN_API_LIB_OLD', 'TOKEN_LIB_CALL']);
  assert.ok(r.findings.every((f) => f.severity === 'high'));
  const b = scan(repo({ 'a.ts': 'const s = await Shopify.Auth.beginAuth(req, res, shop, "/cb", true);' }));
  assert.deepEqual(ids(b), ['TOKEN_LIB_CALL']);
  // 12.1.0 has no `expiring`; 12.2.0 is the first release that has it (shopify-app-js changelog)
  const call = 'await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });\nawait shopify.auth.refreshToken({ shop, refreshToken });\n';
  assert.ok(ids(scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"12.1.0"}}', 'a.ts': call }))).includes('TOKEN_API_LIB_OLD'));
  assert.ok(!ids(scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"12.2.0"}}', 'a.ts': call }))).includes('TOKEN_API_LIB_OLD'));
  assert.ok(!ids(scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^12.0.0"}}', 'a.ts': call }))).includes('TOKEN_API_LIB_OLD'));
});

test('0.6 #2c token endpoint without a leading slash is recognised', () => {
  const r = scan(repo({ 'oauth.go': 'package x\nfunc f(base string) {\n  u := base + "admin/oauth/access_token"\n  http.PostForm(u, url.Values{"code": {c}, "client_secret": {s}})\n}\n' }));
  assert.deepEqual(ids(r), ['TOKEN_NO_EXPIRING_PARAM']);
  assert.deepEqual(ids(scan(repo({ 'a.js': 'fetch(`https://${shop}/admin/oauth/access_token`, { body: JSON.stringify({ client_secret, code }) });' }))), ['TOKEN_NO_EXPIRING_PARAM']);
});

test('0.6 #3 monorepo: an app using the template library does not hide direct auth calls in a sibling app', () => {
  const server = 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nconst shopify = shopifyApp({ future: { expiringOfflineAccessTokens: true } });\nexport default shopify;\n';
  const bAuth = 'export async function ex(shopify, shop, sessionToken) {\n  return shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken });\n}\n';
  const files = {
    'apps/a/package.json': REMIX_PJSON, 'apps/a/app/shopify.server.ts': server,
    'apps/b/package.json': '{"name":"b","dependencies":{"@shopify/shopify-api":"^12.3.0"}}', 'apps/b/src/auth.js': bAuth,
  };
  const r = scan(repo(files));
  const f = r.findings.find((x) => x.id === 'TOKEN_LIB_CALL');
  assert.ok(f);
  assert.equal(f.file, 'apps/b/src/auth.js');
  assert.equal(f.severity, 'high');
  // inside the template app itself the library handles auth: still not reported
  assert.ok(!scan(repo({ 'package.json': REMIX_PJSON, 'app/shopify.server.ts': server, 'app/auth.js': bAuth })).findings.some((x) => x.id === 'TOKEN_LIB_CALL'));
});

test('0.6 #4 two requests close together are judged one by one; a conditional expiring is MEDIUM', () => {
  const two = `export async function installLegacy(shop, code) {
  const body = { client_id: ID, client_secret: SECRET, code };
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body: JSON.stringify(body) });
  return r.json();
}
export async function installNew(shop, code) {
  const body = { client_id: ID, client_secret: SECRET, code, expiring: '1' };
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body: JSON.stringify(body) });
  const j = await r.json(); return { a: j.access_token, r: j.refresh_token };
}`;
  const r = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'auth.js': two }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK', 'TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM')[0].line, 3);
  const cond = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'auth.js': `export async function install(shop, code) {
  const body = { client_id: ID, client_secret: SECRET, code };
  if (process.env.EXPIRING_TOKENS === 'true') body.expiring = '1';
  const r = await fetch(\`https://\${shop}/admin/oauth/access_token\`, { method: 'POST', body: JSON.stringify(body) });
  const j = await r.json(); return j.refresh_token;
}` }));
  assert.deepEqual(ids(cond), ['TOKEN_EXPIRING_UNCERTAIN']);
  assert.equal(cond.counts.high, 0);
  const ruby = scan(repo({ ...FRESH, 'a.rb': 'body = { client_id: k, client_secret: s, code: c }\nbody[:expiring] = 1 if ENV["X"]\nHTTParty.post("https://#{shop}/admin/oauth/access_token", body: body)\nsave(refresh_token)\n' }));
  assert.deepEqual(ids(ruby), ['TOKEN_EXPIRING_UNCERTAIN']);
});

test('0.6 #5 a JWT aud / *_AUDIENCE holding the endpoint is not a token request', () => {
  const r = scan(repo({
    'package.json': '{"name":"x"}',
    'src/assertion.js': 'export const sign = (shop) => jwt.sign({ iss: ID, sub: ID, aud: `https://${shop}/admin/oauth/access_token` }, KEY);\n',
    'a.py': 'claims = {"iss": cid, "aud": f"https://{shop}/admin/oauth/access_token"}\n',
    'b.php': '<?php $claims = ["iss" => $id, "aud" => "https://{$shop}/admin/oauth/access_token"];\n',
    'c.js': 'const TOKEN_AUDIENCE = "https://x.myshopify.com/admin/oauth/access_token";\n',
  }));
  assert.deepEqual(ids(r), []);
});

test('0.6 #6 perf: a long line of repeated declarations before a URN stays fast (quadratic isConstDecl)', () => {
  for (const unit of ['const ', 'define ', 'const a ']) {
    const line = unit.repeat(Math.floor(160 * 1024 / unit.length)) + `'urn:ietf:params:oauth:grant-type:token-exchange' `.repeat(50) + " 'urn:shopify:params:oauth:token-type:offline-access-token'\n";
    const { ms } = timed(() => scan(repo({ 'x.js': line })));
    assert.ok(ms < 3000, `${JSON.stringify(unit)} took ${ms} ms`);
  }
});

test('0.6 #7 undocumented shared hosts (vercel.app, cloudfront.net, blogspot.com wildcards) are MEDIUM "too broad", not HIGH', () => {
  const r = scan(repo({ 'shopify.app.toml': '[network_access]\nallowed_sources = ["https://*.vercel.app", "https://*.cloudfront.net", "https://*.blogspot.com", "https://*.s3.amazonaws.com"]\n' }));
  const e = find(r, 'NETWORK_ACCESS_ENTRY');
  assert.equal(e.length, 4);
  for (const host of ['*.vercel.app', '*.cloudfront.net', '*.blogspot.com']) {
    const f = e.find((x) => x.message.includes(`"https://${host}"`));
    assert.equal(f.severity, 'medium', host);
    assert.match(f.message, /too broad/);
  }
  assert.equal(e.find((x) => x.message.includes('s3.amazonaws.com')).severity, 'high');
  assert.equal(r.counts.high, 1);
});

test('0.6 #8 TOKEN_NO_REFRESH is judged per app root, needs Shopify refresh context, and counts library expiring: true calls', () => {
  const shopifyAuth = 'export async function cb(shop, code) {\n  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: "1" }) });\n  const { access_token } = await r.json();\n  await db.shop.upsert({ shop, token: access_token });\n}\n';
  const noref = (files) => find(scan(repo(files)), 'TOKEN_NO_REFRESH');
  assert.equal(noref({ 'package.json': '{}', 'shopify/auth.js': shopifyAuth }).length, 1);
  // refresh_token in an unrelated vendor's file does not count
  assert.equal(noref({ 'package.json': '{}', 'shopify/auth.js': shopifyAuth, 'integrations/google.js': 'export const save = (t) => db.google.upsert({ refreshToken: t.refresh_token });' }).length, 1);
  // a refresh_token word in a sibling app does not count either
  const mono = noref({ 'apps/a/package.json': '{}', 'apps/a/auth.js': shopifyAuth, 'apps/b/package.json': '{}', 'apps/b/x.js': 'const refreshToken = 1;' });
  assert.equal(mono.length, 1);
  assert.equal(mono[0].file, 'apps/a/auth.js');
  // a real refresh request in the same app is enough
  const refresh = 'export const refresh = (shop, rt) => fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: "refresh_token", refresh_token: rt }) });\n';
  assert.equal(noref({ 'package.json': '{}', 'shopify/auth.js': shopifyAuth, 'shopify/refresh.js': refresh }).length, 0);
  // library calls with expiring: true and no refresh anywhere
  const lib = 'export async function ex(shopify, shop, sessionToken) {\n  const { session } = await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });\n  await db.save(session.shop, session.accessToken);\n}\n';
  assert.equal(noref({ 'package.json': PJ_API, 'server/auth.js': lib }).length, 1);
  assert.equal(noref({ 'package.json': PJ_API, 'server/auth.js': lib, 'server/refresh.js': 'await shopify.auth.refreshToken({ shop, refreshToken });' }).length, 0);
});

test('0.6 #8 expiring=1 whose response refresh_token is thrown away is not "OK alone" (TOKEN_REFRESH_NOT_STORED)', () => {
  const r = scan(repo({ 'package.json': '{}', 'auth.js': 'export async function cb(shop, code) {\n  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });\n  const { access_token } = await r.json();\n  return access_token;\n}\n', 'refresh.js': 'export const rf = (shop, rt) => fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ grant_type: "refresh_token", refresh_token: rt, client_secret: S }) });\n' }));
  assert.ok(ids(r).includes('TOKEN_EXPIRING_OK'));
  assert.deepEqual(sev(r, 'TOKEN_REFRESH_NOT_STORED'), ['medium']);
  // storing it silences the finding
  const ok = scan(repo({ 'package.json': '{}', 'auth.js': 'export async function cb(shop, code) {\n  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });\n  const { access_token, refresh_token } = await r.json();\n  await save(access_token, refresh_token);\n}\n' }));
  assert.ok(!ids(ok).includes('TOKEN_REFRESH_NOT_STORED'));
});

test('0.6 #9 a locked version that does not satisfy the declared range is ignored (stale or hoisted lock)', () => {
  const remix = '@shopify/shopify-app-remix';
  const web = (range) => ({ 'apps/web/package.json': pkgJson({ [remix]: range }), 'apps/web/app/shopify.server.ts': RMX_OK });
  // bun workspace: hoisted 6.0.4 belongs to another workspace; web declares ^6.0.6
  const bun = `{ "lockfileVersion": 1, "workspaces": { "": {}, "apps/web": { "name": "web" } }, "packages": { "${remix}": ["${remix}@6.0.4", "", {}, "sha"] } }`;
  const r = scan(repo({ 'package.json': '{"workspaces":["apps/*"]}', ...web('^6.0.6'), 'bun.lock': bun }));
  assert.ok(!ids(r).includes('TOKEN_REMIX_LIB_OLD'));
  // same lock, range that 6.0.4 satisfies: used and flagged
  const r2 = scan(repo({ 'package.json': '{"workspaces":["apps/*"]}', ...web('^6.0.0'), 'bun.lock': bun }));
  assert.match(find(r2, 'TOKEN_REMIX_LIB_OLD')[0].message, /locked at 6\.0\.4 in bun\.lock/);
  // npm: stale lock 0.1.1 for ^1.1.0 -> falls back to the range
  const npm = scan(repo({ 'package.json': pkgJson({ '@shopify/shopify-app-react-router': '^1.1.0' }), 'app/shopify.server.ts': RR_BASE,
    'package-lock.json': JSON.stringify({ packages: { 'node_modules/@shopify/shopify-app-react-router': { version: '0.1.1' } } }) }));
  const f = find(npm, 'TOKEN_REACT_ROUTER_LIB_OLD')[0];
  assert.ok(f);
  assert.doesNotMatch(f.message, /locked at/);
});

test('0.6 #10 trailing punctuation after the expiring value is dropped', () => {
  const r = scan(repo({ ...FRESH, 'package.json': '{}', 'a.js': 'export async function cb(shop, code) {\n  const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: "POST", body: "client_secret=s&code=c&expiring=1." });\n  const j = await r.json(); return [j.access_token, j.refresh_token];\n}\n' }));
  assert.deepEqual(ids(r), ['TOKEN_EXPIRING_OK']);
});

test('0.6 #11 a quoted dotted key "network_access".allowed_sources counts as a declaration', () => {
  const r = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n"network_access".allowed_sources = []\n', 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_OK']);
  const r2 = scan(repo({ 'shopify.app.toml': 'client_id = "x"\nnetwork_access."allowed_sources" = []\n', 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r2), ['NETWORK_ACCESS_OK']);
  const r3 = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n"network_access" = { allowed_sources = [] }\n', 'extensions/t/shopify.extension.toml': THEME_EXT }));
  assert.deepEqual(net(r3), ['NETWORK_ACCESS_OK']);
});

test('0.6 #12 TOKEN_RAW_SESSION_USE: a client built from a loaded session; unauthenticated.admin only exempts its own function', () => {
  const viaClient = 'import shopify, { sessionStorage } from "./shopify.server";\nexport async function nightly(shop: string) {\n  const session = await sessionStorage.loadSession(`offline_${shop}`);\n  const client = new shopify.api.clients.Graphql({ session });\n  return client.request(`{ shop { name } }`);\n}\n';
  assert.deepEqual(ids(scan(repo({ 'app/jobs.server.ts': viaClient }))), ['TOKEN_RAW_SESSION_USE']);
  const rest = viaClient.replace('clients.Graphql', 'clients.Rest');
  assert.deepEqual(ids(scan(repo({ 'app/jobs.server.ts': rest }))), ['TOKEN_RAW_SESSION_USE']);
  const exemptSameFn = 'export async function nightly(shop: string) {\n  const { admin } = await shopify.unauthenticated.admin(shop);\n  const session = await sessionStorage.loadSession(`offline_${shop}`);\n  return admin.graphql(`{ shop { name } }`, { headers: { id: session.id } });\n}\n';
  assert.deepEqual(ids(scan(repo({ 'app/jobs.server.ts': exemptSameFn }))), []);
  // unauthenticated.admin in one function does not exempt the raw use in another
  const mixed = 'export async function good(shop: string) {\n  const { admin } = await shopify.unauthenticated.admin(shop);\n  return admin.graphql(`{ shop { name } }`);\n}\nexport async function bad(shop: string) {\n  const session = await sessionStorage.loadSession(`offline_${shop}`);\n  return makeClient(shop, session!.accessToken).query(`{ shop { name } }`);\n}\n';
  const r = scan(repo({ 'app/jobs.server.ts': mixed }));
  assert.deepEqual(ids(r), ['TOKEN_RAW_SESSION_USE']);
  assert.equal(r.findings[0].line, 6);
});

test('0.6 #13 scanning a folder with no readable files warns loudly and exits 2', () => {
  const dir = repo({ 'notes.md': '# nothing to scan here\n', 'img/logo.png': 'x' });
  const r = scan(dir);
  assert.equal(r.filesScanned, 0);
  assert.equal(r.warnings.length, 1);
  assert.match(formatText(r), /^WARNING: No files were scanned/m);
  const cli = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
  assert.equal(cli.status, 2);
  assert.match(cli.stdout, /WARNING: No files were scanned/);
  assert.match(cli.stderr, /WARNING: no files were scanned/);
  const j = spawnSync(process.execPath, [CLI, dir, '--json'], { encoding: 'utf8' });
  assert.equal(j.status, 2);
  assert.equal(JSON.parse(j.stdout).warnings.length, 1);
  // a folder with something to scan is unaffected
  const ok = spawnSync(process.execPath, [CLI, repo({ 'a.js': 'const x = 1;' })], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
});

test('0.6 #14 perf: the security reviewer inputs (const/define repeated before a URN) stay fast', () => {
  const urn = ' "urn:ietf:params:oauth:grant-type:token-exchange"';
  for (const [unit, urns] of [['const ', 200], ['const ', 1], ['define ', 200]]) {
    const body = unit.repeat(Math.floor(200 * 1024 / unit.length)) + urn.repeat(urns) + '\nx("urn:shopify:params:oauth:token-type:offline-access-token")\n';
    const { ms } = timed(() => scan(repo({ 'x.js': body })));
    assert.ok(ms < 3000, `${JSON.stringify(unit)} x${urns} took ${ms} ms`);
  }
});

test('0.6 #15 output is capped: a huge allowed_sources list gives at most 20 entry findings plus one "and K more"', () => {
  const entries = Array.from({ length: 5000 }, (_, i) => `"a${i}"`).join(',');
  const r = scan(repo({ 'shopify.app.toml': `[network_access]\nallowed_sources = [${entries}]\n` }));
  const e = find(r, 'NETWORK_ACCESS_ENTRY');
  assert.ok(e.length <= 21, `${e.length} findings`);
  const more = e.find((f) => /^and \d+ more/.test(f.message));
  assert.ok(more);
  assert.equal(more.severity, 'high');
  assert.equal(Number(/^and (\d+) more/.exec(more.message)[1]), 5001 - 20); // 5000 bad entries + the "more than 30 entries" finding, 20 listed
});

test('0.6 #15 generic poster sites per file are capped and a big file with many of them is fast', () => {
  const site = 'post(`https://${shop}/admin/oauth/access_token`, { ...params });' + ' '.repeat(700) + '\n';
  const body = site.repeat(200) + 'x(expiring:1);'.repeat(Math.floor((900000 - site.length * 200) / 14));
  const { ms, v } = timed(() => scan(repo({ 'a.js': body, 'b.js': body })));
  assert.ok(ms < 3000, `${ms} ms`);
  assert.ok(v.findings.length < 20);
});

test('0.6 #16 lockfiles are read once per scan and count against the byte budget', () => {
  const remix = '@shopify/shopify-app-remix';
  const files = { 'package.json': '{"workspaces":["apps/*"]}', 'package-lock.json': JSON.stringify({ packages: { 'node_modules/p': { version: '1.0.0', pad: 'x'.repeat(2_000_000) }, [`node_modules/${remix}`]: { version: '6.0.4' } } }) };
  for (let i = 0; i < 30; i++) {
    files[`apps/a${i}/package.json`] = pkgJson({ [remix]: '^6.0.0' });
    files[`apps/a${i}/app/shopify.server.ts`] = RMX_OK;
  }
  const dir = repo(files);
  const { ms, v } = timed(() => scan(dir));
  assert.equal(find(v, 'TOKEN_REMIX_LIB_OLD').length, 30);
  assert.ok(ms < 4000, `${ms} ms`);
  assert.equal(v.skippedLockfiles, 0);
  // a budget that the lockfile does not fit in: it is skipped and reported, versions fall back to the range
  const small = scan(dir, { limits: { maxTotalBytes: 100_000 } });
  assert.equal(small.skippedLockfiles, 1);
  assert.match(formatText(small), /1 lockfile\(s\) were not read/);
  assert.equal(find(small, 'TOKEN_REMIX_LIB_OLD').length, 0);
});

// ------------------------------------------------------------------ 0.7

const EP = "'https://' + shop + '/admin/oauth/access_token'";
const lines = (...l) => l.join('\n') + '\n';

test('0.7 #1 an expiring=1 migration script elsewhere does not turn an inline callback without expiring into MEDIUM', () => {
  const cb = lines(
    'export async function callback(req, res) {',
    '  const { shop, code } = req.query;',
    '  const r = await fetch(' + EP + ', {',
    "    method: 'POST',",
    '    body: JSON.stringify({ client_id: KEY, client_secret: SECRET, code }),',
    '  });',
    '  const data = await r.json();',
    '  await db.shop.upsert({ shop, accessToken: data.access_token });',
    '}');
  const migrate = lines(
    'export async function migrate(shop, token) {',
    '  const r = await fetch(' + EP + ", { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token', expiring: '1' }) });",
    '  const d = await r.json(); await db.shop.update({ refreshToken: d.refresh_token });',
    '}');
  const r = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'app/routes/auth.js': cb, 'scripts/migrate.js': migrate }));
  assert.deepEqual(sev(r, 'TOKEN_NO_EXPIRING_PARAM'), ['high']);
  assert.equal(find(r, 'TOKEN_EXPIRING_ELSEWHERE').length, 0);
  assert.equal(r.counts.high, 1);
  // a body built far from the request (not visible in the call) can still be "elsewhere"
  const far = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'a.ts': 'fetch(shop + "/admin/oauth/access_token", { body })', 'params.ts': 'export const extra = { client_secret: SECRET, expiring: 1 };' }));
  assert.deepEqual(ids(far), ['TOKEN_EXPIRING_ELSEWHERE']);
});

test('0.7 #2 ScriptTag.create / .save / .update inside strings and prose is not a ScriptTag write (and no cascaded NETWORK_ACCESS_MISSING)', () => {
  const toml = 'client_id = "x"\n[access_scopes]\nscopes = "read_products"\n';
  const prose = lines(
    'export function banner() {',
    '  return "Your store still uses ScriptTag.create from our old version; we moved to an app embed.";',
    '}',
    'export const PROMPT = `You are a code reviewer. Flag any ScriptTag.save() call in the merchants theme code.`;',
    "throw new Error('ScriptTag.update is blocked since 2026-10-01');",
    'export const RULE = "---\\nid: X\\n   - REST: `ScriptTag.create`, `POST /admin/api/.../script_tags.json`\\n   - Ruby: `ShopifyAPI::ScriptTag.create(src: u)`\\n";',
    'export const MD = `',
    'Flag any ScriptTag.save() call here.',
    '`;');
  const r = scan(repo({ 'package.json': '{"name":"x"}', 'shopify.app.toml': toml, 'app/notice.js': prose }));
  assert.equal(find(r, 'SCRIPTTAG_REST').length, 0);
  assert.equal(find(r, 'NETWORK_ACCESS_MISSING').length, 0);
  assert.equal(r.counts.high, 0);
  // real class-style writes are still HIGH
  for (const [f, src] of [['a.js', 'await ScriptTag.create({ src: u });'], ['b.rb', 'ShopifyAPI::ScriptTag.create(src: u)'], ['c.js', 'const t = new ScriptTag({ session });'], ['d.js', "return ScriptTag.save({ session, fromData: { src: 'x' } });"]]) {
    assert.equal(find(scan(repo({ [f]: src })), 'SCRIPTTAG_REST').length, 1, f);
  }
});

test('0.7 #3 an endpoint constant used for redaction / logging is not a token request; one used as a fetch target still is', () => {
  const logger = lines(
    '// keep token request bodies out of the logs',
    "const TOKEN_PATH = '/admin/oauth/access_token';",
    'export function canLogBody(url) { return !url.includes(TOKEN_PATH); }',
    'export const isToken = (u) => u.startsWith(TOKEN_PATH) || u.endsWith(TOKEN_PATH) || u.indexOf(TOKEN_PATH) === 0;',
    "export const same = (p) => p === '/admin/oauth/access_token';",
    "export const re = (u) => u.match('/admin/oauth/access_token');");
  const none = scan(repo({ 'package.json': '{"name":"x"}', 'src/logger.ts': logger }));
  assert.equal(none.findings.length, 0);
  assert.equal(none.tokenCodeFound, false);
  const used = lines(
    "const TOKEN_PATH = '/admin/oauth/access_token';",
    'export async function exchange(shop, code) {',
    "  return fetch('https://' + shop + TOKEN_PATH, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code }) });",
    '}');
  const bad = scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': used }));
  assert.deepEqual(ids(bad), ['TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(bad.findings[0].line, 3);
  // through an intermediate variable, and with expiring=1 the request is judged OK
  const viaVar = lines(
    "const TOKEN_PATH = '/admin/oauth/access_token';",
    'export async function exchange(shop, code) {',
    "  const url = 'https://' + shop + TOKEN_PATH;",
    "  return fetch(url, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: '1' }) });",
    '}');
  const ok = scan(repo({ ...FRESH, 'package.json': '{"name":"x"}', 'src/auth.js': viaVar }));
  assert.deepEqual(ids(ok), ['TOKEN_EXPIRING_OK']);
  // the same constant also used in an includes() check does not hide the request
  const both = scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': used + 'export const skip = (u) => u.includes(TOKEN_PATH);\n' }));
  assert.deepEqual(ids(both), ['TOKEN_NO_EXPIRING_PARAM']);
});

test('0.7 #4 a body merged from a shared constant (**X, Object.assign, .merge, array_merge, {...x}) is resolved to its expiring; unresolved is MEDIUM', () => {
  const py = lines('TOKEN_PARAMS = {"client_id": KEY, "client_secret": SECRET, "expiring": "1"}', '',
    'def exchange_code(shop, code):',
    '    return requests.post(f"https://{shop}/admin/oauth/access_token", data={**TOKEN_PARAMS, "code": code})');
  const js = lines("const TOKEN_PARAMS = { client_id: K, client_secret: S, expiring: '1' };",
    'export async function ex(shop, code) {',
    "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify(Object.assign({}, TOKEN_PARAMS, { code })) });",
    '}',
    'export async function ex2(shop, code) {',
    "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ ...TOKEN_PARAMS, code }) });",
    '}');
  const rb = lines('class T', '  BASE = { client_id: ENV["K"], client_secret: ENV["S"], expiring: 1 }.freeze',
    '  def exchange(shop, code)', '    HTTParty.post("https://#{shop}/admin/oauth/access_token", body: BASE.merge(code: code))', '  end', 'end');
  const php = lines('<?php', 'class T {', "  private const BASE = ['client_id' => K, 'client_secret' => S, 'expiring' => 1];",
    '  function ex($shop, $code) {', "    return Http::asForm()->post(\"https://{$shop}/admin/oauth/access_token\", array_merge(self::BASE, ['code' => $code]));", '  }', '}');
  for (const [f, src] of [['a.py', py], ['a.js', js], ['a.rb', rb], ['a.php', php]]) {
    const r = scan(repo({ ...FRESH, [f]: src }));
    assert.equal(r.counts.high, 0, f);
    assert.equal(r.counts.medium, 0, f);
    assert.ok(find(r, 'TOKEN_EXPIRING_OK').length >= 1, f);
    assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM').length, 0, f);
  }
  // the constant says expiring 0 -> HIGH (zero); the constant has no expiring -> not provably missing: MEDIUM
  const zero = scan(repo({ 'a.py': py.replace('"expiring": "1"', '"expiring": "0"') }));
  assert.deepEqual(sev(zero, 'TOKEN_EXPIRING_ZERO'), ['high']);
  const none = scan(repo({ 'a.py': py.replace(', "expiring": "1"', '') }));
  assert.deepEqual(sev(none, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']);
  assert.equal(none.counts.high, 0);
  const unresolved = scan(repo({ 'a.py': 'def go(shop, code):\n    return requests.post(f"https://{shop}/admin/oauth/access_token", data={**load_params(), "code": code, "client_secret": S})\n' }));
  assert.equal(unresolved.counts.high, 0);
  assert.ok(find(unresolved, 'TOKEN_EXPIRING_UNCERTAIN').length === 1);
  // a body spread of a PARAMETER of the function stays a generic poster (legacy rule)
  const generic = scan(repo({ 'a.js': lines('async function post(shop, params) {', "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, ...params }) });", '}') }));
  assert.equal(generic.counts.high, 1);
});

test('0.7 #5 storing or declaring a refresh token is not refresh handling (TOKEN_NO_REFRESH); real refresh is', () => {
  const cb = lines('export async function callback(shop, code) {',
    "  const r = await fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: '1' }) });",
    '  const data = await r.json();',
    '  await db.shop.upsert({ shop, accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000 });',
    '}');
  const stored = scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb }));
  assert.deepEqual(sev(stored, 'TOKEN_NO_REFRESH'), ['high']);
  assert.deepEqual(sev(stored, 'TOKEN_REFRESH_UNUSED'), ['medium']);
  assert.match(find(stored, 'TOKEN_REFRESH_UNUSED')[0].message, /stored or declared/);
  // a schema column / a type never counts
  const schema = scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb, 'prisma/schema.prisma': 'model Shop {\n  id Int @id\n  refreshToken String?\n}\n', 'src/types.ts': 'export interface Shop { refresh_token?: string; refreshToken?: string }\n' }));
  assert.equal(find(schema, 'TOKEN_NO_REFRESH').length, 1);
  // the refresh requests that count
  const grant = "export const refresh = (shop, rt) => fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, grant_type: 'refresh_token', refresh_token: rt }) });\n";
  assert.equal(find(scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb, 'src/refresh.js': grant })), 'TOKEN_NO_REFRESH').length, 0);
  assert.equal(find(scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb, 'src/refresh.js': 'await shopify.auth.refreshToken({ shop, refreshToken });' })), 'TOKEN_NO_REFRESH').length, 0);
  assert.equal(find(scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb, 'src/refresh.js': 'await ensureOfflineTokenIsNotExpired(shop);' })), 'TOKEN_NO_REFRESH').length, 0);
  const rtBody = "export const rt2 = (shop, row) => fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, refresh_token: row.refreshToken }) });\n";
  assert.equal(find(scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb, 'src/refresh.js': rtBody })), 'TOKEN_NO_REFRESH').length, 0);
});

const COMPOSER = (req) => JSON.stringify({ name: 'acme/app', require: { 'kyon147/laravel-shopify': req } }, null, 2);
const LOCK = (v) => JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: v }] });
const LCFG = (v) => `<?php\nreturn [\n    'api_key' => env('SHOPIFY_API_KEY'),\n    'expiring_offline_tokens' => ${v},\n];\n`;

test('0.7 #6a kyon147/laravel-shopify: HIGH below 25.2.0 or with the opt-in off / missing, INFO when on, MEDIUM when undeterminable', () => {
  const one = (files) => { const r = scan(repo(files)); return r.findings.filter((f) => f.file === 'composer.json' && /^TOKEN_/.test(f.id)); };
  // locked version below the release that added the option
  let f = one({ 'composer.json': COMPOSER('23.0'), 'composer.lock': LOCK('v23.0.0') });
  assert.deepEqual(f.map((x) => x.severity), ['high']);
  assert.match(f[0].message, /v25\.2\.0/);
  assert.match(f[0].message, /2026-04-28/);
  // 25.2.0 and the config on
  f = one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.2.0'), 'config/shopify-app.php': LCFG('true') });
  assert.deepEqual(f.map((x) => [x.id, x.severity]), [['TOKEN_EXPIRING_OK', 'info']]);
  // the default config: env(..., false) and no .env value in the repo -> HIGH; with the env file on -> INFO
  const dflt = LCFG("(bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false)");
  f = one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.3.0'), 'config/shopify-app.php': dflt });
  assert.deepEqual(f.map((x) => x.severity), ['high']);
  f = one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.3.0'), 'config/shopify-app.php': dflt, '.env.example': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=true\n' });
  assert.deepEqual(f.map((x) => x.severity), ['info']);
  f = one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.3.0'), 'config/shopify-app.php': dflt, '.env': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=false\n' });
  assert.deepEqual(f.map((x) => x.severity), ['high']);
  // literal false / key missing from the published config / no published config
  assert.deepEqual(one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.2.0'), 'config/shopify-app.php': LCFG('false') }).map((x) => x.severity), ['high']);
  assert.deepEqual(one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.2.0'), 'config/shopify-app.php': "<?php\nreturn ['api_key' => 'x'];\n" }).map((x) => x.severity), ['high']);
  assert.deepEqual(one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.2.0') }).map((x) => x.severity), ['high']);
  // undeterminable: config set from an expression, or on but no lock for an open range
  assert.deepEqual(one({ 'composer.json': COMPOSER('^25.2'), 'composer.lock': LOCK('v25.2.0'), 'config/shopify-app.php': LCFG('config_value()') }).map((x) => x.severity), ['medium']);
  assert.deepEqual(one({ 'composer.json': COMPOSER('^24.0 || ^25.0'), 'config/shopify-app.php': LCFG('true') }).map((x) => x.severity), ['medium']);
  // range below the release without a lock
  assert.deepEqual(one({ 'composer.json': COMPOSER('23.0') }).map((x) => x.severity), ['high']);
  // osiset/laravel-shopify stays "cannot see" (MEDIUM)
  const os = scan(repo({ 'composer.json': JSON.stringify({ require: { 'osiset/laravel-shopify': '^17.0' } }) }));
  assert.deepEqual(sev(os, 'TOKEN_AUTH_LIB'), ['medium']);
});

test('0.7 #6b go-shopify v5 GetExpiringAccessToken / RefreshAccessToken / MigrateToExpiringAccessToken are recognised; GetAccessToken names GetExpiringAccessToken; the label comes from the import', () => {
  const imp = 'package main\n\nimport goshopify "github.com/bold-commerce/go-shopify/v5"\n\n';
  const cb = imp + 'func cb(app goshopify.App) {\n\ttok, _ := app.GetExpiringAccessToken(ctx, shop, code)\n\t_ = tok\n}\n';
  const r = scan(repo({ 'go.mod': 'module x\nrequire github.com/bold-commerce/go-shopify/v5 v5.0.0\n', 'main.go': cb }));
  assert.deepEqual(sev(r, 'TOKEN_EXPIRING_OK'), ['info']);
  assert.deepEqual(sev(r, 'TOKEN_NO_REFRESH'), ['high']); // expiring requested, nothing refreshes
  const withRefresh = scan(repo({ 'go.mod': 'module x\n', 'main.go': cb, 'job.go': imp + 'func job(app goshopify.App) { app.RefreshAccessToken(ctx, shop, rt) }\n' }));
  assert.equal(find(withRefresh, 'TOKEN_NO_REFRESH').length, 0);
  const migrate = scan(repo({ 'main.go': imp + 'func m(app goshopify.App) { app.MigrateToExpiringAccessToken(ctx, shop, tok); app.ExchangeIDTokenForExpiringAccessToken(ctx, shop, id) }\n' }));
  assert.equal(find(migrate, 'TOKEN_EXPIRING_OK').length, 1);
  const old = scan(repo({ 'main.go': imp + 'func f(app goshopify.App) { tok, _ := app.GetAccessToken(ctx, shop, code); _ = tok }\n' }));
  assert.deepEqual(sev(old, 'TOKEN_AUTH_LIB'), ['high']);
  assert.match(find(old, 'TOKEN_AUTH_LIB')[0].message, /GetExpiringAccessToken/);
  assert.match(find(old, 'TOKEN_AUTH_LIB')[0].message, /2026-11-23/);
  // a repo's own GetAccessToken method (no go-shopify import) is not go-shopify's
  const own = scan(repo({ 'a.go': 'package x\nfunc (c *Client) GetAccessToken(ctx context.Context, shop string) (string, error) { return "", nil }\nfunc use(c *Client) { c.GetAccessToken(ctx, "shopify.myshopify.com") }\n' }));
  assert.equal(find(own, 'TOKEN_AUTH_LIB').length, 0);
  // the Go package is the folder: a call through a type declared next to a go-shopify import is go-shopify's
  const sib = scan(repo({ 'a.go': 'package x\nimport goshopify "github.com/bold-commerce/go-shopify/v5"\ntype C struct{ App goshopify.App }\n', 'b.go': 'package x\nfunc f(c *C) { c.App.GetAccessToken(shop, code) }\n' }));
  assert.deepEqual(sev(sib, 'TOKEN_AUTH_LIB'), ['high']);
  assert.equal(find(sib, 'TOKEN_AUTH_LIB')[0].file, 'b.go');
});

test('0.7 #7 the schema-file skip does not hide a real scriptTagCreate', () => {
  const resolver = lines("import gql from 'graphql-tag';", 'export const typeDefs = gql`', '  type Query { settings: Settings }', '  type Mutation { enableWidget(shop: String!): Boolean }', '`;',
    'export const resolvers = { Mutation: { async enableWidget(_, { shop }, { admin }) {',
    '  await admin.graphql(`#graphql', '    mutation addWidget($input: ScriptTagInput!) {', '      scriptTagCreate(input: $input) { scriptTag { id } userErrors { message } }', '    }`);', '} } };');
  const r = scan(repo({ 'package.json': '{"name":"x"}', 'server/graphql.js': resolver }));
  assert.equal(find(r, 'SCRIPTTAG_GQL_WRITE').length, 1);
  const named = scan(repo({ 'app/services/regeneratedWidget.server.js': 'export async function install(admin) {\n  await admin.graphql(`mutation { scriptTagCreate(input: { src: "https://cdn.example.com/w.js" }) { scriptTag { id } } }`);\n}\n' }));
  assert.equal(find(named, 'SCRIPTTAG_GQL_WRITE').length, 1);
  // real schema / codegen files are still skipped
  const mut = 'type Mutation {\n  scriptTagCreate(input: ScriptTagInput!): ScriptTagCreatePayload\n}\n';
  for (const [f, src] of [['schema.graphql', mut], ['admin.schema.graphql', mut], ['api/admin.types.d.ts', 'export type Mutation = { scriptTagCreate: X; };\n'], ['src/api.generated.ts', 'export type Mutation = { scriptTagCreate: X; };\n'], ['src/__generated__/ops.ts', 'export const op = "mutation { scriptTagCreate { id } }";\n'],
    ['src/admin.types.ts', 'export type Mutation = {\n  scriptTagCreate: X;\n};\n'], ['introspection.json', '{"__schema": {"mutationType": {"fields": [{"name": "scriptTagCreate"}]}}}']]) {
    assert.equal(find(scan(repo({ [f]: src })), 'SCRIPTTAG_GQL_WRITE').length, 0, f);
  }
});

test('0.7 #8 a PHP `use Shopify\\Auth\\OAuth;` import alone is not OAuth::callback; the call is, at the call line', () => {
  const imp = '<?php\nnamespace App;\n\nuse Shopify\\Auth\\OAuth;\nuse Shopify\\Utils;\n\nclass S {\n    public static function id(string $shop): string {\n        return OAuth::getOfflineSessionId($shop);\n    }\n}\n';
  const r = scan(repo({ 'app/S.php': imp }));
  assert.equal(find(r, 'TOKEN_AUTH_LIB').length, 0);
  const begin = scan(repo({ 'app/A.php': '<?php\nuse Shopify\\Auth\\OAuth;\nfunction go() { return OAuth::begin($shop, "/cb", true); }\n' }));
  assert.equal(find(begin, 'TOKEN_AUTH_LIB').length, 0);
  const cb = scan(repo({ 'app/C.php': '<?php\nuse Shopify\\Auth\\OAuth;\n\nfunction cb() {\n    $session = OAuth::callback($cookies, $query);\n}\n' }));
  assert.deepEqual(sev(cb, 'TOKEN_AUTH_LIB'), ['high']);
  assert.equal(find(cb, 'TOKEN_AUTH_LIB')[0].line, 5);
});

test('0.7 #9 workspace monorepo: refresh in a workspace dependency counts; refresh elsewhere in the repo is MEDIUM; none is HIGH', () => {
  const web = (dep) => ({ 'package.json': '{"workspaces":["apps/*","packages/*"]}',
    'apps/web/package.json': JSON.stringify({ name: 'web', dependencies: dep }),
    'apps/web/src/callback.ts': 'export async function cb(shop: string, code: string) {\n  const r = await fetch(' + EP + ", { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: '1' }) });\n  await saveTokens(shop, await r.json());\n}\n",
    'packages/tokens/package.json': '{"name":"@acme/tokens"}',
    'packages/tokens/src/index.ts': 'export async function refresh(shop: string, rt: string) {\n  return fetch(' + EP + ", { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, grant_type: 'refresh_token', refresh_token: rt }) });\n}\n" });
  assert.equal(find(scan(repo(web({ '@acme/tokens': 'workspace:*' }))), 'TOKEN_NO_REFRESH').length, 0);
  assert.equal(find(scan(repo(web({ '@acme/tokens': 'file:../../packages/tokens' }))), 'TOKEN_NO_REFRESH').length, 0);
  assert.equal(find(scan(repo(web({ '@acme/tokens': '^1.0.0' }))), 'TOKEN_NO_REFRESH').length, 0);
  // not a dependency: refresh exists elsewhere in the repo -> MEDIUM, exit-0 material
  const el = scan(repo(web({ express: '^4.0.0' })));
  assert.deepEqual(sev(el, 'TOKEN_NO_REFRESH'), ['medium']);
  assert.equal(el.counts.high, 0);
  // no refresh anywhere -> HIGH
  const files = web({ express: '^4.0.0' });
  delete files['packages/tokens/src/index.ts'];
  assert.deepEqual(sev(scan(repo(files)), 'TOKEN_NO_REFRESH'), ['high']);
  // transitive: web -> @acme/auth -> @acme/tokens
  const t = web({ '@acme/auth': 'workspace:*' });
  t['packages/auth/package.json'] = JSON.stringify({ name: '@acme/auth', dependencies: { '@acme/tokens': 'workspace:*' } });
  t['packages/auth/index.ts'] = 'export {};\n';
  assert.equal(find(scan(repo(t)), 'TOKEN_NO_REFRESH').length, 0);
});

test('0.7 #10 a conditional expiring is found by its enclosing block head (JS block, Python conditional expression, Ruby case/when)', () => {
  const js = lines('export async function callback(shop, code, opts) {', '  const body = { client_id: K, client_secret: S, code };', '  if (opts.expiringEnabled) {', "    log.debug('expiring tokens on');", "    body.expiring = '1';", '  }',
    "  const r = await fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify(body) });", '  const d = await r.json(); save(d.access_token, d.refresh_token);', '}');
  const py = lines('def callback(shop, code):', '    payload = {"client_id": KEY, "client_secret": SECRET, "code": code, "expiring": "1"} if settings.EXPIRING else {"client_id": KEY, "client_secret": SECRET, "code": code}',
    '    r = requests.post(f"https://{shop}/admin/oauth/access_token", data=payload)', '    return r.json()');
  const rb = lines('def callback(shop, code)', '  params = { client_id: KEY, client_secret: SECRET, code: code }', '  case ENV["MODE"]', '  when "new"', '    params[:expiring] = "1"', '  end',
    '  res = HTTParty.post("https://#{shop}/admin/oauth/access_token", body: params)', 'end');
  const pyIf = lines('def callback(shop, code):', '    payload = {"client_id": KEY, "client_secret": SECRET, "code": code}', '    if settings.EXPIRING:', '        log.info("on")', '        payload["expiring"] = "1"',
    '    return requests.post(f"https://{shop}/admin/oauth/access_token", data=payload)');
  const sw = lines('export async function cb(shop, code, mode) {', '  const body = { client_id: K, client_secret: S, code };', '  switch (mode) {', "    case 'new':", "      body.expiring = '1';", '      break;', '  }',
    "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify(body) });", '}');
  for (const [f, src] of [['a.js', js], ['a.py', py], ['a.rb', rb], ['b.py', pyIf], ['c.js', sw]]) {
    const r = scan(repo({ ...FRESH, [f]: src }));
    assert.deepEqual(sev(r, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium'], f);
    assert.equal(find(r, 'TOKEN_EXPIRING_OK').length, 0, f);
    assert.equal(r.counts.high, 0, f);
  }
  // an unconditional expiring after a conditional block, and a request inside the same block, are not conditional
  const after = lines('export async function cb(shop, code, o) {', '  if (o.debug) {', "    console.log('x');", '  }', "  const body = { client_id: K, client_secret: S, code, expiring: '1' };",
    "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify(body) });", '}');
  assert.deepEqual(ids(scan(repo({ ...FRESH, 'a.js': after }))), ['TOKEN_EXPIRING_OK']);
  const inside = lines('export async function cb(shop, code, o) {', '  if (o.shop) {', "    const body = { client_id: K, client_secret: S, code, expiring: '1' };",
    "    return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify(body) });", '  }', '}');
  assert.deepEqual(ids(scan(repo({ ...FRESH, 'a.js': inside }))), ['TOKEN_EXPIRING_OK']);
});

test('0.7 #11 TOKEN_RAW_SESSION_USE: prisma.session.find* + createAdminApiClient({ accessToken }) is caught; a refresh-aware getAccessToken( function is exempt', () => {
  const rs = lines("import { createAdminApiClient } from '@shopify/admin-api-client';", "import prisma from '../db.server';", 'export async function nightlySync(shop) {',
    '  const session = await prisma.session.findFirst({ where: { shop, isOnline: false } });',
    "  const client = createAdminApiClient({ storeDomain: shop, apiVersion: '2026-10', accessToken: session.accessToken });", '  return client.request(`{ shop { name } }`);', '}');
  assert.equal(find(scan(repo({ 'app/jobs/sync.server.ts': rs })), 'TOKEN_RAW_SESSION_USE').length, 1);
  const kit = lines("import { TokenManager } from './kit/tokens/src/index.mjs';", 'const tokens = new TokenManager({ clientId: ID, clientSecret: SECRET, store });',
    'export async function run(shop) {', '  const token = await tokens.getAccessToken(shop);',
    "  return fetch('https://' + shop + '/admin/api/2026-10/graphql.json', { method: 'POST', headers: { 'X-Shopify-Access-Token': token } });", '}');
  assert.equal(find(scan(repo({ 'admin.mjs': kit })), 'TOKEN_RAW_SESSION_USE').length, 0);
  // the same header without the manager is still reported; a different function in the same file is judged on its own
  const raw = kit.replace('tokens.getAccessToken(shop)', 'row.accessToken').replace(/TokenManager/g, 'Other');
  assert.equal(find(scan(repo({ 'admin.mjs': raw })), 'TOKEN_RAW_SESSION_USE').length, 1);
  const mixed = kit + lines('export async function other(shop, row) {', "  return fetch('https://' + shop + '/x', { headers: { 'X-Shopify-Access-Token': row.accessToken } });", '}');
  assert.equal(find(scan(repo({ 'admin.mjs': mixed })), 'TOKEN_RAW_SESSION_USE').length, 1);
});

test('0.7 #12 an online PKCE flow that reads associated_user is online; api_domain + "/oauth/access_token" with an /admin base is the endpoint', () => {
  const pkce = lines('export async function exchange(options) {', "  const endpoint = 'https://' + options.store + '/admin/oauth/access_token';",
    "  const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify({ client_id: ID, code: options.code, code_verifier: options.verifier, redirect_uri: options.uri }) });",
    '  const parsed = await response.json();', '  return { token: parsed.access_token, user: parsed.associated_user };', '}');
  const r = scan(repo({ 'package.json': '{"name":"x"}', 'a.ts': pkce }));
  assert.equal(r.counts.high, 0);
  assert.equal(find(r, 'TOKEN_ONLINE_ONLY').length, 1);
  // reading associated_user without a code_verifier proves nothing: an offline callback can read it too
  const plain = pkce.replace('code_verifier: options.verifier, ', '');
  assert.deepEqual(sev(scan(repo({ 'package.json': '{"name":"x"}', 'a.ts': plain })), 'TOKEN_NO_EXPIRING_PARAM'), ['high']);
  const dj = lines('class ShopifyApi:', '    def __init__(self, shop_url):', '        self.api_domain = "https://%s/admin" % shop_url', '',
    '    def permanent_token(self, code):', '        url = "%s/oauth/access_token" % (self.api_domain, )',
    '        params = {"code": code, "client_id": KEY, "client_secret": SECRET}', '        return requests.post(url, data=params).json()["access_token"]');
  assert.deepEqual(sev(scan(repo({ 'shopify_api.py': dj })), 'TOKEN_NO_EXPIRING_PARAM'), ['high']);
  const plus = lines('const shopifyBase = shop + "/admin";', 'export const tok = (code) => fetch(shopifyBase + "/oauth/access_token", { method: "POST", body: JSON.stringify({ client_secret: S, code }) });');
  assert.equal(find(scan(repo({ 'a.js': plus })), 'TOKEN_NO_EXPIRING_PARAM').length, 1);
  // another vendor's /oauth/access_token in a file with no /admin base is not Shopify's
  assert.equal(scan(repo({ 'a.js': 'fetch("https://github.com/login/oauth/access_token", { body: JSON.stringify({ client_secret: S, code }) });\nconst admin = 1;\n' })).findings.length, 0);
});

test('0.7 #13 code after // inside a nested template literal on one line is still code', () => {
  const src = 'export function f(host, row) {\n  const url = `${host ? `https://${host}` : `https://${row.shop}`}/admin/api/2026-10/graphql.json`; const headers = { \'X-Shopify-Access-Token\': row.access_token };\n  return fetch(url, { headers });\n}\n';
  const r = scan(repo({ 'a.js': src }));
  assert.equal(find(r, 'TOKEN_RAW_SESSION_USE').length, 1);
  const split = src.replace('; const headers', ';\n  const headers');
  assert.equal(find(scan(repo({ 'a.js': split })), 'TOKEN_RAW_SESSION_USE').length, 1);
  // a real comment after a template, and `//` in a plain template string, behave as before
  assert.equal(stripComments('const a = `x${y ? `https://${z}` : 1}` // hidden: expiring=1\nconst b = 2', 'a.js').includes('hidden'), false);
  assert.ok(stripComments('const a = `${x}//y`; keep(1)', 'a.js').includes('keep(1)'));
  assert.ok(stripComments('const a = `${ `${ `//` }` }`; keep(2)', 'a.js').includes('keep(2)'));
});

test('0.7 #14 [network_access] text inside a """ string is not a declaration; a go-shopify label comes from the import', () => {
  const ext = { 'extensions/t/shopify.extension.toml': 'name = "t"\ntype = "theme"\n' };
  const inStr = scan(repo({ ...ext, 'shopify.app.toml': 'description = """\n[network_access]\nallowed_sources = []\n"""\n' }));
  assert.equal(find(inStr, 'NETWORK_ACCESS_MISSING').length, 1);
  const inStr2 = scan(repo({ ...ext, 'shopify.app.toml': "client_id = \"x\"\nnotes = '''\nnetwork_access.allowed_sources = []\n'''\n" }));
  assert.equal(find(inStr2, 'NETWORK_ACCESS_MISSING').length, 1);
  // after the string, a real table counts
  const real = scan(repo({ ...ext, 'shopify.app.toml': 'description = """\n[network_access]\n"""\n\n[network_access]\nallowed_sources = ["""https://api.example.com"""]\n' }));
  assert.equal(find(real, 'NETWORK_ACCESS_MISSING').length, 0);
  assert.equal(find(real, 'NETWORK_ACCESS_OK').length, 1);
  // a """ entry inside the real array still parses
  assert.equal(find(scan(repo({ ...ext, 'shopify.app.toml': '[network_access]\nallowed_sources = ["""http://x.example.com"""]\n' })), 'NETWORK_ACCESS_ENTRY').length, 1);
});

test('0.7 #15 wording: the library-minimum message says "necessary, not proven sufficient"; the extension-only message cites the Shopify CLI 5.0.0 changelog', () => {
  const old = scan(repo({ 'package.json': pkgJson({ '@shopify/shopify-app-remix': '^4.1.0' }), 'app/shopify.server.ts': RMX_OK }));
  const m = find(old, 'TOKEN_REMIX_LIB_OLD')[0].message;
  assert.match(m, /necessary, but not proven sufficient for the invalid_grant/);
  assert.doesNotMatch(m, /fixes it/);
  const ext = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'extensions/t/shopify.extension.toml': 'type = "theme"\n[extensions.capabilities.network_access]\nallowed_sources = ["https://api.example.com"]\n' }));
  const e = find(ext, 'NETWORK_ACCESS_EXTENSION_ONLY')[0];
  assert.match(e.message, /5\.0\.0 changelog \(packages\/app\/CHANGELOG\.md, entry 5d5d91c\)/);
  assert.match(e.message, /not verified/);
  assert.equal(e.severity, 'medium');
  assert.match(fs.readFileSync(path.join(SCANNER_DIR, 'README.md'), 'utf8'), /not proven sufficient/);
});

test('0.7 #16 perf: a 400k-dot value after expiring is linear', () => {
  for (const n of [100_000, 400_000, 900_000]) {
    const { ms } = timed(() => scan(repo({ 'oauth.js': 'const body = { client_secret: s, expiring: ' + '.'.repeat(n) + 'x }\n' })));
    assert.ok(ms < 500, `${n} dots took ${ms} ms`);
  }
  for (const unit of ['!', ':', '.:!']) {
    const { ms } = timed(() => scan(repo({ 'oauth.js': 'expiring=' + unit.repeat(Math.floor(900_000 / unit.length)) + 'x' })));
    assert.ok(ms < 500, `${unit} took ${ms} ms`);
  }
});

test('0.7 #17 perf: pnpm importers are indexed once per lockfile, not re-walked per app', () => {
  const SRV = lines("import { shopifyApp } from '@shopify/shopify-app-remix/server';", 'shopifyApp({ future: { expiringOfflineAccessTokens: true } });');
  const files = { 'package.json': '{"name":"root"}' };
  const apps = 300;
  for (let i = 0; i < apps; i++) {
    files[`apps/a${i}/shopify.server.js`] = SRV;
    files[`apps/a${i}/package.json`] = JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': '^6.0.0', '@shopify/shopify-app-react-router': '^4.0.0' } });
  }
  const lock = ['lockfileVersion: 9.0', '', 'importers:'];
  for (let i = 0; i < 12000; i++) lock.push(`  filler/x${i}:`, '    dependencies:', '      foo:', '        specifier: 1.0.0', '        version: 1.0.0');
  for (let i = 0; i < apps; i++) lock.push(`  apps/a${i}:`, '    dependencies:', "      '@shopify/shopify-app-remix':", '        specifier: ^6.0.0', '        version: 6.0.4');
  lock.push('', 'packages:', '');
  files['pnpm-lock.yaml'] = lock.join('\n');
  const dir = repo(files);
  const { ms, v } = timed(() => scan(dir));
  assert.equal(find(v, 'TOKEN_REMIX_LIB_OLD').length, apps); // the per-importer lookup still works
  assert.match(find(v, 'TOKEN_REMIX_LIB_OLD')[0].message, /locked at 6\.0\.4 in pnpm-lock\.yaml/);
  assert.ok(ms < 3000, `${ms} ms`);
});

test('0.7 #18 perf: long identifiers before the endpoint (audience-like words) are linear', () => {
  const line = 'audience'.repeat(37) + "'admin/oauth/access_token'\n";
  const body = line.repeat(400);
  const { ms } = timed(() => { for (let i = 0; i < 8; i++) scan(repo({ [`f${i}.js`]: body })); });
  assert.ok(ms < 2500, `${ms} ms for 8 files of ${body.length} bytes`);
  const { ms: ms2 } = timed(() => scan(repo({ 'a.js': ('_AUDIENCE_'.repeat(30) + ' = "').repeat(3000) + 'admin/oauth/access_token' })));
  assert.ok(ms2 < 1000, `${ms2} ms`);
  // the audience rule itself still works
  assert.equal(scan(repo({ 'a.js': 'const claims = { aud: `https://${shop}/admin/oauth/access_token`, MY_AUDIENCE: "admin/oauth/access_token" };' })).findings.length, 0);
});

test('0.7 perf: new and changed regexes with a repeated unit plus a trailing trigger stay under 1 s per 1 MB file', () => {
  const KB = 1000 * 1000 - 20_000;
  const rep = (unit, tail = '') => unit.repeat(Math.floor(KB / unit.length)) + tail;
  const cases = [
    ['a.js', rep('${', ' `` // x')], ['a.js', rep('`${', '`')], ['a.js', rep('`${a ? `b` : `c`}`;', ' x // y')],
    ['a.js', rep('const TOKEN_PATH = "/admin/oauth/access_token";\n')], ['a.js', rep('url.includes("/admin/oauth/access_token");')],
    ['a.js', rep('fetch(u, { ...A, **B, Object.assign({}, X, ', ' expiring: 1 })')], ['a.py', rep('x = {**A, **B} if ', ' expiring: 1')],
    ['a.js', rep('if (x) {\n', "  body.expiring = '1'")], ['a.js', rep('  if (a) {\n    ', 'expiring: 1\n')], ['a.py', rep('    ', 'expiring: 1')],
    ['a.js', rep('ScriptTag.create', '')], ['a.js', rep('"ScriptTag.create ', '')], ['a.js', rep(' flag any ScriptTag.save()\n')],
    ['a.js', rep('mutation ', 'x {')], ['a.js', rep('mutation x(', '')], ['a.graphql', rep('type Mutation ', '{')], ['a.js', rep('mutation (', 'scriptTagCreate')],
    ['shopify.app.toml', rep('x = """\n', '[network_access]')], ['shopify.app.toml', rep('"""', '[network_access]')], ['shopify.app.toml', rep("'''\n[network_access]\n")],
    ['shopify.app.toml', rep('[network_access]\nallowed_sources = ["""a"""]\n')],
    ['a.py', rep('"%s/oauth/access_token" % x\n/admin"')], ['a.js', rep('"/admin" + "/oauth/access_token"; ')],
    ['a.js', rep('prisma.session.findFirst(', '')], ['a.js', rep('X-Shopify-Access-Token ', '')], ['a.go', rep('import "go-shopify" .GetAccessToken(')],
    ['a.php', rep('OAuth::callback(', '')], ['composer.json', rep('"kyon147/laravel-shopify": ', '')],
    ['a.js', rep('refresh_token ', 'grant_type')], ['.env', rep('SHOPIFY_EXPIRING_OFFLINE_TOKENS=', '')],
  ];
  for (const [f, content] of cases) {
    const dir = repo({ [f]: content, 'package.json': '{"name":"x","dependencies":{"@acme/a":"workspace:*"}}' });
    // the scanner reads each file twice; on some machines a runtime reads big repetitive files very slowly (Node 22 with a
    // real-time virus scanner: 3 s for 1 MB, with the 0.6 scanner too), so that I/O time is measured and left out
    const readMs = timed(() => fs.readFileSync(path.join(dir, f), 'utf8')).ms;
    const { ms } = timed(() => scan(dir));
    assert.ok(ms - 2 * readMs < 1000, `${f} ${JSON.stringify(content.slice(0, 40))} took ${ms} ms (${readMs} ms per read)`);
  }
});
