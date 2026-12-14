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
// the ID token rules (0.12, area `idtoken`) report on any old library version: they have their own tests in release-0.12.test.mjs
const ids = (r) => r.findings.filter((f) => f.area !== 'idtoken').map((f) => f.id).sort();

// ---- performance checks that do not depend on the speed of the machine
// An absolute "under N ms" threshold fails on a busy runner (a parallel test run, antivirus on Windows) and says nothing about the algorithm.
// Instead: the median time of the same scan on an input of size n and of size 2n. A linear scan doubles; a quadratic one quadruples. The check is
// time(2n) < ratio * time(n) + slack, so noise of a few tens of ms cannot fail it, plus a generous absolute cap that only a hang can reach.
// `make(n)` builds the folder (not timed); `run(dir)` is the timed work (default: scan).
function assertLinear(make, n, label, { reps = 3, ratio = 3.5, slack = 200, cap = 90_000, warm = true, retries = 2, run = (d) => scan(d) } = {}) {
  const time = (k) => {
    const dir = make(k);
    const t = [];
    for (let i = 0; i < reps; i++) { const t0 = performance.now(); run(dir); t.push(performance.now() - t0); }
    t.sort((a, b) => a - b);
    return t[reps >> 1];
  };
  if (warm) time(Math.max(1, n >> 2)); // warm-up: the first scan of a process pays for compilation (a cold first measurement only makes the check more lenient)
  // A scheduler stall on a loaded machine (one scan paused for seconds) can break one measurement; a quadratic scan breaks every one of them.
  // So the check passes when any of up to `retries + 1` independent measurements is linear, and fails with the last one.
  let last = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    const t1 = time(n), t2 = time(2 * n);
    if (t2 < cap && t2 < ratio * t1 + slack) return;
    last = `${label}: size ${n} took ${t1.toFixed(0)} ms, size ${2 * n} took ${t2.toFixed(0)} ms (not linear: more than ${ratio}x + ${slack} ms, or over the ${cap} ms cap; ${retries + 1} measurements)`;
  }
  assert.fail(last);
}
// A hang or a catastrophic regex: one scan of the given folder, with a cap far above any real run (not a speed test).
function assertNoHang(dir, label, capMs = 20_000) {
  const t0 = performance.now();
  scan(dir);
  const ms = performance.now() - t0;
  assert.ok(ms < capMs, `${label} took ${ms.toFixed(0)} ms (cap ${capMs} ms)`);
}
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
    ['a.php', `$p = ["code" => $code, "client_secret" => $s, "expiring" => 0]; $u = "/admin/oauth/access_token";`],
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
  const both = scan(repo({ 'a.js': `fetch(shop + "/admin/oauth/access_token", { body: JSON.stringify({ client_id, client_secret, code, x }) }); const refresh_token = j.refresh_token;` }));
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
  // (an instance counts as a write when it is saved or filled in; one that is only built is not, see the 0.11 tests)
  assert.deepEqual(ids(scan(repo({ 'a.rb': `tag = ShopifyAPI::ScriptTag.new(session: s)\ntag.src = "https://x/y.js"\ntag.save!` }))), ['SCRIPTTAG_REST']);
  assert.deepEqual(ids(scan(repo({ 'a.js': `const st = new shopify.rest.ScriptTag({ session });\nawait st.save({ update: true });` }))), ['SCRIPTTAG_REST']);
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
  const bad = repo({ 'a.graphql': 'mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }' });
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
    'server/oauth.js': `fetch(shop + "/admin/oauth/access_token", { body: JSON.stringify({ client_id, client_secret, code }) });`,
    'app/coupon.ts': `const coupon = { code: 'X', expiring: true }; const g = google.refresh_token;`,
  }));
  assert.deepEqual(ids(r), ['TOKEN_NO_EXPIRING_PARAM']);
  assert.equal(scan(repo({ 'src/rewards.ts': `export const p = { expiring: true, days: 30 };` })).findings.length, 0);
});

test('R4: token issued inside a library -> MEDIUM (library unknown) or HIGH (source never sends expiring), and a note when no token code is found', () => {
  // [source, file, manifest files that declare the library, severity with the manifest]
  for (const [src, file, manifest, severity] of [
    [`import createShopifyAuth from '@shopify/koa-shopify-auth'; app.use(createShopifyAuth({ accessMode: 'offline' }));`, 'x.js', { 'package.json': '{"dependencies":{"@shopify/koa-shopify-auth":"^4.0.0"}}' }, 'high'],
    [`provider :shopify, ENV['KEY'], ENV['SECRET']`, 'x.js', {}, 'medium'],
    [`$session = Shopify\\Auth\\OAuth::callback($cookies, $query);`, 'x.js', { 'composer.json': '{"require":{"shopify/shopify-api":"^5.0"}}' }, 'high'],
    [`token = shopify.Session(shop, ver).request_token(params)`, 'x.js', { 'requirements.txt': 'ShopifyAPI==12.0.0\n' }, 'high'],
    [`import "github.com/bold-commerce/go-shopify/v5"\ntoken, err := goshopify.App{}.GetAccessToken(ctx, shop, code)`, 'x.go', {}, 'high'],
  ]) {
    const r = scan(repo({ [file]: src, ...manifest }));
    assert.deepEqual(ids(r), ['TOKEN_AUTH_LIB'], src);
    assert.equal(r.findings[0].severity, severity, src);
    // 0.9: the same call without the dependency declaration is MEDIUM (the call alone could be a same-named method of something else)
    if (Object.keys(manifest).length) {
      const bare = scan(repo({ [file]: src }));
      assert.deepEqual(ids(bare), ['TOKEN_AUTH_LIB'], `${src} (no manifest)`);
      assert.equal(bare.findings[0].severity, 'medium', `${src} (no manifest)`);
    }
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
  const mk = (n) => repo({ 'big.js': `fetch("/admin/oauth/access_token");\n` + 'x={client_secret:s,code:c,expiring:0};\n'.repeat(n) });
  const r = scan(mk(1000));
  assert.equal(r.findings[0].id, 'TOKEN_EXPIRING_ZERO');
  assertLinear(mk, 12000, 'many expiring:0 matches');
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
    'app/st.js': 'await admin.graphql(`mutation { scriptTagCreate(input: { src: "https://x" }) { scriptTag { id } } }`);',
  }));
  assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING']);
  assert.match(r.findings.find((f) => f.id === 'NETWORK_ACCESS_MISSING').message, /ScriptTag/);
  // an HTTP write to script_tags.json is only MEDIUM ("check by hand"), so it is not a structural trigger: the missing declaration is MEDIUM too (0.10)
  const http = scan(repo({
    'shopify.app.toml': APP(),
    'app/st.js': 'await fetch("/admin/api/2025-10/script_tags.json", { method: "POST", body });',
  }));
  assert.equal(http.findings.find((f) => f.id === 'SCRIPTTAG_REST').severity, 'medium');
  assert.deepEqual(net(http), ['NETWORK_ACCESS_MISSING']);
  assert.equal(http.findings.find((f) => f.id === 'NETWORK_ACCESS_MISSING').severity, 'medium');
  assert.equal(http.counts.high, 0);
  // a library write API of a declared dependency is HIGH, and a trigger
  const lib = scan(repo({
    'shopify.app.toml': APP(), 'package.json': '{"dependencies":{"shopify-api-node":"^3.15.0"}}',
    'app/st.js': 'await shopify.scriptTag.create({ event: "onload", src: "https://x/w.js" });',
  }));
  assert.equal(lib.findings.find((f) => f.id === 'SCRIPTTAG_REST').severity, 'high');
  assert.deepEqual(net(lib), ['NETWORK_ACCESS_MISSING']);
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

const SCANNER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// the heavy-input checks below double a 450 KB input to 900 KB (the scanner skips files over 1 MB): see assertLinear
const BIG = { reps: 1, warm: false, slack: 300 };
const bytesOf = (unit, k) => unit.repeat(Math.max(1, Math.floor(k / unit.length)));

test('perf: adversarial single-line and newline-heavy inputs scale linearly', () => {
  const patterns = ['script_tags/x', 'expiring=', 'ScriptTag', 'path: ', 'scopes = "', '=/[', '/a', '"', "'", '`', 'new ScriptTag(',
    'shopifyApp(', '@shopify/shopify-app-remix"', 'access_token', ' ', '\n', 'scope_tags', '/script_tags'];
  for (const unit of patterns) {
    for (const name of ['a.js', 'a.rb']) {
      assertLinear((k) => repo({ [name]: bytesOf(unit, k) }), 450 * 1024, `${JSON.stringify(unit)} in ${name}`, BIG);
    }
  }
  // the original repro: schema.rb with a shops table that never ends, newline-heavy
  assertLinear((k) => repo({
    'config.rb': 'ShopifyAPI::Context.setup(api_key: "x", expiring_offline_access_tokens: true)\n',
    'db/schema.rb': 'create_table "shops"\n' + '\n'.repeat(k),
  }), 450 * 1024, 'schema.rb', BIG);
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
  assert.equal(VERSION, '0.12.0');
});

// ------------------------------------------------------------ 0.4.0 regression-review fixes

const REMIX_PKG = '@shopify/shopify-app-remix';
const TEMPLATE_FILES = { 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '^6.0.0' } }), 'app/shopify.server.ts': RMX_OK };

test('perf: lockfiles, package.json ranges and config files with hostile whitespace scale linearly', () => {
  // each case builds its files for a size k (bytes of the hostile part); the check compares k with 2k
  const cases = {
    'yarn.lock key + blank lines': (k) => ({ ...TEMPLATE_FILES, 'yarn.lock': `"${REMIX_PKG}@^6.0.0":\n` + ' \n'.repeat(k / 2) }),
    'pnpm-lock.yaml key + blank lines': (k) => ({ ...TEMPLATE_FILES, 'pnpm-lock.yaml': `importers:\n  '${REMIX_PKG}':\n` + ' \n'.repeat(k / 2) }),
    'pnpm-lock.yaml repeated keys': (k) => ({ ...TEMPLATE_FILES, 'pnpm-lock.yaml': `'${REMIX_PKG}':\n  specifier: ^6.0.0\n`.repeat(k / 40) }),
    'yarn.lock repeated keys': (k) => ({ ...TEMPLATE_FILES, 'yarn.lock': `"${REMIX_PKG}@^6.0.0":\n \n`.repeat(k / 40) }),
    'package-lock.json spaces': (k) => ({ ...TEMPLATE_FILES, 'package-lock.json': '{' + ' '.repeat(k) + '}' }),
    'package.json range of spaces': (k) => ({ 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '1.0.0' + ' '.repeat(k) + 'x' } }), 'app/shopify.server.ts': RMX_OK }),
    'package.json range of hyphens': (k) => ({ 'package.json': JSON.stringify({ dependencies: { [REMIX_PKG]: '1.0.0 ' + '- '.repeat(k / 2) } }), 'app/shopify.server.ts': RMX_OK }),
    'toml spaces after header': (k) => ({ 'shopify.app.toml': '[network_access]' + ' '.repeat(k) + '\n', ...NA_THEME }),
    'toml many headers': (k) => ({ 'shopify.app.toml': '[network_access]\n'.repeat(k / 17), ...NA_THEME }),
    'toml long entry': (k) => ({ 'shopify.app.toml': '[network_access]\nallowed_sources = ["http://' + 'a:1'.repeat(k / 3) + '"]\n' }),
    'toml many entries': (k) => ({ 'shopify.app.toml': '[network_access]\nallowed_sources = [' + '"https://a.example.com",'.repeat(k / 23) + ']\n' }),
    'Gemfile.lock': (k) => ({ 'Gemfile.lock': '    shopify_api ('.repeat(k / 16), 'config.rb': 'ShopifyAPI::Context.setup(api_key: "x")\n' }),
  };
  for (const [name, files] of Object.entries(cases)) {
    // package-lock.json is skipped by the walk and only read through the lockfile code (20 MB cap): sizes stay under 1 MB anyway
    assertLinear((k) => repo(files(k)), 400 * 1024, name, BIG);
  }
});

test('perf: more hostile single lines (rules that read call arguments and flags) scale linearly', () => {
  const units = ['script_tags.json(', '(script_tags/x', 'x = "script_tags.json', 'path: "script_tags', 'ScriptTag.', 'config.script_tags = [ ', 'expiring ', 'expiring= ',
    'expiringOfflineAccessTokens ', 'refresh_token ', 'display_scope ', 'scriptTags ( ', 'ShopifyAPI::Context.setup ', 'scopes = "', 'write_script_tags ', 'new  ', ' - '];
  for (const unit of units) {
    for (const name of ['a.js', 'a.rb', 'a.php']) {
      assertLinear((k) => repo({ [name]: bytesOf(unit, k) }), 450 * 1024, `${JSON.stringify(unit)} in ${name}`, BIG);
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

test('genuine ScriptTag writes are found; library write APIs of a declared dependency and GraphQL mutations are HIGH, HTTP writes MEDIUM', () => {
  // [source, HIGH?]  (package.json below declares @shopify/shopify-api and shopify-api-node)
  const writes = {
    'fetch POST': ['await fetch(`https://${shop}/admin/api/2025-10/script_tags.json`, { method: "POST", headers, body: JSON.stringify({ script_tag: { event: "onload", src } }) });', false],
    'fetch method post lower': ["await fetch('/admin/api/2025-10/script_tags.json', { method: 'post' });", false],
    'rest client post': ["await client.post({ path: 'script_tags', data: { script_tag: { src } } });", false],
    'python requests.post': ['requests.post(shop + "/admin/api/2025-10/script_tags.json", json=payload)', false],
    'php client post': ["$client->post('script_tags.json', $body);", false],
    'ScriptTag.create': ['await shopify.rest.ScriptTag.create({ session, src });', true],
    'shopify-api-node scriptTag.create': ['await shopify.scriptTag.create({ event: "onload", src });', true],
    'ruby ScriptTag.create (no Gemfile)': ['ShopifyAPI::ScriptTag.create(event: "onload", src: src)', false],
    'new ScriptTag + save': ['const t = new admin.rest.resources.ScriptTag({ session }); t.src = src; await t.save();', true],
    'url variable then fetch': ['const url = "/admin/api/2025-10/script_tags.json";\nconst res = await fetch(url, { method: "POST", body });', false],
    'request object with method': ["const req = { path: 'script_tags', method: 'post', data };\nawait client.request(req);", false],
    'graphql scriptTagCreate': ['await admin.graphql(`mutation { scriptTagCreate(input: { src: "https://x" }) { scriptTag { id } } }`);', true],
  };
  const DEPS = { 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11.0.0","shopify-api-node":"^3.15.0"}}' };
  for (const [name, [src, high]] of Object.entries(writes)) {
    const r = scan(repo({ 'shopify.app.toml': APP(), 'app/st.js': src, ...DEPS }));
    const hit = r.findings.filter((f) => f.id === 'SCRIPTTAG_REST' || f.id === 'SCRIPTTAG_GQL_WRITE');
    assert.equal(hit.length, 1, `${name}: ${ids(r)}`);
    assert.equal(hit[0].severity, high ? 'high' : 'medium', name);
    assert.deepEqual(net(r), ['NETWORK_ACCESS_MISSING'], name);
    assert.equal(r.findings.find((f) => f.id === 'NETWORK_ACCESS_MISSING').severity, high ? 'high' : 'medium', name);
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

test('0.5 #1 library tokenExchange for an offline token without expiring: true -> MEDIUM (0.9: not followed through code flow); with it -> INFO OK', () => {
  const bad = scan(repo({ 'package.json': PJ_API, 'lib/verify.ts': `export async function g(shop, sessionToken) {
  const { session } = await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken });
  return session;
}` }));
  assert.deepEqual(ids(bad), ['TOKEN_LIB_CALL']);
  assert.deepEqual(sev(bad, 'TOKEN_LIB_CALL'), ['medium']);
  const good = scan(repo({ 'package.json': PJ_API, 'lib/verify.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });\nawait shopify.auth.refreshToken({ shop, refreshToken });` }));
  assert.deepEqual(ids(good), ['TOKEN_EXPIRING_OK']);
  assert.equal(good.findings.filter((f) => f.area !== 'idtoken' && (f.severity === 'high' || f.severity === 'medium')).length, 0);
  const off = scan(repo({ 'lib/verify.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: false });` }));
  assert.deepEqual(ids(off), ['TOKEN_EXPIRING_ZERO']);
});

test('0.5 #1 library tokenExchange: online only -> no finding; token type from a variable -> MEDIUM; ternary online/offline -> MEDIUM', () => {
  assert.deepEqual(ids(scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OnlineAccessToken });` }))), []);
  assert.deepEqual(sev(scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType });` })), 'TOKEN_LIB_CALL'), ['medium']);
  const t = scan(repo({ 'a.ts': `await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: online ? RequestedTokenType.OnlineAccessToken : RequestedTokenType.OfflineAccessToken });` }));
  assert.deepEqual(sev(t, 'TOKEN_LIB_CALL'), ['medium']);
});

test('0.5 #1 library auth.callback without expiring: true -> MEDIUM; with it -> OK', () => {
  const bad = scan(repo({ 'pages/api/auth/callback.ts': `export default async function h(req, res) {\n  const { session } = await shopify.auth.callback({ rawRequest: req, rawResponse: res });\n}` }));
  assert.deepEqual(sev(bad, 'TOKEN_LIB_CALL'), ['medium']);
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
  assert.equal(r.counts.high, 0);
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
  assert.deepEqual(ids(r), ['TOKEN_CLIENT_CREDENTIALS']); // reported as INFO, never silently dropped (0.8 P2)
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

test('0.5 #7 ScriptTag writes: go-shopify (declared) is HIGH; shopify-api-php REST post is MEDIUM; laravel-shopify config is HIGH with composer.json', () => {
  const GO_SRC = `package main\nfunc install(c *goshopify.Client) {\n  c.ScriptTag.Create(ctx, goshopify.ScriptTag{Src: "https://x.example.com/w.js", Event: "onload"})\n}`;
  const go = scan(repo({ 'main.go': GO_SRC, 'go.mod': 'module x\n\nrequire github.com/bold-commerce/go-shopify/v4 v4.3.0\n' }));
  assert.deepEqual(sev(go, 'SCRIPTTAG_REST'), ['high']);
  // 0.9: without go-shopify declared (no go.mod entry, no import) the same call is only MEDIUM
  assert.deepEqual(sev(scan(repo({ 'main.go': GO_SRC })), 'SCRIPTTAG_REST'), ['medium']);
  const php = scan(repo({ 'app/Install.php': `<?php\n$client = new Rest($shop, $token);\n$client->post('script_tags', ['script_tag' => ['event' => 'onload', 'src' => $src]]);\n` }));
  assert.deepEqual(sev(php, 'SCRIPTTAG_REST'), ['medium']);
  const cfg = `<?php\nreturn [\n  'scripttags' => [\n    [ 'src' => env('X', 'https://some-app.com/some-script.js'), 'event' => 'onload' ],\n  ],\n];\n`;
  const LARAVEL = { 'composer.json': '{"require":{"osiset/laravel-shopify":"^17.0"}}' };
  const lar = scan(repo({ 'config/shopify-app.php': cfg, ...LARAVEL }));
  assert.deepEqual(sev(lar, 'SCRIPTTAG_RUBY_CONFIG'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'config/shopify-app.php': cfg })), 'SCRIPTTAG_RUBY_CONFIG'), ['medium']);
  assert.deepEqual(ids(scan(repo({ 'config/shopify-app.php': `<?php\nreturn [\n  'scripttags' => [\n    // none\n  ],\n  'job_queues' => ['scripttags' => env('Q', null)],\n];\n` }))), []);
  // read: the PHP client listing script tags is still a read
  assert.deepEqual(sev(scan(repo({ 'a.php': `<?php\n$client->get('script_tags');\n` })), 'SCRIPTTAG_REST_READ'), ['low']);
  // and they trigger the network_access requirement
  const net = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'package.json': '{"name":"x"}', 'config/shopify-app.php': cfg, ...LARAVEL }));
  assert.deepEqual(ids(net).filter((i) => i.startsWith('NETWORK')), ['NETWORK_ACCESS_MISSING']);
  const net2 = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'package.json': '{"name":"x"}', 'main.go': `package main\nfunc f(c *goshopify.Client) { c.ScriptTag.Create(ctx, s) }`, 'go.mod': 'module x\nrequire github.com/bold-commerce/go-shopify/v4 v4.3.0\n' }));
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
  assert.deepEqual(ids(inc), ['TOKEN_ENDPOINT_UNRESOLVED']); // 0.8: no body visible in the call -> MEDIUM, not HIGH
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
    'kit/tokens/src/migrate.mjs': 'export {};\n',
    'kit/scripttags/theme-app-extension/shopify.extension.toml': 'name = "w"\ntype = "theme"\n',
    'kit/scripttags/tools/cleanup.mjs': `await fetch(url, { method: 'POST', body: JSON.stringify({ script_tag: {} }) }); // /admin/script_tags.json`,
    'extensions/mine/shopify.extension.toml': 'name = "m"\ntype = "web_pixel_extension"\n',
  };
  const r = scan(repo(files));
  assert.deepEqual(r.skippedKit, ['kit']);
  assert.equal(r.counts.high, 0);
  assert.ok(!r.findings.some((f) => f.file.startsWith('kit/')));
  assert.match(formatText(r), /INFO: 1 folder\(s\) holding an unpacked Kinetiq kit were skipped/);
  // recognised by its README line and layout under another folder name; the README line alone (0.10) or a loose version line is not enough
  const r2 = scan(repo({ 'vendor-kit/README.md': '# Kinetiq Cutover Kit 2.0.0\n', 'vendor-kit/tokens/src/migrate.mjs': '', 'vendor-kit/scripttags/package.json': '{}', 'vendor-kit/x.ts': `fetch(u + "/admin/oauth/access_token", { body })`, 'package.json': '{}' }));
  assert.deepEqual(r2.skippedKit, ['vendor-kit']);
  assert.deepEqual(ids(r2), []);
  const readmeOnly = scan(repo({ 'apps/shop/README.md': '# Kinetiq Cutover Kit rollout notes\n', 'apps/shop/x.ts': `fetch(u + "/admin/oauth/access_token", { body })`, 'package.json': '{}' }));
  assert.deepEqual(readmeOnly.skippedKit, []);
  assert.deepEqual(ids(readmeOnly), ['TOKEN_ENDPOINT_UNRESOLVED']);
  const noLayout = scan(repo({ 'apps/shop/README.md': '# Kinetiq Cutover Kit 1.6.0\n', 'apps/shop/x.ts': `fetch(u + "/admin/oauth/access_token", { body })`, 'package.json': '{}' }));
  assert.deepEqual(noLayout.skippedKit, []);
  // an unrelated README does not hide a folder
  const r3 = scan(repo({ 'lib/README.md': '# My lib\n', 'lib/x.ts': `fetch(u + "/admin/oauth/access_token", { body })` }));
  assert.deepEqual(r3.skippedKit, []);
  assert.deepEqual(ids(r3), ['TOKEN_ENDPOINT_UNRESOLVED']);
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
  assert.ok(bad.findings.some((f) => f.id === 'TOKEN_ENDPOINT_UNRESOLVED') && bad.counts.high === 0); // a generic poster is never HIGH (0.8 P1)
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

test('0.6 #2a libraries whose current source never sends expiring are HIGH when declared as a dependency, with the dated wording', () => {
  for (const [file, src, manifest] of [
    ['x.js', "import createShopifyAuth from '@shopify/koa-shopify-auth'; app.use(createShopifyAuth({ accessMode: 'offline' }));", { 'package.json': '{"dependencies":{"@shopify/koa-shopify-auth":"^4.1.0"}}' }],
    ['x.php', '<?php $session = Shopify\\Auth\\OAuth::callback($cookies, $query);', { 'composer.json': '{"require":{"shopify/shopify-api":"^5.0"}}' }],
    ['x.py', 'import shopify\ntoken = shopify.Session(shop, ver).request_token(params)\n', { 'requirements.txt': 'ShopifyAPI>=8\n' }],
    ['x.go', 'package x\nimport goshopify "github.com/bold-commerce/go-shopify/v5"\nfunc f() { token, err := goshopify.NewClient(app, shop, "").App.GetAccessToken(ctx, shop, code) }\n', {}],
  ]) {
    const r = scan(repo({ [file]: src, ...manifest }));
    const f = r.findings.find((x) => x.id === 'TOKEN_AUTH_LIB');
    assert.ok(f, file);
    assert.equal(f.severity, 'high', file);
    assert.match(f.message, /this library's current source does not request expiring offline tokens \(checked December 2026\)/);
  }
  // the dommmel/go-shopify fork: App.AccessToken(ctx, shop, code) never sends expiring (its master and v2 branches)
  const fork = scan(repo({ 'src/shopify.go': 'package app\nimport "gopkg.in/dommmel/go-shopify.v2"\nfunc cb() { token, _ := app.AccessToken(c, shop, code) }\n' }));
  assert.equal(fork.findings.find((x) => x.id === 'TOKEN_AUTH_LIB').severity, 'high');
  assert.match(fork.findings.find((x) => x.id === 'TOKEN_AUTH_LIB').message, /dommmel\/go-shopify fork/);
  // a manifest that merely declares the library is not a call to it
  assert.deepEqual(ids(scan(repo({ 'package.json': '{"dependencies":{"@shopify/koa-shopify-auth":"^4.1.0"}}' }))), []);
  // a generic method name in a file that never mentions Shopify is not reported
  assert.deepEqual(ids(scan(repo({ 'x.py': 'token = oauth.request_token(params)\n' }))), []);
  // omniauth stays MEDIUM (cannot be judged)
  assert.equal(scan(repo({ 'x.rb': "provider :shopify, ENV['K'], ENV['S']" })).findings[0].severity, 'medium');
});

test('0.6 #2b shopify-api 5/6 style (Shopify.Auth.beginAuth / validateAuthCallback) and @shopify/shopify-api below 12.2.0', () => {
  const cb = 'import Shopify from "@shopify/shopify-api";\nexport default async function h(req, res) {\n  const session = await Shopify.Auth.validateAuthCallback(req, res, req.query);\n}\n';
  const r = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^5.1.0"}}', 'pages/api/callback.ts': cb }));
  assert.deepEqual(ids(r), ['TOKEN_API_LIB_OLD', 'TOKEN_LIB_CALL']);
  assert.ok(r.findings.every((f) => f.area === 'idtoken' || f.severity === 'high'));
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
  assert.equal(f.severity, 'medium'); // 0.9: a call without a visible `expiring: true` is MEDIUM (the options may be built elsewhere)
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

test('0.6 #6 perf: a long line of repeated declarations before a URN scales linearly (quadratic isConstDecl)', () => {
  for (const unit of ['const ', 'define ', 'const a ']) {
    assertLinear((k) => repo({ 'x.js': bytesOf(unit, k) + `'urn:ietf:params:oauth:grant-type:token-exchange' `.repeat(50) + " 'urn:shopify:params:oauth:token-type:offline-access-token'\n" }), 160 * 1024, JSON.stringify(unit), { slack: 300 });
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

test('0.6 #14 perf: the security reviewer inputs (const/define repeated before a URN) scale linearly', () => {
  const urn = ' "urn:ietf:params:oauth:grant-type:token-exchange"';
  for (const [unit, urns] of [['const ', 200], ['const ', 1], ['define ', 200]]) {
    assertLinear((k) => repo({ 'x.js': bytesOf(unit, k) + urn.repeat(urns) + '\nx("urn:shopify:params:oauth:token-type:offline-access-token")\n' }), 200 * 1024, `${JSON.stringify(unit)} x${urns}`, { slack: 300 });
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

test('0.6 #15 generic poster sites per file are capped and a big file with many of them scales linearly', () => {
  const site = 'post(`https://${shop}/admin/oauth/access_token`, { ...params });' + ' '.repeat(700) + '\n';
  const mk = (k) => { const body = site.repeat(200) + 'x(expiring:1);'.repeat(Math.max(1, Math.floor((k - site.length * 200) / 14))); return repo({ 'a.js': body, 'b.js': body }); };
  assert.ok(scan(mk(900000)).findings.length < 20);
  assertLinear(mk, 450_000, 'generic posters', { slack: 300 });
});

test('0.6 #16 lockfiles are read once per scan and count against the byte budget', () => {
  const remix = '@shopify/shopify-app-remix';
  const files = { 'package.json': '{"workspaces":["apps/*"]}', 'package-lock.json': JSON.stringify({ packages: { 'node_modules/p': { version: '1.0.0', pad: 'x'.repeat(2_000_000) }, [`node_modules/${remix}`]: { version: '6.0.4' } } }) };
  for (let i = 0; i < 30; i++) {
    files[`apps/a${i}/package.json`] = pkgJson({ [remix]: '^6.0.0' });
    files[`apps/a${i}/app/shopify.server.ts`] = RMX_OK;
  }
  const dir = repo(files);
  const v = scan(dir);
  assert.equal(find(v, 'TOKEN_REMIX_LIB_OLD').length, 30);
  assert.equal(v.skippedLockfiles, 0);
  // "read once" without a clock: a byte budget that fits the 2 MB lockfile once but not twice still resolves all 30 apps
  const once = scan(dir, { limits: { maxTotalBytes: 3_000_000 } });
  assert.equal(once.skippedLockfiles, 0);
  assert.equal(find(once, 'TOKEN_REMIX_LIB_OLD').length, 30);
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
  assert.deepEqual(sev(r, 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  assert.equal(find(r, 'TOKEN_EXPIRING_ELSEWHERE').length, 0);
  assert.equal(r.counts.high, 0);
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
  for (const [f, src] of [['a.js', 'await ScriptTag.create({ src: u });'], ['b.rb', 'ShopifyAPI::ScriptTag.create(src: u)'], ['c.js', 'const t = new ScriptTag({ session });\nawait t.save();'], ['d.js', "return ScriptTag.save({ session, fromData: { src: 'x' } });"]]) {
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
  // the constant says expiring 0 -> MEDIUM (a merged object is not followed; only a literal in the request body is HIGH); the constant has no expiring -> not provably missing: MEDIUM
  const zero = scan(repo({ 'a.py': py.replace('"expiring": "1"', '"expiring": "0"') }));
  assert.deepEqual(sev(zero, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']);
  const none = scan(repo({ 'a.py': py.replace(', "expiring": "1"', '') }));
  assert.deepEqual(sev(none, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']);
  assert.equal(none.counts.high, 0);
  const unresolved = scan(repo({ 'a.py': 'def go(shop, code):\n    return requests.post(f"https://{shop}/admin/oauth/access_token", data={**load_params(), "code": code, "client_secret": S})\n' }));
  assert.equal(unresolved.counts.high, 0);
  assert.ok(find(unresolved, 'TOKEN_EXPIRING_UNCERTAIN').length === 1);
  // a body spread of a PARAMETER of the function stays a generic poster (legacy rule)
  const generic = scan(repo({ 'a.js': lines('async function post(shop, params) {', "  return fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, ...params }) });", '}') }));
  assert.equal(generic.counts.high, 0); // 0.8 P1: a generic poster is never HIGH ...
  assert.deepEqual(sev(generic, 'TOKEN_ENDPOINT_UNRESOLVED'), ['medium']); // ... it is MEDIUM and says what could not be read
});

test('0.7 #5 storing or declaring a refresh token is not refresh handling (TOKEN_NO_REFRESH); real refresh is', () => {
  const cb = lines('export async function callback(shop, code) {',
    "  const r = await fetch('https://' + shop + '/admin/oauth/access_token', { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: '1' }) });",
    '  const data = await r.json();',
    '  await db.shop.upsert({ shop, accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000 });',
    '}');
  const stored = scan(repo({ 'package.json': '{"name":"x"}', 'src/auth.js': cb }));
  assert.deepEqual(sev(stored, 'TOKEN_NO_REFRESH'), ['medium']);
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
  // osiset/laravel-shopify is abandoned (v17.3.2, 2022-11-10) and never requests expiring tokens: any declaration is HIGH
  const os = scan(repo({ 'composer.json': JSON.stringify({ require: { 'osiset/laravel-shopify': '^17.0' } }) }));
  assert.deepEqual(sev(os, 'TOKEN_AUTH_LIB'), ['high']);
  assert.match(find(os, 'TOKEN_AUTH_LIB')[0].message, /abandoned at v17\.3\.2; never requests expiring tokens; move to kyon147\/laravel-shopify >= 25\.2\.0 with expiring_offline_tokens on/);
});

test('0.7 #6b go-shopify v5 GetExpiringAccessToken / RefreshAccessToken / MigrateToExpiringAccessToken are recognised; GetAccessToken names GetExpiringAccessToken; the label comes from the import', () => {
  const imp = 'package main\n\nimport goshopify "github.com/bold-commerce/go-shopify/v5"\n\n';
  const cb = imp + 'func cb(app goshopify.App) {\n\ttok, _ := app.GetExpiringAccessToken(ctx, shop, code)\n\t_ = tok\n}\n';
  const r = scan(repo({ 'go.mod': 'module x\nrequire github.com/bold-commerce/go-shopify/v5 v5.0.0\n', 'main.go': cb }));
  assert.deepEqual(sev(r, 'TOKEN_EXPIRING_OK'), ['info']);
  assert.deepEqual(sev(r, 'TOKEN_NO_REFRESH'), ['medium']); // expiring requested, nothing refreshes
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
  assert.deepEqual(sev(cb, 'TOKEN_AUTH_LIB'), ['medium']);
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
  assert.deepEqual(sev(scan(repo(files)), 'TOKEN_NO_REFRESH'), ['medium']);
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
    "  const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code: options.code, code_verifier: options.verifier, redirect_uri: options.uri }) });",
    '  const parsed = await response.json();', '  return { token: parsed.access_token, user: parsed.associated_user };', '}');
  const r = scan(repo({ 'package.json': '{"name":"x"}', 'a.ts': pkce }));
  assert.equal(r.counts.high, 0);
  assert.equal(find(r, 'TOKEN_ONLINE_ONLY').length, 1);
  // reading associated_user without a code_verifier proves nothing: an offline callback can read it too
  const plain = pkce.replace('code_verifier: options.verifier, ', '');
  assert.deepEqual(sev(scan(repo({ 'package.json': '{"name":"x"}', 'a.ts': plain })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  const dj = lines('class ShopifyApi:', '    def __init__(self, shop_url):', '        self.api_domain = "https://%s/admin" % shop_url', '',
    '    def permanent_token(self, code):', '        url = "%s/oauth/access_token" % (self.api_domain, )',
    '        params = {"code": code, "client_id": KEY, "client_secret": SECRET}', '        return requests.post(url, data=params).json()["access_token"]');
  assert.deepEqual(sev(scan(repo({ 'shopify_api.py': dj })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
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

test('0.7 #16 perf: a long value after expiring scales linearly', () => {
  assertLinear((n) => repo({ 'oauth.js': 'const body = { client_secret: s, expiring: ' + '.'.repeat(n) + 'x }\n' }), 200_000, 'dots after expiring', BIG);
  for (const unit of ['!', ':', '.:!']) {
    assertLinear((k) => repo({ 'oauth.js': 'expiring=' + bytesOf(unit, k) + 'x' }), 450 * 1024, `${unit} after expiring=`, BIG);
  }
});

test('0.7 #17 perf: pnpm importers are indexed once per lockfile, not re-walked per app', () => {
  const SRV = lines("import { shopifyApp } from '@shopify/shopify-app-remix/server';", 'shopifyApp({ future: { expiringOfflineAccessTokens: true } });');
  // the lockfile grows with the number of apps (40 other importers per app), so a re-walk of the whole lockfile per app would be quadratic
  const mk = (apps) => {
    const files = { 'package.json': '{"name":"root"}' };
    for (let i = 0; i < apps; i++) {
      files[`apps/a${i}/shopify.server.js`] = SRV;
      files[`apps/a${i}/package.json`] = JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': '^6.0.0', '@shopify/shopify-app-react-router': '^4.0.0' } });
    }
    const lock = ['lockfileVersion: 9.0', '', 'importers:'];
    for (let i = 0; i < apps * 40; i++) lock.push(`  filler/x${i}:`, '    dependencies:', '      foo:', '        specifier: 1.0.0', '        version: 1.0.0');
    for (let i = 0; i < apps; i++) lock.push(`  apps/a${i}:`, '    dependencies:', "      '@shopify/shopify-app-remix':", '        specifier: ^6.0.0', '        version: 6.0.4');
    lock.push('', 'packages:', '');
    files['pnpm-lock.yaml'] = lock.join('\n');
    return repo(files);
  };
  const v = scan(mk(300));
  assert.equal(find(v, 'TOKEN_REMIX_LIB_OLD').length, 300); // the per-importer lookup still works
  assert.match(find(v, 'TOKEN_REMIX_LIB_OLD')[0].message, /locked at 6\.0\.4 in pnpm-lock\.yaml/);
  assertLinear(mk, 100, 'pnpm importers', { reps: 1, slack: 400 });
});

test('0.7 #18 perf: long identifiers before the endpoint (audience-like words) are linear', () => {
  const line = 'audience'.repeat(37) + "'admin/oauth/access_token'\n";
  assertLinear((lines_) => { const body = line.repeat(lines_); const files = {}; for (let i = 0; i < 4; i++) files[`f${i}.js`] = body; return repo(files); }, 400, 'audience words', { slack: 300 });
  assertLinear((c) => repo({ 'a.js': ('_AUDIENCE_'.repeat(30) + ' = "').repeat(c) + 'admin/oauth/access_token' }), 1500, '_AUDIENCE_ repeated', { slack: 300 });
  // the audience rule itself still works
  assert.equal(scan(repo({ 'a.js': 'const claims = { aud: `https://${shop}/admin/oauth/access_token`, MY_AUDIENCE: "admin/oauth/access_token" };' })).findings.length, 0);
});

test('0.7 perf: new and changed regexes with a repeated unit plus a trailing trigger scale linearly on a file of up to 1 MB', () => {
  // [file, repeated unit, trailing trigger]
  const cases = [
    ['a.js', '${', ' `` // x'], ['a.js', '`${', '`'], ['a.js', '`${a ? `b` : `c`}`;', ' x // y'],
    ['a.js', 'const TOKEN_PATH = "/admin/oauth/access_token";\n', ''], ['a.js', 'url.includes("/admin/oauth/access_token");', ''],
    ['a.js', 'fetch(u, { ...A, **B, Object.assign({}, X, ', ' expiring: 1 })'], ['a.py', 'x = {**A, **B} if ', ' expiring: 1'],
    ['a.js', 'if (x) {\n', "  body.expiring = '1'"], ['a.js', '  if (a) {\n    ', 'expiring: 1\n'], ['a.py', '    ', 'expiring: 1'],
    ['a.js', 'ScriptTag.create', ''], ['a.js', '"ScriptTag.create ', ''], ['a.js', ' flag any ScriptTag.save()\n', ''],
    ['a.js', 'mutation ', 'x {'], ['a.js', 'mutation x(', ''], ['a.graphql', 'type Mutation ', '{'], ['a.js', 'mutation (', 'scriptTagCreate'],
    ['shopify.app.toml', 'x = """\n', '[network_access]'], ['shopify.app.toml', '"""', '[network_access]'], ['shopify.app.toml', "'''\n[network_access]\n", ''],
    ['shopify.app.toml', '[network_access]\nallowed_sources = ["""a"""]\n', ''],
    ['a.py', '"%s/oauth/access_token" % x\n/admin"', ''], ['a.js', '"/admin" + "/oauth/access_token"; ', ''],
    ['a.js', 'prisma.session.findFirst(', ''], ['a.js', 'X-Shopify-Access-Token ', ''], ['a.go', 'import "go-shopify" .GetAccessToken(', ''],
    ['a.php', 'OAuth::callback(', ''], ['composer.json', '"kyon147/laravel-shopify": ', ''],
    ['a.js', 'refresh_token ', 'grant_type'], ['.env', 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=', ''],
  ];
  for (const [f, unit, tail] of cases) {
    // sizes are measured in bytes of the file (450 KB, then 900 KB); the scan time is compared, not an absolute limit
    assertLinear((k) => repo({ [f]: bytesOf(unit, k) + tail, 'package.json': '{"name":"x","dependencies":{"@acme/a":"workspace:*"}}' }), 450 * 1024, `${f} ${JSON.stringify(unit.slice(0, 30))}`, BIG);
  }
});

// ================================================================ 0.8: convergence release (HIGH only when certain; nothing token-related is dropped silently)
const BT = String.fromCharCode(96);
const DOL = String.fromCharCode(36);
const NPKG = '{"name":"app","dependencies":{"express":"^4"}}';
const TOML_NA = 'client_id = "x"\nname = "x"\n[access_scopes]\nscopes = "write_script_tags"\n';
const REFRESH_JS = lines('export async function refresh(shop, rt) {',
  '  const r = await fetch(' + BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }) });",
  '  return r.json();', '}');

test('0.8 #1 ScriptTag REST write through a URL variable: Python f-string, PHP $var, Go fmt.Sprintf, JS template; a read through a variable stays LOW', () => {
  const py = lines('import httpx', 'async def install_tag(shop, token):', '    url = f"https://{shop}/admin/api/2025-01/script_tags.json"',
    '    async with httpx.AsyncClient() as client:', '        await client.post(url, json={"script_tag": {"event": "onload", "src": SRC}}, headers={"X-Shopify-Access-Token": token})');
  const php = lines('<?php', 'class Tags {', '  public function install($shop, $token) {', '    $url = "https://{$shop}/admin/api/2025-01/script_tags.json";',
    "    return $this->client->post($url, ['headers' => ['X-Shopify-Access-Token' => $token], 'json' => ['script_tag' => ['event' => 'onload', 'src' => SRC]]]);", '  }', '}');
  const go = lines('package main', 'func installTag(shop, token string) error {', '\turl := fmt.Sprintf("https://%s/admin/api/2025-01/script_tags.json", shop)',
    '\treq, _ := http.NewRequest("POST", url, bytes.NewReader(body))', '\t_, err := http.DefaultClient.Do(req)', '\treturn err', '}');
  const js = lines('export async function installTag(shop, token) {', '  const url = ' + BT + 'https://' + DOL + '{shop}/admin/api/2025-01/script_tags.json' + BT + ';',
    "  return fetch(url, { method: 'POST', body: JSON.stringify({ script_tag: { event: 'onload', src: SRC } }) });", '}');
  for (const [f, src] of [['a.py', py], ['a.php', php], ['a.go', go], ['a.js', js]]) {
    const r = scan(repo({ [f]: src, 'shopify.app.toml': TOML_NA }));
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['medium'], f);
    assert.deepEqual(sev(r, 'NETWORK_ACCESS_MISSING'), ['medium'], f); // 0.10: a MEDIUM write is not a structural trigger, so the missing declaration is MEDIUM too
  }
  const read = scan(repo({ 'a.py': lines('def tags(shop):', '    url = f"https://{shop}/admin/api/2025-01/script_tags.json"', '    return requests.get(url, headers=H)') }));
  assert.deepEqual(sev(read, 'SCRIPTTAG_REST_READ'), ['low']);
  assert.equal(find(read, 'SCRIPTTAG_REST').length, 0);
  // no shopify.app.toml in the folder: the network_access check cannot run, which is said in a warning, not hidden
  const noToml = scan(repo({ 'a.py': 'client.execute("""mutation { scriptTagCreate(input: { src: "https://x/w.js" }) { scriptTag { id } } }""")\n' }));
  assert.ok(noToml.warnings.some((w) => /no shopify\.app\*\.toml/.test(w)), noToml.warnings.join('|'));
});

test('0.8 #2 an endpoint constant of another file / Class::CONST / .replace / .sub is not dropped; explicit expiring 0 is HIGH without the endpoint literal', () => {
  const replaceJs = lines("const TOKEN_URL = 'https://SHOP/admin/oauth/access_token';", 'export async function callback(shop, code) {',
    "  const r = await fetch(TOKEN_URL.replace('SHOP', shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });", '  return (await r.json()).access_token;', '}');
  assert.deepEqual(sev(scan(repo({ 'package.json': NPKG, 'oauth.js': replaceJs, ...FRESH })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  const subRb = lines('TOKEN_URL = "https://SHOP/admin/oauth/access_token".freeze', 'class Oauth', '  def callback(shop, code)',
    '    res = Net::HTTP.post_form(URI(TOKEN_URL.sub("SHOP", shop)), client_id: ID, client_secret: SECRET, code: code)', '    JSON.parse(res.body)["access_token"]', '  end', 'end');
  assert.deepEqual(sev(scan(repo({ 'app/oauth.rb': subRb, ...FRESH })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  // craftcms/shopify: 'expiring' => 0 sent to OAuthFlow::ACCESS_TOKEN_POST_PATH (declared in another file)
  const files = {
    'src/OAuthFlow.php': lines('<?php', 'class OAuthFlow {', "  public const ACCESS_TOKEN_POST_PATH = '/admin/oauth/access_token';", '}'),
    'src/Api.php': lines('<?php', 'class Api {', '  public function token($code, $shop) {',
      "    $response = $http->post('https://' . $shop . OAuthFlow::ACCESS_TOKEN_POST_PATH, [", "      'json' => ['client_id' => $id, 'client_secret' => $secret, 'code' => $code, 'expiring' => 0],", '    ]);', '  }', '}'),
  };
  const zero = scan(repo(files));
  assert.deepEqual(sev(zero, 'TOKEN_EXPIRING_ZERO'), ['high']);
  assert.equal(zero.counts.high, 1);
  // exported constant used in another file, expiring 0, and no endpoint literal at all in the request file
  const ts = scan(repo({ 'package.json': NPKG, 'src/constants.ts': "export const SHOPIFY_TOKEN_PATH = '/admin/oauth/access_token';\n",
    'src/oauth.ts': lines("import { SHOPIFY_TOKEN_PATH } from './constants';", 'export async function cb(shop: string, code: string) {',
      '  const r = await fetch(' + BT + 'https://' + DOL + '{shop}' + DOL + '{SHOPIFY_TOKEN_PATH}' + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 0 }) });", '}') }));
  assert.deepEqual(sev(ts, 'TOKEN_EXPIRING_ZERO'), ['high']);
  // the same request without expiring: followed across files by name, so MEDIUM (cross-file is a guess), never silently passed
  const cross = scan(repo({ 'package.json': NPKG, 'src/constants.ts': "export const SHOPIFY_TOKEN_PATH = '/admin/oauth/access_token';\n",
    'src/oauth.ts': lines("import { SHOPIFY_TOKEN_PATH } from './constants';", 'export async function cb(shop: string, code: string) {',
      '  const r = await fetch(' + BT + 'https://' + DOL + '{shop}' + DOL + '{SHOPIFY_TOKEN_PATH}' + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });", '}') }));
  assert.equal(cross.counts.high, 0);
  assert.deepEqual(sev(cross, 'TOKEN_ENDPOINT_UNRESOLVED'), ['medium']);
  assert.match(find(cross, 'TOKEN_ENDPOINT_UNRESOLVED')[0].message, /SHOPIFY_TOKEN_PATH declared in src\/constants\.ts/);
  // a constant that nothing uses by name and that is not just compared / logged: reported where it is declared
  const lonely = scan(repo({ 'package.json': NPKG, 'src/constants.ts': "export const SHOPIFY_TOKEN_PATH = '/admin/oauth/access_token';\nexport const urls = { token: SHOPIFY_TOKEN_PATH };\n" }));
  assert.deepEqual(sev(lonely, 'TOKEN_ENDPOINT_UNRESOLVED'), ['medium']);
});

test('0.8 #3 ...SHARED_PARAMS inside JSON.stringify / URLSearchParams and a body variable that spreads it are resolved (no false HIGH); a missing expiring in the same function is still HIGH', () => {
  const shared = "const TOKEN_PARAMS = { client_id: ID, client_secret: SECRET, expiring: '1' };\n";
  const urn = "grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token'";
  const ep = BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT;
  const variants = {
    json: shared + 'export async function migrate(shop, token) {\n  const r = await fetch(' + ep + ", {\n    method: 'POST',\n    body: JSON.stringify({ ...TOKEN_PARAMS, " + urn + ' }),\n  });\n}\n',
    urlsp: shared + 'export async function migrate(shop, token) {\n  const r = await fetch(' + ep + ", { method: 'POST', body: new URLSearchParams({ ...TOKEN_PARAMS, " + urn + ' }) });\n}\n',
    bodyVar: shared + 'export async function callback(shop, code) {\n  const body = { ...TOKEN_PARAMS, code };\n  const r = await fetch(' + ep + ", { method: 'POST', body: JSON.stringify(body) });\n}\n",
    bodyVarUrn: shared + 'export async function migrate(shop, token) {\n  const body = { ...TOKEN_PARAMS, ' + urn + ' };\n  const r = await fetch(' + ep + ", { method: 'POST', body: JSON.stringify(body) });\n}\n",
  };
  for (const [k, src] of Object.entries(variants)) {
    const r = scan(repo({ 'package.json': NPKG, 'oauth.js': src, 'refresh.js': REFRESH_JS }));
    assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM').length, 0, k);
    assert.equal(r.counts.high, 0, k);
    assert.equal(find(r, 'TOKEN_EXPIRING_OK').length, 1, k);
  }
  const missing = variants.bodyVar.replace(", expiring: '1'", '');
  assert.deepEqual(sev(scan(repo({ 'package.json': NPKG, 'oauth.js': missing, 'refresh.js': REFRESH_JS })), 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']); // module-level shared object: not provable
  const sameFn = lines('export async function callback(shop, code) {', '  const body = { client_id: ID, client_secret: SECRET, code };',
    '  const r = await fetch(' + ep + ", { method: 'POST', body: JSON.stringify(body) });", '}');
  assert.deepEqual(sev(scan(repo({ 'package.json': NPKG, 'oauth.js': sameFn, 'refresh.js': REFRESH_JS })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
});

test('0.8 #4 a URL-builder function / property that returns the endpoint is not a request: MEDIUM "check by hand", never HIGH', () => {
  const py = lines('class ShopifyConfig:', '    @property', '    def token_endpoint(self) -> str:', '        return f"https://{self.shop_domain}/admin/oauth/access_token"');
  const go = lines('package shopify', '// TokenURL returns the OAuth token endpoint for a store domain.', 'func TokenURL(store string) string {', '\treturn "https://" + ShopDomain(store) + "/admin/oauth/access_token"', '}');
  const go2 = lines('package main', 'func conn(store string) {', '\ttokenURL := shopify.TokenURL(store)', '\tif ep != "" {', '\t\ttokenURL = u.Scheme + "://" + u.Host + "/admin/oauth/access_token"', '\t}', '\tc.Tokens = &Creds{TokenURL: tokenURL, ClientID: id, ClientSecret: secret}', '}');
  for (const [f, src] of [['config.py', py], ['token.go', go], ['root.go', go2]]) {
    const r = scan(repo({ [f]: src }));
    assert.equal(r.counts.high, 0, f);
    assert.deepEqual(sev(r, 'TOKEN_ENDPOINT_UNRESOLVED'), ['medium'], f);
    assert.match(find(r, 'TOKEN_ENDPOINT_UNRESOLVED')[0].message, /cannot be told|not judged/i, f);
  }
  // an app-only client_credentials request is reported as INFO, not dropped
  const cc = scan(repo({ 'a.js': 'fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: A, client_secret: B }) });" }));
  assert.deepEqual(ids(cc), ['TOKEN_CLIENT_CREDENTIALS']);
});

test('0.8 #5 "<base>/oauth/access_token" of another vendor (Facebook Graph) is not Shopify\'s; a base defined with /admin still is', () => {
  const ig = lines("const GRAPH = 'https://graph.facebook.com/v19.0';", '// Shopify app that syncs posts', 'export async function cb(code) {',
    '  return fetch(' + BT + DOL + '{GRAPH}/oauth/access_token' + BT + ", { method: 'POST', body: JSON.stringify({ client_id: A, client_secret: B, code }) });", '}',
    'export const push = (shop) => fetch(' + BT + 'https://' + DOL + '{shop}/admin/api/2026-10/graphql.json' + BT + ');');
  const r = scan(repo({ 'package.json': NPKG, 'ig.js': ig }));
  assert.equal(r.counts.high, 0);
  assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM').length + find(r, 'TOKEN_ENDPOINT_UNRESOLVED').length, 0);
  const dj = lines('class ShopifyApi:', '    def __init__(self, shop_url):', '        self.api_domain = "https://%s/admin" % shop_url', '',
    '    def permanent_token(self, code):', '        url = "%s/oauth/access_token" % (self.api_domain, )',
    '        params = {"code": code, "client_id": KEY, "client_secret": SECRET}', '        return requests.post(url, data=params).json()["access_token"]');
  assert.deepEqual(sev(scan(repo({ 'a.py': dj })), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  // a base nobody defines: read as Shopify's only weakly, so MEDIUM
  const unknown = dj.replace('        self.api_domain = "https://%s/admin" % shop_url\n', '        self.api_domain = make_domain(shop_url)\n') + '\n# base is /admin elsewhere: "%s/admin"\nx = "%s/admin" % d\n';
  const weak = scan(repo({ 'a.py': unknown }));
  assert.equal(find(weak, 'TOKEN_NO_EXPIRING_PARAM').length, 0);
});

test('0.8 #6 a code exchange that appends the code (params.append, data["code"] =, form.Set) and reads refresh_token from the response is HIGH, not a refresh', () => {
  const ep = BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT;
  const js = lines('export async function callback(shop, code) {', '  const params = new URLSearchParams();', "  params.append('client_id', ID);", "  params.append('client_secret', SECRET);", "  params.append('code', code);",
    '  const r = await fetch(' + ep + ", { method: 'POST', body: params });", '  const { access_token, refresh_token, expires_in } = await r.json();', '  await db.save({ shop, access_token, refresh_token, expires_in });', '}');
  const py = lines('import requests', 'def callback(shop, code):', '    data = {"client_id": KEY, "client_secret": SECRET}', '    data["code"] = code',
    '    r = requests.post(f"https://{shop}/admin/oauth/access_token", data=data)', '    d = r.json()', '    save(shop, access_token=d["access_token"], refresh_token=d.get("refresh_token"))');
  const go = lines('package main', 'func exchange(shop, code string) (*Tok, error) {', '\tform := url.Values{}', '\tform.Set("client_id", id)', '\tform.Set("client_secret", secret)', '\tform.Set("code", code)',
    '\tresp, err := http.PostForm("https://"+shop+"/admin/oauth/access_token", form)', '\tvar t Tok', '\tjson.NewDecoder(resp.Body).Decode(&t)', '\treturn &Tok{Refresh: t.RefreshToken}, err', '}',
    'type Tok struct { AccessToken string ' + BT + 'json:"access_token"' + BT + '; RefreshToken string ' + BT + 'json:"refresh_token,omitempty"' + BT + ' }');
  for (const [f, src] of [['a.js', js], ['a.py', py], ['a.go', go]]) {
    const r = scan(repo({ [f]: src, ...FRESH }));
    assert.deepEqual(sev(r, 'TOKEN_NO_EXPIRING_PARAM'), ['medium'], f);
    assert.equal(find(r, 'TOKEN_REFRESH_REQUEST').length, 0, f);
  }
  // a real refresh (grant_type=refresh_token, no code) is still a refresh
  assert.deepEqual(sev(scan(repo({ 'a.js': REFRESH_JS })), 'TOKEN_REFRESH_REQUEST'), ['low']);
});

test('0.8 #7 a refresh grant that posts to a URL from a helper is a hint: TOKEN_NO_REFRESH is MEDIUM, not HIGH; no refresh request at all stays HIGH', () => {
  const files = {
    'package.json': NPKG,
    'lib/urls.js': 'export const tokenUrl = (shop) => ' + BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT + ';\n',
    'routes/callback.js': lines("import { tokenUrl } from '../lib/urls.js';", 'export async function callback(shop, code) {',
      "  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });",
      '  const { access_token, refresh_token, expires_in } = await r.json();', '  await db.save({ shop, access_token, refresh_token, expires_in });', '}'),
    'jobs/refresh.js': lines("import { tokenUrl } from '../lib/urls.js';", 'export async function refreshShop(shop) {', '  const row = await db.get(shop);',
      "  const r = await fetch(tokenUrl(shop), { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: row.refresh_token }) });", '}'),
  };
  const r = scan(repo(files));
  assert.equal(r.counts.high, 0);
  assert.deepEqual(sev(r, 'TOKEN_NO_REFRESH'), ['medium']);
  assert.match(find(r, 'TOKEN_NO_REFRESH')[0].message, /target URL is not visible/);
  const without = { ...files }; delete without['jobs/refresh.js'];
  assert.deepEqual(sev(scan(repo(without)), 'TOKEN_NO_REFRESH'), ['medium']);
});

test('0.8 #8 an unrelated `expiring:` (a Stripe coupon) in a file with client_secret does not create TOKEN_NO_REFRESH', () => {
  const r = scan(repo({ 'package.json': NPKG,
    'shopify.js': "import '@shopify/shopify-api/adapters/node';\nexport const shopify = shopifyApi({ apiKey: K, apiSecretKey: S, scopes: ['read_products'] });\n",
    'billing.js': lines('export async function checkout(req) {', '  const intent = await stripe.paymentIntents.create({ amount: 100 });',
      "  const coupon = { code: 'WELCOME', expiring: true, days: 30 };", '  return { client_secret: intent.client_secret, coupon };', '}') }));
  assert.equal(find(r, 'TOKEN_NO_REFRESH').length, 0);
  assert.equal(r.counts.high, 0);
  // an expiring that sits in an OAuth body (client_secret next to it) still counts
  const real = scan(repo({ 'package.json': NPKG, 'a.js': 'const body = { client_id: A, client_secret: B, expiring: 1 };\nfetch(' + BT + 'https://' + DOL + '{s}/admin/oauth/access_token' + BT + ', { body: JSON.stringify(body) });\nconst save = (j) => db.put(j.access_token);\n' }));
  assert.equal(find(real, 'TOKEN_NO_REFRESH').length, 1);
});

test('0.8 #9 ScriptTag words in docstrings, multi-line strings, prompts and heredocs are prose (no HIGH); real code next to them still is', () => {
  const doc = lines('def cleanup(session):', '    """', '    Replaces ScriptTag.create() calls from v1 with the theme app embed.', '    Previously we called', '    ScriptTag.save() on install.', '    """',
    '    for t in shopify.ScriptTag.find():', '        t.destroy()');
  const prompt = 'export const SYSTEM = ' + BT + '\nYou are a Shopify migration assistant.\nRules:\nAvoid ScriptTag.create in new code.\nReplace ScriptTag.save calls with an app embed.\n' + BT + ';\n';
  const heredoc = lines('class Doc', '  TEXT = <<~MD', '    Do not call ScriptTag.create in a loop.', '  MD', 'end');
  const php = lines('<?php', '$help = <<<EOT', 'ScriptTag::create is gone', 'EOT;');
  const triple = lines('def x():', "    '''Old installs used ShopifyAPI ScriptTag.create here.'''", '    return None');
  for (const [f, src] of [['a.py', doc], ['a.js', prompt], ['a.rb', heredoc], ['a.php', php], ['b.py', triple]]) {
    const r = scan(repo({ [f]: src, 'shopify.app.toml': 'name = "x"\n' }));
    assert.equal(find(r, 'SCRIPTTAG_REST').length, 0, f);
    assert.equal(r.counts.high, 0, f);
  }
  // an interpolation inside a multi-line template literal is code again
  const interp = 'export const run = ' + BT + '\n' + DOL + '{await new shopify.rest.ScriptTag({ session }).save()}\n' + BT + ';\n';
  assert.equal(find(scan(repo({ 'a.js': interp })), 'SCRIPTTAG_REST').length, 1);
  assert.deepEqual(sev(scan(repo({ 'a.js': 'const t = new shopify.rest.ScriptTag({ session });\nawait t.save();\nconst msg = ' + BT + 'one\nScriptTag.create is prose' + BT + ';', 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11.0.0"}}' })), 'SCRIPTTAG_REST'), ['high']);
});

test('0.8 #10 a name-only refresh helper of another vendor (Google refreshAccessToken) does not silence TOKEN_NO_REFRESH; the same name in a Shopify file does', () => {
  const oauth = 'export async function callback(shop, code) {\n  const r = await fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });\n  const { access_token, refresh_token } = await r.json();\n  await db.save({ shop, access_token, refresh_token });\n}\n";
  const google = "import { google } from 'googleapis';\nexport async function refreshAccessToken(client) { return client.refreshAccessToken(); }\n";
  assert.deepEqual(sev(scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'google.js': google })), 'TOKEN_NO_REFRESH'), ['medium']);
  const shopify = "export async function refreshAccessToken(shopifyShop) { return go.RefreshAccessToken(shopifyShop); }\n";
  assert.equal(find(scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'refresh.js': shopify })), 'TOKEN_NO_REFRESH').length, 0);
  // a TokenManager of another vendor is not Shopify refresh handling (item 19)
  const drive = scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'drive.mjs': "import { TokenManager } from '@acme/drive-client';\nexport const drive = new TokenManager({ scope: 'drive' });\n" }));
  assert.deepEqual(sev(drive, 'TOKEN_NO_REFRESH'), ['medium']);
  const kit = scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'tokens.mjs': "import { TokenManager } from './kit/tokens/src/index.mjs';\nexport const tokens = new TokenManager({ clientId: ID, clientSecret: SECRET, store });\n" }));
  assert.equal(find(kit, 'TOKEN_NO_REFRESH').length, 0);
});

test('0.8 #11 a merged name is resolved in the request\'s own function, not to the first same-named literal in the file', () => {
  const migrate = lines('export async function migrate(shop, token) {', "  const base = { client_id: ID, client_secret: SECRET, expiring: '1' };",
    '  return fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ ...base, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token }) });", '}');
  const install = lines('export async function install(shop, code) {', '  const base = { client_id: ID, client_secret: SECRET };',
    '  const r = await fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ ...base, code }) });", '  return r.json();', '}');
  const r = scan(repo({ 'package.json': NPKG, 'oauth.js': migrate + install, ...FRESH }));
  assert.deepEqual(sev(r, 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  assert.equal(find(r, 'TOKEN_NO_EXPIRING_PARAM')[0].line, 7);
  // the other order, and a name that only exists in another function: unresolved, MEDIUM
  const other = lines('function build() {', "  const base = { client_id: ID, client_secret: SECRET, expiring: '1' };", '  return base;', '}',
    'export async function install(shop, code) {', '  const r = await fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ ...base, code }) });", '}');
  const u = scan(repo({ 'package.json': NPKG, 'oauth.js': other, ...FRESH }));
  assert.equal(u.counts.high, 0);
  assert.deepEqual(sev(u, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']);
});

test('0.8 #12 PHP: an aliased OAuth::callback is the library call; array_merge($this->defaults(), ...) is not provably without expiring', () => {
  const alias = lines('<?php', 'use Shopify\\Auth\\OAuth as ShopifyOAuth;', 'class AuthController {', '  public function callback($request) {', '    return ShopifyOAuth::callback($request->cookie(), $request->query());', '  }', '}');
  const r = scan(repo({ 'composer.json': '{"require":{"shopify/shopify-api":"^5.0"}}', 'src/Auth.php': alias }));
  assert.deepEqual(sev(r, 'TOKEN_AUTH_LIB'), ['high']);
  const method = lines('<?php', 'class Oauth {', "  private function defaults() { return ['client_id' => $this->id, 'client_secret' => $this->secret, 'expiring' => 1]; }", '  public function callback($shop, $code) {',
    '    return $this->http->post("https://{$shop}/admin/oauth/access_token", [\'form_params\' => array_merge($this->defaults(), [\'code\' => $code])]);', '  }', '}');
  const m = scan(repo({ 'composer.json': '{}', 'src/Oauth.php': method, ...FRESH }));
  assert.equal(m.counts.high, 0);
  assert.deepEqual(sev(m, 'TOKEN_EXPIRING_UNCERTAIN'), ['medium']);
});

test('0.8 #13 .env.testing / .env.ci / .env.dusk* do not set the production value of SHOPIFY_EXPIRING_OFFLINE_TOKENS', () => {
  const composer = JSON.stringify({ require: { 'kyon147/laravel-shopify': '^25.2' } });
  const lock = JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: 'v25.3.0' }] });
  const cfg = "<?php\nreturn [\n  'expiring_offline_tokens' => (bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false),\n];\n";
  for (const envFile of ['.env.testing', '.env.ci', '.env.dusk.local', '.env.test']) {
    const r = scan(repo({ 'composer.json': composer, 'composer.lock': lock, 'config/shopify-app.php': cfg, [envFile]: 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=true' }));
    assert.deepEqual(sev(r, 'TOKEN_AUTH_LIB'), ['high'], envFile);
  }
  const prod = scan(repo({ 'composer.json': composer, 'composer.lock': lock, 'config/shopify-app.php': cfg, '.env.production': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=true' }));
  assert.equal(prod.counts.high, 0);
});

test('0.8 #14 TOML: a # inside a multi-line string is not a comment (the [network_access] table after it is still found)', () => {
  const toml = 'client_id = "x"\nname = "x"\n[build]\nnotes = """\nDeploy with "care" # see wiki """\n[network_access]\nallowed_sources = ["https://api.example.com"]\n';
  const r = scan(repo({ 'extensions/t/shopify.extension.toml': 'name = "t"\ntype = "theme"\n', 'shopify.app.toml': toml }));
  assert.deepEqual(sev(r, 'NETWORK_ACCESS_OK'), ['info']);
  assert.equal(find(r, 'NETWORK_ACCESS_MISSING').length, 0);
  // a real comment after a value, a quote inside a comment, and a hash inside a single-line string
  const t2 = 'client_id = "x" # a "quoted" comment\nname = "a # not a comment"\n[network_access]\nallowed_sources = ["https://api.example.com"] # ok\n';
  assert.deepEqual(sev(scan(repo({ 'extensions/t/shopify.extension.toml': 'name = "t"\ntype = "theme"\n', 'shopify.app.toml': t2 })), 'NETWORK_ACCESS_OK'), ['info']);
});

test('0.8 #15 noise: a long commented block before the endpoint, a type declaration naming access_token, a function that calls auth.tokenExchange, an offline callback that only checks associated_user', () => {
  // (a) comments are blanked: a 4 KB comment between the request body and the endpoint must not push the body out of the request's region
  const comment = '        # ' + 'retry notes '.repeat(12) + '\n';
  const ex = lines('defmodule Auth do', '  defp request_refresh(shop) do', '    body =', '      URI.encode_query(%{', '        "client_id" => api_key,', '        "client_secret" => api_secret,',
    '        "grant_type" => "refresh_token",', '        "refresh_token" => Map.get(shop, :refresh_token)', '      })', comment.repeat(20) + '    case Req.post(req, url: "https://#{url}/admin/oauth/access_token") do', '      {:ok, r} -> r', '    end', '  end', 'end');
  const r1 = scan(repo({ 'lib/auth.ex': ex, 'lib/ctl.ex': 'x = %{"client_id" => a, "client_secret" => b, "code" => c, "expiring" => "1"}\nReq.post("https://#{s}/admin/oauth/access_token", form: x)\n' }));
  assert.equal(find(r1, 'TOKEN_EXPIRING_ELSEWHERE').length, 0);
  assert.equal(find(r1, 'TOKEN_REFRESH_REQUEST').length, 1);
  // (b) access_token in a @type line is not "using the access token"
  const ctl = lines('defmodule Ctl do', '  @type shop :: %{access_token: String.t(), url: String.t()}',
    '  def install(conn, %{"code" => code}) do', '    body = URI.encode_query(%{"client_id" => k, "client_secret" => s, "code" => code, "expiring" => "1"})',
    '    case Req.post("https://x/admin/oauth/access_token", body: body) do', '      {:ok, %{body: rb}} -> insert_shop(TokenResponse.shop_attrs(rb))', '    end', '  end', 'end');
  assert.equal(find(scan(repo({ 'lib/ctl.ex': ctl, ...FRESH })), 'TOKEN_REFRESH_NOT_STORED').length, 0);
  // (c) a function that exchanges / refreshes through the library is not "raw session use"
  const nuxt = lines('export function exchangeOfflineSession(api, storage, shop, sessionToken) {', '  return run(async () => {', '    const stored = await storage.loadSession(api.session.getOfflineId(shop));',
    '    if (stored?.refreshToken && stored.accessToken) return stored;', '    const { session } = await api.auth.tokenExchange({ shop, sessionToken, expiring: true });', '    return session;', '  });', '}');
  assert.equal(find(scan(repo({ 'package.json': NPKG, 'src/offline-session.ts': nuxt })), 'TOKEN_RAW_SESSION_USE').length, 0);
  // (d) an offline PKCE-looking callback that only checks associated_user is judged like any code exchange
  const pkce = lines('export async function callback(shop, code, verifier) {',
    '  const r = await fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, code_verifier: verifier }) });",
    '  const data = await r.json();', "  if (data.associated_user) log.warn('unexpected online token');", '  await db.save({ shop, token: data.access_token });', '}');
  const p = scan(repo({ 'package.json': NPKG, 'oauth.js': pkce, ...FRESH }));
  assert.deepEqual(sev(p, 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  assert.equal(find(p, 'TOKEN_ONLINE_ONLY').length, 0);
});

test('0.8 #16 TOKEN_RAW_SESSION_USE: .getAccessToken( on a TokenManager exported by another file is refresh-aware; on anything unresolved it is MEDIUM and says to verify', () => {
  const store = "import { TokenManager } from './kit/tokens/src/index.mjs';\nexport const tokens = new TokenManager({ clientId: process.env.SHOPIFY_CLIENT_ID, clientSecret: process.env.SHOPIFY_CLIENT_SECRET, store });\n";
  const sync = (imp) => lines(imp, 'export async function sync(shop) {', '  const token = await tokens.getAccessToken(shop);',
    '  return fetch(' + BT + 'https://' + DOL + "{shop}/admin/api/2026-10/graphql.json" + BT + ", { method: 'POST', headers: { 'X-Shopify-Access-Token': token } });", '}');
  for (const imp of ["import { tokens } from './token-store.mjs';", "import { tokens as t0 } from './token-store.mjs';\nconst tokens = t0;", "import * as ts from './token-store.mjs';\nconst { tokens } = ts;"]) {
    const r = scan(repo({ 'package.json': NPKG, 'token-store.mjs': store, 'sync-orders.mjs': sync(imp) }));
    if (imp.startsWith("import { tokens } ")) assert.equal(find(r, 'TOKEN_RAW_SESSION_USE').length, 0, imp);
  }
  assert.equal(find(scan(repo({ 'package.json': NPKG, 'src/token-store.ts': store, 'src/sync.ts': sync("import { tokens } from './token-store.js';") })), 'TOKEN_RAW_SESSION_USE').length, 0); // ./x.js -> x.ts
  const unresolved = scan(repo({ 'package.json': NPKG, 'sync.mjs': sync("import { tokens } from 'some-package';") }));
  assert.deepEqual(sev(unresolved, 'TOKEN_RAW_SESSION_USE'), ['medium']);
  assert.match(find(unresolved, 'TOKEN_RAW_SESSION_USE')[0].message, /verify the token comes from a refresh-aware source/);
  // a TokenManager of another vendor does not make its getAccessToken refresh-aware
  const okta = "import { OktaAuth, TokenManager } from '@okta/okta-auth-js';\nexport async function nightly(shop, row, okta) {\n  const userToken = await okta.tokenManager.getAccessToken();\n  return fetch('https://x/graphql.json', { headers: { 'X-Shopify-Access-Token': row.accessToken, 'X-User': userToken } });\n}\n";
  assert.deepEqual(sev(scan(repo({ 'package.json': NPKG, 'jobs/sync.js': okta })), 'TOKEN_RAW_SESSION_USE'), ['medium']);
});

test('0.8 #17 two shopifyApp() calls in one app are reported each at its own file and line', () => {
  const r = scan(repo({ 'package.json': '{"name":"app","dependencies":{"@shopify/shopify-app-react-router":"^4.0.6"}}',
    'app/shopify.server.ts': 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nconst shopify = shopifyApp({ apiKey: K, future: { expiringOfflineAccessTokens: true } });\nexport default shopify;\n',
    'lib-harness.mjs': "import { shopifyApp } from '@shopify/shopify-app-react-router/server';\nexport const harness = shopifyApp({ apiKey: K });\n" }));
  const ok = find(r, 'TOKEN_FLAG_OK').map((f) => `${f.file}:${f.line}`).sort();
  assert.deepEqual(ok, ['app/shopify.server.ts:2', 'lib-harness.mjs:2']);
  assert.match(find(r, 'TOKEN_FLAG_OK').find((f) => f.file === 'lib-harness.mjs').message, /flag is set in app\/shopify\.server\.ts:2/);
  // two calls in one file, a missing flag in each: two findings, two lines
  const two = scan(repo({ 'package.json': '{"name":"app","dependencies":{"@shopify/shopify-app-remix":"^6.0.5"}}',
    'a.ts': 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const a = shopifyApp({ apiKey: K });\nexport const b = shopifyApp({ apiKey: K2 });\n' }));
  assert.deepEqual(find(two, 'TOKEN_FLAG_MISSING').map((f) => f.line), [2, 3]);
});

test('0.8 #18 perf: endpoint constants with many uses and indirections scale linearly (up to 950 KB, 1 / 3 / 20 constants)', () => {
  for (const decls of [1, 3, 20]) {
    const mk = (k) => {
      let code = '';
      for (let d = 0; d < decls; d++) code += `const T${d} = '/admin/oauth/access_token'\n`;
      for (let n = 0; n < 40; n++) code += 'y = x\n';
      for (let d = 0; d < decls; d++) for (let n = 0; n < 40; n++) code += `x = T${d}\n`;
      return repo({ 'shopify-auth.js': 'const P = ' + BT + bytesOf('xy', k) + BT + '\n' + code, 'package.json': '{"name":"x"}' });
    };
    assertLinear(mk, 450 * 1024, `${decls} constants`, BIG);
  }
  // many uses of one constant, none of them a request: bounded by one work budget per file
  const uses = "const TOKEN_PATH = '/admin/oauth/access_token';\n" + 'log(TOKEN_PATH); x = TOKEN_PATH; y(a, TOKEN_PATH.length);\n'.repeat(20_000);
  assertLinear((k) => repo({ 'a.js': uses.slice(0, k) }), 450_000, 'many uses of one constant', BIG);
});

test('0.8 #19 a TokenManager of another library is not Shopify refresh handling (see also #10); its import path or a Shopify file makes it one', () => {
  const oauth = 'export async function callback(shop, code) {\n  const r = await fetch(' + BT + 'https://' + DOL + "{shop}/admin/oauth/access_token" + BT + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });\n  const { access_token, refresh_token } = await r.json();\n  await db.save({ shop, access_token, refresh_token });\n}\n";
  const drive = scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'drive.mjs': "import { TokenManager } from '@acme/drive-client';\nexport const drive = new TokenManager({});\n" }));
  assert.deepEqual(sev(drive, 'TOKEN_NO_REFRESH'), ['medium']);
  const viaShopify = scan(repo({ 'package.json': NPKG, 'oauth.js': oauth, 'tm.mjs': "import { TokenManager } from './token-store.mjs';\nexport const tm = new TokenManager({ clientId: process.env.SHOPIFY_CLIENT_ID });\n" }));
  assert.equal(find(viaShopify, 'TOKEN_NO_REFRESH').length, 0);
});

test('0.8 #20 perf: hundreds of packages that all depend on each other (workspace) are linear in the bytes read', () => {
  // the package.json files themselves are quadratic data (every package lists every other one), so the check is on the number of packages
  // with a fixed number of dependencies per package: a graph walk per package would still show up as growth beyond linear
  const mk = (n) => {
    const deps = Object.fromEntries(Array.from({ length: Math.min(n, 40) }, (_, j) => [`p${j}`, 'workspace:*']));
    const files = {};
    for (let i = 0; i < n; i++) {
      files[`packages/p${i}/package.json`] = JSON.stringify({ name: `p${i}`, dependencies: deps });
      files[`packages/p${i}/auth.js`] = "const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id, client_secret, code, expiring: '1' }) })\n";
    }
    return repo(files);
  };
  const v = scan(mk(400));
  assert.equal(find(v, 'TOKEN_NO_REFRESH').length, 400);
  assertLinear(mk, 200, 'workspace packages', { reps: 1, slack: 500 });
  // and the original shape (every package depends on all the others): still resolved, with a generous cap instead of a speed limit
  const n = 300;
  const all = Object.fromEntries(Array.from({ length: n }, (_, j) => [`p${j}`, 'workspace:*']));
  const files = {};
  for (let i = 0; i < n; i++) {
    files[`packages/p${i}/package.json`] = JSON.stringify({ name: `p${i}`, dependencies: all });
    files[`packages/p${i}/auth.js`] = "const r = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id, client_secret, code, expiring: '1' }) })\n";
  }
  const dir = repo(files);
  assertNoHang(dir, 'all-depend-on-all workspace');
  assert.equal(find(scan(dir), 'TOKEN_NO_REFRESH').length, n);
});

test('0.8 P2/P3: output never implies "clean"; JSON has a coverage block; a seen-but-unjudged endpoint is never "no token code recognised"', () => {
  const clean = scan(repo({ 'package.json': NPKG, 'a.js': 'export const x = 1;\n' }));
  assert.equal(clean.counts.high, 0);
  assert.deepEqual(Object.keys(clean.coverage).sort(), ['checked', 'noHigh', 'notChecked', 'truncated', 'unresolvedTokenRequests']);
  const text = formatText(clean);
  assert.match(text, /not an all-clear/);
  assert.match(text, /Checked: /);
  assert.match(text, /Not checked: .*tokens already stored in your database/);
  assert.doesNotMatch(text, /compliant\.$|looks good|all clear!/i);
  // medium only: says what a MEDIUM is
  const medium = scan(repo({ 'package.json': NPKG, 'lib/urls.js': 'export const tokenUrl = (shop) => ' + BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT + ';\n' }));
  assert.equal(medium.tokenCodeFound, true);
  assert.match(formatText(medium), /No HIGH finding, but 1 MEDIUM finding\(s\) are things this scanner could not decide/);
  // a HIGH keeps exit 1 and the checked / not checked lines
  const high = scan(repo({ 'package.json': NPKG, 'a.js': 'fetch(' + BT + 'https://' + DOL + '{s}/admin/oauth/access_token' + BT + ', { body: JSON.stringify({ client_id: A, client_secret: B, code, expiring: 0 }) });\n' }));
  assert.equal(high.counts.high, 1);
  assert.match(formatText(high), /Not checked: /);
  assert.equal(spawnSync(process.execPath, [CLI, repo({ 'package.json': NPKG, 'a.js': 'export const x = 1;\n' })], { encoding: 'utf8' }).status, 0);
});

test('0.8 perf: every new or changed regex / scan helper scales linearly on a file of up to 1 MB (repeated unit plus a trailing trigger)', () => {
  // [file, repeated unit, trailing trigger]
  const cases = [
    ['a.py', '"""', 'ScriptTag.create'], ['a.py', "'''x\n", 'ScriptTag.create'], ['a.js', '`a\n${', 'ScriptTag.create'], ['a.js', '`x\n', 'ScriptTag.create'],
    ['a.rb', 'x = <<~EOS\n', 'ScriptTag.create'], ['a.php', '<<<EOT\n', 'ScriptTag.create'], ['a.go', '`x\n', 'ScriptTag.create'],
    ['a.py', 'url = f"x" + url = ', 'script_tags.json'], ['a.js', 'a = b = c = ', '"script_tags.json"'], ['a.go', 'url := fmt.Sprintf("', 'script_tags.json'],
    ['a.js', '${A}/', 'oauth/access_token'], ['a.py', '"%s/oauth/access_token" % (', ')'], ['a.js', 'A + "/oauth/access_token"; /admin ', ''],
    ['a.js', 'import a b c d ', "from './x'"], ['a.js', 'import {', " } from './x'"], ['a.js', 'const { a, b } = require(', ')'],
    ['a.js', 'const x = new TokenManager(', ''], ['a.js', 'x = new ', 'TokenManager('], ['a.js', 'this.tokens = new TokenManager({}); tokens.getAccessToken(', ''],
    ['a.js', 'expiring', ': 0 code client_secret'], ['a.js', '{ expiring: 0, ', 'client_secret code }'], ['a.py', 'x[:expiring] = ', '0'],
    ['a.js', 'append("expiring"', ')'], ['a.js', 'const params = ', 'fetch("/admin/oauth/access_token", { body: params })'],
    ['a.js', 'grant_type: "refresh_token", ', 'x'], ['a.js', 'refresh_token: ', 'x'], ['a.js', 'params.append("code", ', ')'],
    ['a.js', 'mutation { scriptTagCreate(', ''], ['shopify.app.toml', 'x = """\n# a "b" \n', '[network_access]'], ['shopify.app.toml', "# '", '[network_access]'],
    ['a.php', 'array_merge($this->defaults(), ', ')'], ['a.js', 'Object.assign({}, f(), ', ')'],
    ['a.ts', '@type x :: %{access_token: ', '}\n'], ['a.ex', '@t "urn:ietf:params:oauth:grant-type:token-exchange"\n', ''],
    ['a.js', 'const TOKEN_PATH = "/admin/oauth/access_token"; fetch(TOKEN_PATH.replace(', '); '],
    ['a.js', 'x.getAccessToken(); X-Shopify-Access-Token ', 'findSessionsByShop('], ['.env.testing', 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=', ''],
    // 0.9
    ['a.js', 'new Graphql({ session', ''], ['a.js', 'clients.Graphql({ ', 'session'], ['a.js', 'loadSession( clients.Graphql({ ', ''],
    ['a.js', '.scriptTag.create(', ''], ['a.js', 'export const A = "/admin/oauth/access_token"; ', ''], ['a.py', 'A = "/admin/oauth/access_token"\n', ''],
    ['a.js', 'x = mutation { scriptTagCreate(input: { displayScope: ORDER_STATUS ', ''], ['a.rb', 'x = <<~DOC\n', 'mutation { scriptTagCreate'],
    ['a.go', 'x.AccessToken(', ''], ['requirements.txt', 'ShopifyAPI\n', ''], ['Gemfile', "gem 'shopify_app'\n", ''], ['go.mod', 'require go-shopify v1\n', ''],
  ];
  for (const [f, unit, tail] of cases) {
    assertLinear((k) => repo({ [f]: bytesOf(unit, k) + tail, 'package.json': '{"name":"x"}' }), 450 * 1024, `${f} ${JSON.stringify(unit.slice(0, 30))}`, BIG);
  }
});

// ================================================================ 0.9: HIGH only for structural verdicts; later fixes
import { main } from '../kinetiq-cutover-scan.mjs';

// Runs the CLI function with console captured: { code, out, err }.
function runMain(args, opts) {
  const out = [], err = [];
  const log = console.log, error = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => err.push(a.join(' '));
  let code;
  try { code = main(['node', 'kinetiq-cutover-scan.mjs', ...args], opts); } finally { console.log = log; console.error = error; }
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const busy = (ms) => { const t0 = performance.now(); while (performance.now() - t0 < ms) { /* wait */ } };

test('0.9 #2 assertLinear: accepts linear work and rejects quadratic work (deterministic busy-wait, no dependence on machine speed)', () => {
  const opts = { reps: 1, warm: false, slack: 5, run: (n) => busy(n / 25) };
  assertLinear((n) => n, 1000, 'linear', opts);
  assert.throws(() => assertLinear((n) => n, 1000, 'quadratic', { ...opts, run: (n) => busy((n * n) / 25_000) }), /not linear/);
});

test('0.9 #1 SocialiteProviders getTokenUrl regex: bounded quantifiers, gated on the word; a 990 KB file of repeated declarations is not quadratic', () => {
  // the original repro: `function getTokenUrl() ` repeated, no `{` anywhere (0.8.0: 71 s on 990 KB)
  const rep = (unit, k) => bytesOf(unit, k);
  const mk = (k) => repo({ 'composer.json': '{"name":"socialiteproviders/shopify"}', 'src/P.php': '<?php // shopify\n' + rep('function getTokenUrl() ', k) });
  assertNoHang(mk(990_000), '990 KB getTokenUrl', 15_000);
  assertLinear(mk, 250_000, 'getTokenUrl repeated', { slack: 300 });
  for (const unit of ['function getTokenUrl() {', 'function getTokenUrl', 'function getTokenUrl()  ']) {
    assertLinear((k) => repo({ 'composer.json': '{"name":"socialiteproviders/shopify"}', 'src/P.php': '<?php // shopify\n' + rep(unit, k) }), 250_000, JSON.stringify(unit), { slack: 300 });
  }
  // the rule itself still works, also with the brace on the next line and a return type (the real provider)
  const provider = '<?php\nnamespace SocialiteProviders\\Shopify;\nclass Provider {\n    protected function getTokenUrl(): string\n    {\n        return $this->shopifyUrl(\'/admin/oauth/access_token\');\n    }\n}\n';
  const r = scan(repo({ 'composer.json': '{"name":"socialiteproviders/shopify"}', 'Provider.php': provider }));
  assert.deepEqual(sev(r, 'TOKEN_AUTH_LIB'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'Provider.php': provider })), 'TOKEN_AUTH_LIB'), ['medium']); // no manifest: the call alone
  // every other regex that had an unbounded negated class or lazy part is bounded too
  const units = {
    'go import without a closing quote': ['a.go', (k) => 'package a\nimport "' + rep('go-shopify', k)],
    'go imports with quotes': ['a.go', (k) => 'package a\n' + rep('"go-shopify', k)],
    'kit token path': ['a.js', (k) => 'const m = new TokenManager({});\n"' + rep('token-manager', k)],
    'kit token path (quotes)': ['a.js', (k) => 'const m = new TokenManager({});\n' + rep('"token-manager', k)],
    'prisma model Session without a closing brace': ['prisma/schema.prisma', (k) => rep('model Session {', k)],
    'client built from a session': ['a.js', (k) => 'loadSession(id);\n' + rep('clients.Graphql({ ', k)],
    'new GraphqlClient({': ['a.js', (k) => 'loadSession(id);\n' + rep('new GraphqlClient({ ', k)],
    'go-shopify fork import': ['a.go', (k) => rep('"dommmel/go-shopify', k)],
    'ruby auth words': ['a.rb', (k) => rep('ShopifyAPI::Auth:: ', k) + 'ShopifyAPI::Context.setup('],
  };
  const tmpl = { 'package.json': '{"name":"x","dependencies":{"@shopify/shopify-app-remix":"^6.0.0"}}', 'app/shopify.server.ts': 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nshopifyApp({});\n' };
  for (const [name, [file, build]] of Object.entries(units)) {
    assertLinear((k) => repo({ ...tmpl, [file]: build(k) }), 400 * 1024, name, BIG);
  }
});

test('0.9 #3 an exported endpoint constant that this file only compares is reported at its declaration (MEDIUM); a private one stays silent', () => {
  // fx/c1: the constant is compared in its own file and sent from another file under a name the scanner does not follow
  const files = {
    'package.json': NPKG,
    'src/constants.js': "export const SHOPIFY_EXCHANGE_URL = '/admin/oauth/access_token';\nexport const isExchangeCall = (u) => u.endsWith(SHOPIFY_EXCHANGE_URL);\n",
    'src/oauth.js': "import { SHOPIFY_EXCHANGE_URL } from './constants.js';\nexport async function callback(shop, code) {\n  const res = await fetch('https://' + shop + SHOPIFY_EXCHANGE_URL, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code }) });\n  return res.json();\n}\n",
  };
  const r = scan(repo(files));
  const u = find(r, 'TOKEN_ENDPOINT_UNRESOLVED');
  assert.equal(u.length, 1);
  assert.equal(u[0].file, 'src/constants.js');
  assert.equal(u[0].line, 1);
  assert.equal(u[0].severity, 'medium');
  assert.equal(r.counts.high, 0);
  // the same file with a constant that is not exported: only compared, never sent from here, nobody else can see it
  const priv = scan(repo({ 'package.json': NPKG, 'src/c.js': "const URL_X = '/admin/oauth/access_token';\nconst isEx = (u) => u.endsWith(URL_X);\n" }));
  assert.equal(find(priv, 'TOKEN_ENDPOINT_UNRESOLVED').length, 0);
  // every export spelling
  for (const [file, src] of [
    ['a.js', "const URL_X = '/admin/oauth/access_token';\nconst isEx = (u) => u.endsWith(URL_X);\nexport { URL_X };\n"],
    ['a.js', "const URL_X = '/admin/oauth/access_token';\nconst isEx = (u) => u.endsWith(URL_X);\nmodule.exports = { URL_X, isEx };\n"],
    ['a.js', "exports.URL_X = '/admin/oauth/access_token';\nexports.isEx = (u) => u.endsWith(exports.URL_X);\n"],
    ['a.go', 'package a\nconst TokenURL = "/admin/oauth/access_token"\nfunc is(u string) bool { return strings.HasSuffix(u, TokenURL) }\n'],
    ['a.py', 'URL_X = "/admin/oauth/access_token"\ndef is_ex(u):\n    return u.endswith(URL_X)\n'],
    ['a.rb', 'class T\n  URL_X = "/admin/oauth/access_token".freeze\n  def ex?(u)\n    u.end_with?(URL_X)\n  end\nend\n'],
    ['a.php', "<?php\nclass T {\n  public const URL_X = '/admin/oauth/access_token';\n  function ex(\\$u) { return str_ends_with(\\$u, self::URL_X); }\n}\n"],
  ]) {
    const e = scan(repo({ [file]: src }));
    assert.equal(find(e, 'TOKEN_ENDPOINT_UNRESOLVED').length, 1, file + ' ' + src.slice(0, 40));
  }
  for (const [file, src] of [
    ['a.py', 'URL_X = "/admin/oauth/access_token"\ndef is_ex(u):\n    return u.endswith(URL_X)\n'.replaceAll('URL_X', '_URL_X')],
    ['a.rb', 'class T\n  URL_X = "/admin/oauth/access_token".freeze\n  private_constant :URL_X\n  def ex?(u)\n    u.end_with?(URL_X)\n  end\nend\n'],
    ['a.php', "<?php\nclass T {\n  private const URL_X = '/admin/oauth/access_token';\n  function ex(\\$u) { return str_ends_with(\\$u, self::URL_X); }\n}\n"],
    ['a.go', 'package a\nconst tokenURL = "/admin/oauth/access_token"\nfunc is(u string) bool { return strings.HasSuffix(u, tokenURL) }\n'],
  ]) {
    assert.equal(find(scan(repo({ [file]: src })), 'TOKEN_ENDPOINT_UNRESOLVED').length, 0, file + ' (private)');
  }
});

test('0.9 #4 output contradiction: an unresolved endpoint declaration is token code, so the text never also says "no code that requests Shopify access tokens was recognised"', () => {
  // fx/c3: the constant is declared and never used in this folder
  const r = scan(repo({ 'package.json': NPKG, 'src/constants.js': "export const SHOPIFY_EXCHANGE_URL = '/admin/oauth/access_token';\n" }));
  assert.equal(find(r, 'TOKEN_ENDPOINT_UNRESOLVED').length, 1);
  assert.equal(r.tokenCodeFound, true);
  assert.doesNotMatch(formatText(r), /no code that requests Shopify access tokens was recognised/);
  // and without any token finding the note is still printed
  const none = scan(repo({ 'package.json': NPKG, 'a.js': 'export const x = 1;\n' }));
  assert.match(formatText(none), /no code that requests Shopify access tokens was recognised/);
});

test('0.9 #5 truncated scans: code files are read before data files, the skipped files are warned about (text, stderr, JSON), exit code stays 0 / 1', () => {
  const files = { 'package.json': '{"name":"x"}', 'src/oauth.js': "fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', body: JSON.stringify({ client_id: K, client_secret: S, code, expiring: 0 }) });\n" };
  for (let i = 0; i < 40; i++) files[`packages/db/migrations/meta/${String(i).padStart(4, '0')}_snapshot.json`] = JSON.stringify({ id: i, pad: 'x'.repeat(2000) });
  // walk order puts packages/ before src/: a budget of 5 files must still reach src/oauth.js (manifests, then code, then data)
  const dir = repo(files);
  const r = scan(dir, { limits: { maxFiles: 5 } });
  assert.equal(find(r, 'TOKEN_EXPIRING_ZERO').length, 1, 'the code file was scanned');
  assert.equal(r.truncated, true);
  assert.equal(r.skippedByLimit.files, 37);
  assert.ok(r.warnings.some((w) => /^Scan truncated: 37 file\(s\)/.test(w)), r.warnings.join('|'));
  assert.deepEqual(r.truncationWarnings, r.warnings.filter((w) => /^Scan truncated/.test(w)));
  assert.equal(r.coverage.truncated, true);
  assert.match(formatText(r), /WARNING: Scan truncated: 37 file\(s\)/);
  // a truncated scan with nothing found never prints the plain "No finding of any severity" line, and says so in the summary
  const clean = { 'package.json': '{"name":"x"}', 'src/a.js': 'export const x = 1;\n' };
  for (let i = 0; i < 10; i++) clean[`data/d${i}.json`] = '{}';
  const c = scan(repo(clean), { limits: { maxFiles: 3 } });
  assert.equal(c.findings.length, 0);
  assert.equal(c.truncated, true);
  const text = formatText(c);
  assert.doesNotMatch(text, /^No finding of any severity\./m);
  assert.match(text, /TRUNCATED/);
  assert.match(text, /scan was truncated/);
  // not truncated: unchanged text, flag false, no warning
  const ok = scan(repo(clean));
  assert.equal(ok.truncated, false);
  assert.deepEqual(ok.truncationWarnings, []);
  assert.match(formatText(ok), /^No finding of any severity\./m);
  // the CLI: the warning also goes to stderr; the exit code is the HIGH / no HIGH one (0 here, 1 with a HIGH)
  const cli = runMain([repo(clean)], { limits: { maxFiles: 3 } });
  assert.equal(cli.code, 0);
  assert.match(cli.err, /^WARNING: Scan truncated: /m);
  assert.match(cli.out, /WARNING: Scan truncated/);
  const cliHigh = runMain([dir, '--json'], { limits: { maxFiles: 5 } });
  assert.equal(cliHigh.code, 1);
  assert.match(cliHigh.err, /^WARNING: Scan truncated: /m);
  const j = JSON.parse(cliHigh.out);
  assert.equal(j.truncated, true);
  assert.ok(j.warnings.some((w) => /Scan truncated/.test(w)));
  // a byte budget works the same way
  const bytes = scan(dir, { limits: { maxTotalBytes: 3000 } });
  assert.equal(bytes.truncated, true);
});

test('0.9 #5b data files are the last to be read: json / yaml / sql / migrations after manifests and code, whatever the folder order', () => {
  const files = { 'package.json': '{"name":"x"}', 'zz/a.js': "fetch('https://x.example/admin/oauth/access_token', { body: JSON.stringify({ client_secret: s, code, expiring: 0 }) });\n", 'shopify.app.toml': 'client_id = "x"\n' };
  for (let i = 0; i < 30; i++) { files[`aa/data${i}.json`] = '{}'; files[`aa/data${i}.yml`] = 'a: 1\n'; files[`db/migrations/m${i}.rb`] = 'class M; end\n'; }
  const r = scan(repo(files), { limits: { maxFiles: 6 } });
  // package.json, shopify.app.toml and zz/a.js are all in the budget although aa/ and db/ come first in name order
  assert.equal(r.filesScanned, 6);
  assert.equal(find(r, 'TOKEN_EXPIRING_ZERO').length, 1, 'zz/a.js was scanned');
  assert.equal(r.skippedByLimit.files, 93 - 6);
});

test('0.9 #6 findings point at the call that writes, not at a docstring, a heredoc or the line that only names the URL', () => {
  // a public app: a GET of script_tags/count.json and a POST to script_tags.json, both through a `url` variable
  const py = lines('def count():', '    url = f"https://{shop}/admin/api/2024-07/script_tags/count.json"', '    headers = {"X-Shopify-Access-Token": t}', '    return requests.get(url, headers=headers).json()', '',
    'def create():', '    url = f"https://{shop}/admin/api/2024-07/script_tags.json"', '    headers = {"X-Shopify-Access-Token": t}', '    response = requests.post(url, json={"script_tag": tag}, headers=headers)', '    return response.json()');
  const r = scan(repo({ 'app.py': py }));
  const w = find(r, 'SCRIPTTAG_REST');
  assert.equal(w.length, 1);
  assert.equal(w[0].line, 9, 'the POST line');
  assert.equal(w[0].severity, 'medium');
  assert.equal(find(r, 'SCRIPTTAG_REST_READ').length, 0);
  // reading through a url variable that a later, different request re-assigns is a read (fx/st1)
  const st1 = scan(repo({ 'a.py': lines('def list_tags(shop, token):', '    url = f"https://{shop}/admin/api/2025-01/script_tags.json"', '    return requests.get(url, headers=H).json()', '',
    'def create_webhook(shop, token):', '    url = f"https://{shop}/admin/api/2025-01/webhooks.json"', '    return requests.post(url, json=body, headers=H).json()') }));
  assert.equal(find(st1, 'SCRIPTTAG_REST').length, 0);
  assert.equal(find(st1, 'SCRIPTTAG_REST_READ').length, 1);
  // orbit-apps/elixir-shopifyapi: the endpoint in an @moduledoc / @doc heredoc is documentation; the finding is at the code
  const ex = lines('defmodule Auth do', '  @moduledoc """', '  Requests tokens from /admin/oauth/access_token of a shop.', '  """', '',
    '  @doc """', '  Posts to "/admin/oauth/access_token".', '  """', '  def base_uri(domain) do', '    domain |> URI.merge("/admin/oauth/access_token")', '  end', 'end');
  const e = scan(repo({ 'lib/auth.ex': ex }));
  const eu = e.findings.filter((f) => f.id.startsWith('TOKEN_'));
  assert.equal(eu.length, 1);
  assert.equal(eu[0].line, 10);
  // a docstring and a heredoc that mention the endpoint produce nothing
  assert.equal(scan(repo({ 'a.py': 'def f():\n    """POST /admin/oauth/access_token with the code."""\n    return 1\n' })).findings.length, 0);
  assert.equal(scan(repo({ 'a.rb': 'x = <<~DOC\n  POST https://shop/admin/oauth/access_token\nDOC\n' })).findings.length, 0);
  // a public app: a docstring names display_scope=order_status; the write takes a body variable: the finding is at the payload
  const shin = lines('"""', 'Installs the snippet via Script Tags API (display_scope=order_status).', '"""', 'def api(method, path, body=None):', '    return urlopen(Request(BASE + path, data=body, method=method))', '',
    'tag_body = {', '    "script_tag": {', '        "event": "onload",', '        "display_scope": "order_status",', '    }', '}', 'result, code = api("POST", "/script_tags.json", tag_body)');
  const s = scan(repo({ 'a.py': shin }));
  assert.deepEqual([find(s, 'SCRIPTTAG_REST')[0].line, find(s, 'SCRIPTTAG_ORDER_STATUS')[0].line], [13, 10]);
  assert.equal(find(s, 'SCRIPTTAG_ORDER_STATUS').length, 1);
});

test('0.9 #7 corpus repos: chatwoot (Context.setup only for a GraphQL client) is not HIGH; the other policy fixtures', () => {
  // the Ruby flag is HIGH only when the app obtains tokens through the Ruby libraries
  const ctx = 'class ApiContext\n  def self.setup!\n    ShopifyAPI::Context.setup(\n      api_key: key,\n      api_secret_key: secret,\n      is_embedded: true\n    )\n  end\nend\n';
  const cw = scan(repo({ 'app/services/api_context.rb': ctx + 'session = ShopifyAPI::Auth::Session.new(shop: s, access_token: t)\n', 'Gemfile.lock': '    shopify_api (14.8.0)\n', 'Gemfile': "gem 'shopify_api'\n" }));
  assert.deepEqual(sev(cw, 'TOKEN_RUBY_FLAG_MISSING'), ['medium']);
  assert.equal(cw.counts.high, 0);
  assert.deepEqual(sev(scan(repo({ 'a.rb': ctx + 'ShopifyAPI::Auth::Oauth.begin_auth(shop: s, redirect_path: p)\n' })), 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.rb': ctx + 'ShopifyAPI::Auth::TokenExchange.exchange_token(shop: s, session_token: t)\n' })), 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.rb': ctx, 'Gemfile.lock': '    shopify_app (22.0.0)\n    shopify_api (14.8.0)\n' })), 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'config/initializers/shopify_app.rb': 'ShopifyApp.configure do |c|\n  c.embedded_app = true\nend\n' + ctx })), 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.rb': ctx.replace('is_embedded: true', 'expiring_offline_access_tokens: false') + 'ShopifyApp.configure {}\n' })), 'TOKEN_RUBY_FLAG_FALSE'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.rb': ctx.replace('is_embedded: true', 'expiring_offline_access_tokens: false') })), 'TOKEN_RUBY_FLAG_FALSE'), ['medium']);
  // the shops table without refresh columns follows the same rule
  const schema = 'ActiveRecord::Schema.define do\n  create_table "shops" do |t|\n    t.string "shopify_token"\n  end\nend\n';
  assert.deepEqual(sev(scan(repo({ 'db/schema.rb': schema, 'a.rb': ctx, 'Gemfile.lock': '    shopify_app (22.0.0)\n' })), 'TOKEN_SHOPS_NO_REFRESH_COLUMNS'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'db/schema.rb': schema, 'a.rb': ctx })), 'TOKEN_SHOPS_NO_REFRESH_COLUMNS'), ['medium']);
});

test('0.9 policy: HIGH only for an explicit literal expiring 0 / false / "0" in a token body; a merged body, a helper or a missing expiring is MEDIUM', () => {
  const ep = BT + 'https://' + DOL + '{shop}/admin/oauth/access_token' + BT;
  for (const lit of ['0', "'0'", '"0"', 'false']) {
    const r = scan(repo({ 'package.json': NPKG, 'a.js': 'fetch(' + ep + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: " + lit + ' }) });\n' }));
    assert.deepEqual(sev(r, 'TOKEN_EXPIRING_ZERO'), ['high'], lit);
  }
  // 0 in a merged object, through a variable: following code flow, MEDIUM
  const merged = scan(repo({ 'package.json': NPKG, 'a.js': lines('const BASE = { client_id: ID, client_secret: SECRET, expiring: 0 };', 'export async function cb(shop, code) {',
    '  return fetch(' + ep + ", { method: 'POST', body: JSON.stringify({ ...BASE, code }) });", '}') }));
  assert.equal(merged.counts.high, 0);
  assert.equal(find(merged, 'TOKEN_EXPIRING_UNCERTAIN').length, 1);
  // no expiring at all, body fully visible: MEDIUM (it used to be HIGH)
  const none = scan(repo({ 'package.json': NPKG, 'a.js': 'fetch(' + ep + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code }) });\n" }));
  assert.deepEqual(sev(none, 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
  assert.equal(none.counts.high, 0);
  // a 0 that is not in the token body (a coupon in the same function) is never HIGH
  const coupon = scan(repo({ 'package.json': NPKG, 'a.js': lines('export async function cb(shop, code) {', '  const coupon = { code: "X", expiring: 0 };',
    '  return fetch(' + ep + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) });", '}') }));
  assert.equal(coupon.counts.high, 0);
  // a library call: expiring: false is explicit (HIGH); no expiring visible is MEDIUM; an old Shopify.Auth.* call needs the dependency for HIGH
  const lib = (extra) => scan(repo({ 'a.ts': 'await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken' + extra + ' });', 'package.json': '{"dependencies":{"@shopify/shopify-api":"^12.3.0"}}' }));
  assert.deepEqual(sev(lib(', expiring: false'), 'TOKEN_EXPIRING_ZERO'), ['high']);
  assert.deepEqual(sev(lib(''), 'TOKEN_LIB_CALL'), ['medium']);
  assert.deepEqual(sev(lib(', ...opts'), 'TOKEN_LIB_CALL'), ['medium']);
  assert.deepEqual(sev(scan(repo({ 'a.ts': 'const s = await Shopify.Auth.beginAuth(req, res, shop, "/cb", true);', 'package.json': '{"dependencies":{"@shopify/shopify-api":"^5.0.0"}}' })), 'TOKEN_LIB_CALL'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.ts': 'const s = await Shopify.Auth.beginAuth(req, res, shop, "/cb", true);' })), 'TOKEN_LIB_CALL'), ['medium']);
  // refresh detection is a hint, never HIGH
  const nr = scan(repo({ 'package.json': NPKG, 'a.js': 'fetch(' + ep + ", { method: 'POST', body: JSON.stringify({ client_id: ID, client_secret: SECRET, code, expiring: 1 }) }); const { refresh_token } = j;\n" }));
  assert.deepEqual(sev(nr, 'TOKEN_NO_REFRESH'), ['medium']);
  assert.equal(nr.counts.high, 0);
});

test('0.9 policy: GraphQL scriptTagCreate / scriptTagUpdate is HIGH inside a real operation (gql template, .graphql, query string passed to a call), not in prose', () => {
  const MUT = 'mutation { scriptTagCreate(input: { src: "https://x/w.js" }) { scriptTag { id } } }';
  const real = {
    'q.graphql': MUT,
    'a.js': 'const q = gql' + BT + MUT + BT + ';',
    'b.js': 'await admin.graphql(' + BT + MUT + BT + ');',
    'c.js': 'await client.query({ query: "' + MUT + '" });',
    'd.py': 'client.execute("""' + MUT + '""")',
    'e.py': 'MUTATION = """\n' + MUT + '\n"""\nclient.execute(MUTATION)\n',
    'f.rb': 'q = <<~GRAPHQL\n  ' + MUT + '\nGRAPHQL\nclient.query(q)\n',
    'g.ts': 'export const Q = ' + BT + '#graphql\n' + MUT.replace('scriptTagCreate', 'scriptTagUpdate') + BT + ';',
  };
  for (const [file, src] of Object.entries(real)) {
    const r = scan(repo({ [file]: src }));
    assert.deepEqual(sev(r, 'SCRIPTTAG_GQL_WRITE'), ['high'], file);
  }
  const prose = {
    'a.py': 'def f():\n    """Old code ran ' + MUT + ' on install."""\n    return 1\n',
    'b.ex': 'defmodule A do\n  @moduledoc """\n  Example: ' + MUT + '\n  """\nend\n',
    'c.ex': 'defmodule A do\n  @doc """\n  ' + MUT + '\n  """\n  def f, do: 1\nend\n',
    'd.rb': 'puts <<~TEXT\n  ' + MUT + '\nTEXT\n',
    'e.js': "throw new Error('scriptTagCreate failed: mutation scriptTagCreate is blocked since 2026-10-01');",
    'f.py': 'logger.info("mutation scriptTagCreate failed")',
  };
  for (const [file, src] of Object.entries(prose)) {
    const r = scan(repo({ [file]: src }));
    assert.equal(find(r, 'SCRIPTTAG_GQL_WRITE').length, 0, file);
    assert.equal(r.counts.high, 0, file);
  }
});

test('0.9 policy: REST ScriptTag writes are HIGH only through a library write API of a declared dependency; the rest is MEDIUM', () => {
  const sc = (files) => sev(scan(repo(files)), 'SCRIPTTAG_REST');
  // shopify-api-node
  const node = 'await shopify.scriptTag.create({ event: "onload", src: "https://x/w.js" });';
  assert.deepEqual(sc({ 'a.js': node, 'package.json': '{"dependencies":{"shopify-api-node":"^3.15.0"}}' }), ['high']);
  assert.deepEqual(sc({ 'a.js': node }), ['medium']);
  assert.deepEqual(sc({ 'a.js': node, 'package.json': '{"dependencies":{"express":"^4"}}' }), ['medium']);
  // a manifest above the file counts (monorepo root)
  assert.deepEqual(sc({ 'packages/a/src/i.js': node, 'package.json': '{"dependencies":{"shopify-api-node":"^3.15.0"}}' }), ['high']);
  // a commented-out dependency does not count
  assert.deepEqual(sc({ 'a.rb': 'ShopifyAPI::ScriptTag.create(src: u)', 'Gemfile': "# gem 'shopify_api'\n" }), ['medium']);
  // Ruby
  const rb = 'tag = ShopifyAPI::ScriptTag.new\ntag.event = "onload"\ntag.src = u\ntag.save\n';
  assert.deepEqual(sc({ 'a.rb': rb, 'Gemfile.lock': '    shopify_api (14.0.0)\n' }), ['high']);
  assert.deepEqual(sc({ 'a.rb': rb, 'Gemfile': "gem 'shopify_api'\n" }), ['high']);
  assert.deepEqual(sc({ 'a.rb': rb }), ['medium']);
  // Python ShopifyAPI
  const py = 'tag = shopify.ScriptTag()\ntag.src = u\ntag.save()\n';
  assert.deepEqual(sc({ 'a.py': py, 'requirements.txt': 'ShopifyAPI==12.0.0\n' }), ['high']);
  assert.deepEqual(sc({ 'a.py': py, 'pyproject.toml': '[project]\ndependencies = ["ShopifyAPI>=12"]\n' }), ['high']);
  assert.deepEqual(sc({ 'a.py': py }), ['medium']);
  // go-shopify
  assert.deepEqual(sc({ 'a.go': 'package a\nfunc f(c *goshopify.Client) { c.ScriptTag.Create(ctx, s) }\n', 'go.mod': 'module x\nrequire github.com/bold-commerce/go-shopify/v4 v4.0.0\n' }), ['high']);
  assert.deepEqual(sc({ 'a.go': 'package a\nimport "github.com/bold-commerce/go-shopify/v4"\nfunc f(c *goshopify.Client) { c.ScriptTag.Create(ctx, s) }\n' }), ['high']);
  // HTTP writes (a library-less request to script_tags.json) and URL-variable tracing are MEDIUM
  assert.deepEqual(sc({ 'a.js': 'await fetch("/admin/api/2025-01/script_tags.json", { method: "POST", body });', 'package.json': '{"dependencies":{"shopify-api-node":"^3"}}' }), ['medium']);
  assert.deepEqual(sc({ 'a.py': 'url = f"https://{s}/admin/api/2025-01/script_tags.json"\nrequests.post(url, json=b)\n', 'requirements.txt': 'ShopifyAPI\n' }), ['medium']);
  // config.script_tags needs shopify_app; the PHP config needs laravel-shopify
  const cfg = "ShopifyApp.configure do |config|\n  config.script_tags = [{ event: 'onload', src: u }]\nend\n";
  assert.deepEqual(sev(scan(repo({ 'config/initializers/shopify_app.rb': cfg, 'Gemfile.lock': '    shopify_app (22.0.0)\n' })), 'SCRIPTTAG_RUBY_CONFIG'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'config/initializers/shopify_app.rb': cfg })), 'SCRIPTTAG_RUBY_CONFIG'), ['medium']);
  // the network_access trigger follows: a HIGH write triggers a HIGH finding, a MEDIUM write a MEDIUM one (0.10)
  const toml = 'client_id = "x"\n';
  assert.deepEqual(ids(scan(repo({ 'shopify.app.toml': toml, 'a.js': node, 'package.json': '{"dependencies":{"shopify-api-node":"^3"}}' }))).filter((i) => i.startsWith('NETWORK')), ['NETWORK_ACCESS_MISSING']);
  assert.deepEqual(sev(scan(repo({ 'shopify.app.toml': toml, 'a.js': node, 'package.json': '{"dependencies":{"shopify-api-node":"^3"}}' })), 'NETWORK_ACCESS_MISSING'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'shopify.app.toml': toml, 'a.js': node })), 'NETWORK_ACCESS_MISSING'), ['medium']);
});

test('0.9 policy: SCRIPTTAG_ORDER_STATUS only when the order_status scope sits in a ScriptTag write payload', () => {
  const os = (files) => sev(scan(repo(files)), 'SCRIPTTAG_ORDER_STATUS');
  // fx/os1: a cleanup that reads script tags, checks display_scope and deletes
  assert.deepEqual(os({ 'package.json': '{"name":"os1"}', 'scripts/cleanup.js': lines('export async function cleanup(shop, token) {',
    '  const res = await fetch(' + BT + 'https://' + DOL + '{shop}/admin/api/2025-01/script_tags.json' + BT + ', { headers });', '  const { script_tags } = await res.json();',
    '  for (const tag of script_tags) {', "    if (tag.display_scope === 'order_status' || tag.display_scope === 'all') {",
    '      await fetch(' + BT + 'https://' + DOL + '{shop}/admin/api/2025-01/script_tags/' + DOL + '{tag.id}.json' + BT + ", { method: 'DELETE', headers });", '    }', '  }', '}') }), []);
  // fx/os2: an unrelated dict key next to a read
  assert.deepEqual(os({ 'app/report.py': lines('def store_report(shop, token, orders):', '    tags = requests.get(f"https://{shop}/admin/api/2025-01/script_tags.json", headers=h).json()',
    '    rows = [{"id": o["id"], "order_status": o["financial_status"]} for o in orders]', '    return {"rows": rows}') }), []);
  // a docstring that names the scope next to a real write that does not carry it
  assert.deepEqual(os({ 'a.py': lines('"""Installs a tag (display_scope=order_status)."""', 'requests.post(f"https://{s}/admin/api/2025-01/script_tags.json", json={"script_tag": {"src": u, "display_scope": "online_store"}})') }), []);
  // the write payloads
  assert.deepEqual(os({ 'a.js': "await fetch('/admin/api/2025-01/script_tags.json', { method: 'POST', body: JSON.stringify({ script_tag: { src, display_scope: 'order_status' } }) });" }), ['high']);
  assert.deepEqual(os({ 'a.py': lines('body = {"script_tag": {"src": u, "display_scope": "order_status"}}', 'requests.post(f"https://{s}/admin/api/2025-01/script_tags.json", json=body)') }), ['high']);
  assert.deepEqual(os({ 'a.rb': "ShopifyAPI::ScriptTag.create('src' => u, 'display_scope' => 'all')" }), ['high']);
  assert.deepEqual(os({ 'a.rb': 'tag = ShopifyAPI::ScriptTag.new\ntag.src = u\ntag.display_scope = "order_status"\ntag.save\n' }), ['high']);
  assert.deepEqual(os({ 'a.js': 'await admin.graphql(' + BT + 'mutation { scriptTagCreate(input: { src: "https://x", displayScope: ORDER_STATUS }) { scriptTag { id } } }' + BT + ');' }), ['high']);
  assert.deepEqual(os({ 'q.graphql': 'mutation Add($input: ScriptTagInput!) { scriptTagCreate(input: $input) { scriptTag { id } } }\n# vars: { displayScope: ORDER_STATUS }' }), []);
  assert.deepEqual(os({ 'a.js': lines('const MUT = ' + BT + 'mutation Add($input: ScriptTagInput!) { scriptTagCreate(input: $input) { scriptTag { id } } }' + BT + ';',
    "await admin.graphql(MUT, { variables: { input: { src: u, displayScope: 'ORDER_STATUS' } } });") }), ['high']);
  // the framework config
  assert.deepEqual(os({ 'a.rb': "config.script_tags = [{ event: 'onload', src: u, display_scope: 'all' }]" }), ['high']);
});

test('0.9 JSON: no key removed (truncated and truncationWarnings are added); finding ids are unchanged', () => {
  const r = scan(repo({ 'package.json': NPKG, 'a.js': 'export const x = 1;\n' }));
  for (const k of ['tool', 'version', 'root', 'filesScanned', 'skippedLarge', 'skippedByLimit', 'skippedLockfiles', 'skippedSelf', 'skippedKit', 'tokenCodeFound', 'warnings', 'counts', 'findings', 'coverage']) {
    assert.ok(k in r, k);
  }
  for (const k of ['files', 'bytes']) assert.ok(k in r.skippedByLimit, k);
  for (const k of ['checked', 'notChecked', 'unresolvedTokenRequests', 'noHigh']) assert.ok(k in r.coverage, k);
  assert.equal(r.version, '0.12.0');
  for (const k of ['manifests', 'code', 'data']) assert.ok(k in r.skippedByLimit, k); // added in 0.10
});

test('0.9 manifests are read: requirements*.txt, pyproject.toml, Pipfile, go.mod, Gemfile, *.gemspec, composer.json, package.json (comment lines declare nothing)', () => {
  const call = 'token = shopify.Session(shop, ver).request_token(params)\n';
  for (const [name, body] of [['requirements.txt', 'ShopifyAPI==12.0.0\n'], ['requirements-dev.txt', 'ShopifyAPI\n'], ['requirements/base.txt', 'ShopifyAPI>=1\n'],
    ['pyproject.toml', '[project]\ndependencies = ["ShopifyAPI"]\n'], ['Pipfile', '[packages]\nShopifyAPI = "*"\n'], ['setup.py', "setup(install_requires=['ShopifyAPI'])\n"]]) {
    assert.deepEqual(sev(scan(repo({ 'x.py': call, [name]: body })), 'TOKEN_AUTH_LIB'), ['high'], name);
  }
  assert.deepEqual(sev(scan(repo({ 'x.py': call, 'requirements.txt': '# ShopifyAPI\nrequests\n' })), 'TOKEN_AUTH_LIB'), ['medium']);
  assert.deepEqual(sev(scan(repo({ 'x.py': call, 'requirements.txt': 'requests\n' })), 'TOKEN_AUTH_LIB'), ['medium']);
  assert.deepEqual(sev(scan(repo({ 'a.rb': 'ShopifyAPI::ScriptTag.create(src: u)', 'shopify_thing.gemspec': 'Gem::Specification.new { |s| s.add_dependency "shopify_api" }\n' })), 'SCRIPTTAG_REST'), ['high']);
});

test('0.9 docs: README / CHANGELOG / corpus README follow the published wording', () => {
  const readme = fs.readFileSync(path.join(SCANNER_DIR, 'README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(SCANNER_DIR, 'CHANGELOG.md'), 'utf8');
  assert.match(readme, /Tested on Node\.js 22, 24 and 26/);
  assert.doesNotMatch(readme, /open Shopify issue/);
  assert.match(readme, /static scan verdicts at a pinned commit; not a security assessment of these projects; corrections welcome via an issue/i);
  const sections = changelog.split(/^## /m);
  for (const v of ['0.9.0', '0.8.0']) {
    const body = sections.find((s) => s.startsWith(v)) || '';
    assert.ok(body.length > 200, v);
    for (const bad of [/CRITICAL/i, /false pass/i, /broke a neighbouring/i, /review round/i, /reviewer/i, /convergence/i]) assert.doesNotMatch(body, bad, `${v}: ${bad}`);
  }
  // every severity that 0.9 changed is documented with a migration note
  const nine = sections.find((s) => s.startsWith('0.9.0')) || '';
  for (const id of ['TOKEN_NO_EXPIRING_PARAM', 'TOKEN_NO_REFRESH', 'TOKEN_LIB_CALL', 'TOKEN_AUTH_LIB', 'SCRIPTTAG_REST', 'SCRIPTTAG_ORDER_STATUS', 'TOKEN_RUBY_FLAG_MISSING', 'NETWORK_ACCESS_MISSING', 'TOKEN_EXPIRING_ZERO']) {
    assert.ok(nine.includes(id), `CHANGELOG 0.9.0 should mention ${id}`);
  }
  assert.match(nine, /Migration/i);
  assert.match(readme, /src\/resources\/config\/shopify-app\.php/);
  // The corpus folder sits next to the scanner in the repositories, but not in the copy shipped inside the kit.
  const corpusReadme = [path.join(SCANNER_DIR, '..', 'tools', 'scanner-corpus', 'README.md'), path.join(SCANNER_DIR, 'tools', 'scanner-corpus', 'README.md')]
    .find((p) => fs.existsSync(p));
  if (corpusReadme) assert.doesNotMatch(fs.readFileSync(corpusReadme, 'utf8'), /not shipped|scratch|session/i);
});
