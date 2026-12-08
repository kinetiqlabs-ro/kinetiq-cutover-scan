import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan, formatText } from '../kinetiq-cutover-scan.mjs';

// Tests for the 0.10.0 changes. Each rule is tried in the style that Shopify's template and Prettier produce, and each "library API"
// rule is tried with a same-named model of the app's own.

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs10-'));
  TMP_DIRS.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}
const lines = (...l) => l.join('\n') + '\n';
const BT = String.fromCharCode(96);
const find = (r, id) => r.findings.filter((f) => f.id === id);
const sev = (r, id) => find(r, id).map((f) => f.severity);
const TOML = 'client_id = "x"\n[access_scopes]\nscopes = "write_script_tags"\n';
const REMIX = '{"dependencies":{"@shopify/shopify-app-react-router":"^4.0.6"}}';
const SHOPIFY_JS = '{"dependencies":{"@shopify/shopify-api":"^12.3.0"}}';

test('0.10 #1 a GraphQL operation in a string on its own line (Prettier style) is an operation, not a docstring', () => {
  const MUT = 'mutation M($i: ScriptTagInput!) { scriptTagCreate(input: $i) { scriptTag { id } } }';
  // JS / TS template on its own line after `admin.graphql(`, and the same one-line
  const own = lines('export const action = async ({ request }) => {', '  const response = await admin.graphql(', '    ' + BT + '#graphql', '      ' + MUT + BT + ',', '    { variables: { i: { src, displayScope: "ORDER_STATUS" } } },', '  );', '};');
  const r = scan(repo({ 'app/routes/a.tsx': own, 'shopify.app.toml': TOML }));
  assert.deepEqual(sev(r, 'SCRIPTTAG_GQL_WRITE'), ['high']);
  assert.deepEqual(sev(r, 'SCRIPTTAG_ORDER_STATUS'), ['high']);
  assert.deepEqual(sev(r, 'NETWORK_ACCESS_MISSING'), ['high']);
  const one = lines('await admin.graphql(' + BT + MUT + BT + ');');
  assert.deepEqual(sev(scan(repo({ 'a.ts': one })), 'SCRIPTTAG_GQL_WRITE'), ['high']);
  // assigned on its own line, and passed as a later argument
  assert.deepEqual(sev(scan(repo({ 'a.ts': lines('const q =', '  ' + BT + MUT + BT + ';') })), 'SCRIPTTAG_GQL_WRITE'), ['high']);
  assert.deepEqual(sev(scan(repo({ 'a.js': lines('run(x,', '  ' + BT + MUT + BT + ');') })), 'SCRIPTTAG_GQL_WRITE'), ['high']);
  // delete and read, same style
  const del = lines('await admin.graphql(', '  ' + BT + 'mutation { scriptTagDelete(id: "gid://x") { deletedScriptTagId } }' + BT + ',', ');');
  assert.deepEqual(sev(scan(repo({ 'a.ts': del })), 'SCRIPTTAG_DELETE'), ['info']);
  const read = lines('await admin.graphql(', '  ' + BT + 'query { scriptTags(first: 5) { nodes { id } } }' + BT + ',', ');');
  assert.deepEqual(sev(scan(repo({ 'a.ts': read })), 'SCRIPTTAG_GQL_QUERY'), ['low']);
  // Python: a string passed to a call, on its own line
  const py = lines('def create(client, src):', '    return client.execute(', '        """', '        ' + MUT, '        """,', '        {"i": {"src": src}},', '    )');
  assert.deepEqual(sev(scan(repo({ 'a.py': py })), 'SCRIPTTAG_GQL_WRITE'), ['high']);
  // a Python docstring stays prose (bare statement after `def`), also when it names the mutation
  const doc = lines('def create(client):', '    """', '    Runs ' + MUT, '    """', '    return 1');
  assert.deepEqual(find(scan(repo({ 'a.py': doc })), 'SCRIPTTAG_GQL_WRITE'), []);
  // an Elixir @moduledoc stays prose
  const ex = lines('defmodule A do', '  @moduledoc """', '  ' + MUT, '  """', 'end');
  assert.deepEqual(find(scan(repo({ 'a.ex': ex })), 'SCRIPTTAG_GQL_WRITE'), []);
});

test('0.10 #2 a bare ScriptTag model of the app is MEDIUM; a receiver qualified by the library is HIGH', () => {
  const sc = (files) => sev(scan(repo(files)), 'SCRIPTTAG_REST');
  // the app's own models (each with the matching Shopify library declared)
  assert.deepEqual(sc({ 'a.js': 'await ScriptTag.create({ shop, remoteId });\n', 'package.json': SHOPIFY_JS }), ['medium']);
  assert.deepEqual(sc({ 'a.js': 'const doc = new ScriptTag({ shop });\nawait doc.save();\n', 'package.json': SHOPIFY_JS }), ['medium']);
  assert.deepEqual(sc({ 'a.rb': 'ScriptTag.create!(shop_id: 1)\n', 'Gemfile': 'gem "shopify_app"\n' }), ['medium']);
  assert.deepEqual(sc({ 'a.php': '<?php\nScriptTag::create([1]);\n', 'composer.json': '{"require":{"shopify/shopify-api":"^5"}}' }), ['medium']);
  assert.deepEqual(sc({ 'a.py': 'ScriptTag.create(shop=s)\n', 'requirements.txt': 'ShopifyAPI==12.0.0\n' }), ['medium']);
  // qualified by the library
  assert.deepEqual(sc({ 'a.js': 'const t = new shopify.rest.ScriptTag({ session });\nawait t.save();\n', 'package.json': SHOPIFY_JS }), ['high']);
  assert.deepEqual(sc({ 'a.ts': 'await admin.rest.resources.ScriptTag.create({ session });\n', 'package.json': SHOPIFY_JS }), ['high']);
  assert.deepEqual(sc({ 'a.js': 'import { ScriptTag } from "@shopify/shopify-api/rest/admin/2024-10";\nawait ScriptTag.create({ session });\n', 'package.json': SHOPIFY_JS }), ['high']);
  assert.deepEqual(sc({ 'a.rb': 'ShopifyAPI::ScriptTag.create(src: u)\n', 'Gemfile': 'gem "shopify_api"\n' }), ['high']);
  assert.deepEqual(sc({ 'a.py': 'import shopify\ntag = shopify.ScriptTag()\ntag.save()\n', 'requirements.txt': 'ShopifyAPI==12.0.0\n' }), ['high']);
  assert.deepEqual(sc({ 'a.py': 'from shopify import ScriptTag\nScriptTag.create({})\n', 'requirements.txt': 'ShopifyAPI==12.0.0\n' }), ['high']);
  assert.deepEqual(sc({ 'a.php': '<?php\n$t = new Shopify\\Rest\\Admin2024_10\\ScriptTag($session);\n$t->save();\n', 'composer.json': '{"require":{"shopify/shopify-api":"^5"}}' }), ['high']);
  assert.deepEqual(sc({ 'a.php': '<?php\nuse Shopify\\Rest\\Admin2024_10\\ScriptTag;\n$t = new ScriptTag($session);\n$t->save();\n', 'composer.json': '{"require":{"shopify/shopify-api":"^5"}}' }), ['high']);
  // an own model next to a toml: the missing network_access is MEDIUM too
  const r = scan(repo({ 'shopify.app.toml': 'client_id = "x"\n', 'a.js': 'await ScriptTag.create({ shop });\n', 'package.json': SHOPIFY_JS }));
  assert.equal(r.counts.high, 0);
  assert.deepEqual(sev(r, 'NETWORK_ACCESS_MISSING'), ['medium']);
});

test('0.10 #3 TOKEN_SESSION_NO_REFRESH_COLUMNS: HIGH only for the table PrismaSessionStorage uses', () => {
  const storage = (opts) => 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nimport { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";\nexport default shopifyApp({ sessionStorage: new PrismaSessionStorage(prisma' + opts + '), future: { expiringOfflineAccessTokens: true } });\n';
  const model = (name, extra = '') => `model ${name} {\n  id String @id\n  accessToken String\n${extra}}\n`;
  const col = '  refreshToken String?\n';
  const run = (app, schema) => scan(repo({ 'package.json': REMIX, 'app/shopify.server.ts': app, 'prisma/schema.prisma': schema }));
  // default table, columns missing: HIGH
  assert.deepEqual(sev(run(storage(''), model('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
  assert.deepEqual(sev(run(storage(''), model('Session', col)), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), []);
  // custom tableName: the named model matters, an unrelated `model Session` does not
  const custom = storage(', { tableName: "shopifySession" }');
  assert.deepEqual(sev(run(custom, model('ShopifySession', col) + model('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), []);
  assert.deepEqual(sev(run(custom, model('ShopifySession') + model('Session', col)), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
  // a table name that is not a literal cannot be tied to a model: MEDIUM
  assert.deepEqual(sev(run(storage(', { tableName: process.env.T }'), model('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  // another storage, and a Session model of something else: MEDIUM
  const redis = 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nexport default shopifyApp({ sessionStorage: new RedisSessionStorage(url), future: { expiringOfflineAccessTokens: true } });\n';
  assert.deepEqual(sev(run(redis, model('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
});

test('0.10 #4 shopifyApp() options that come through a variable, an import or a spread are MEDIUM, a literal object without the flag is HIGH', () => {
  const app = (body) => scan(repo({ 'package.json': REMIX, 'app/shopify.server.ts': 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\n' + body }));
  assert.deepEqual(sev(app('const s = shopifyApp({ apiKey: k, future: { ...FLAGS } });\n'), 'TOKEN_FLAG_DYNAMIC'), ['medium']);
  assert.deepEqual(sev(app('import { appConfig } from "@acme/config";\nconst s = shopifyApp(appConfig);\n'), 'TOKEN_FLAG_DYNAMIC'), ['medium']);
  assert.deepEqual(sev(app('const s = shopifyApp({ ...baseConfig, apiKey: k });\n'), 'TOKEN_FLAG_DYNAMIC'), ['medium']);
  for (const high of ['const s = shopifyApp({ apiKey: k });\n', 'const s = shopifyApp();\n',
    'const s = shopifyApp({ apiKey: k, ...(process.env.D ? { customShopDomains: [process.env.D] } : {}) });\n']) {
    assert.deepEqual(sev(app(high), 'TOKEN_FLAG_MISSING'), ['high'], high);
  }
});

test('0.10 #5 the framework script tags config counts only in the file the framework reads', () => {
  const laravel = { 'composer.json': '{"require":{"kyon147/laravel-shopify":"^25.2"}}', '.env.example': 'SHOPIFY_EXPIRING_OFFLINE_TOKENS=true\n' };
  const json = '<?php\nreturn response()->json([\'script_tags\' => [\'count\' => 3]]);\n';
  assert.deepEqual(sev(scan(repo({ ...laravel, 'app/Http/Controllers/C.php': json })), 'SCRIPTTAG_RUBY_CONFIG'), []);
  const cfg = "<?php\nreturn [\n  'scripttags' => [ ['src' => 'https://x/w.js'] ],\n];\n";
  assert.deepEqual(sev(scan(repo({ ...laravel, 'config/shopify-app.php': cfg })), 'SCRIPTTAG_RUBY_CONFIG'), ['high']);
  assert.deepEqual(sev(scan(repo({ ...laravel, 'app/Other.php': cfg })), 'SCRIPTTAG_RUBY_CONFIG'), []);
  assert.deepEqual(sev(scan(repo({ 'a.js': 'config.script_tags = [1];\n' })), 'SCRIPTTAG_RUBY_CONFIG'), []);
});

test('0.10 #6 the order_status payload of a class-style write: no stray window, attributes set on the variable count', () => {
  const os = (files) => sev(scan(repo(files)), 'SCRIPTTAG_ORDER_STATUS');
  const GEM = { 'Gemfile': 'gem "shopify_api"\n' };
  // an unrelated key far from a write without parentheses is not a payload
  assert.deepEqual(os({ ...GEM, 'a.rb': lines('def install', '  tag = ShopifyAPI::ScriptTag.new', '  tag.src = u', '  tag.save!', 'end', '', 'def row(o)', '  { id: o.id, order_status: o.financial_status }', 'end') }), []);
  // the documented style: new(session: s), then attributes
  assert.deepEqual(os({ ...GEM, 'a.rb': lines('def install(session)', '  script_tag = ShopifyAPI::ScriptTag.new(session: session)', '  script_tag.src = u', '  script_tag.display_scope = "order_status"', '  script_tag.save!', 'end') }), ['high']);
  assert.deepEqual(os({ 'requirements.txt': 'ShopifyAPI==12.0.0\n', 'a.py': lines('def install():', '    tag = shopify.ScriptTag()', '    tag.src = u', '    tag.display_scope = "order_status"', '    tag.save()') }), ['high']);
  assert.deepEqual(os({ 'package.json': SHOPIFY_JS, 'a.js': lines('export async function f(shopify, session) {', '  const t = new shopify.rest.ScriptTag({ session });', '  t.display_scope = "order_status";', '  await t.save();', '}') }), ['high']);
  // arguments without parentheses (Ruby), also over a continued line
  assert.deepEqual(os({ ...GEM, 'a.rb': 'ShopifyAPI::ScriptTag.create src: u,\n  display_scope: "order_status"\n' }), ['high']);
  // a comparison on the variable is not a payload
  assert.deepEqual(os({ ...GEM, 'a.rb': lines('def f(s)', '  tag = ShopifyAPI::ScriptTag.find(1)', '  tag.destroy if tag.display_scope == "order_status"', 'end') }), []);
});

test('0.10 #7 the truncation warning counts the skipped files by class and says how many are code', () => {
  const files = { 'package.json': '{"name":"x"}', 'shopify.app.toml': 'client_id = "x"\n' };
  for (let i = 0; i < 5; i++) files[`src/f${i}.js`] = 'export const x = 1;\n';
  for (let i = 0; i < 3; i++) files[`data/d${i}.json`] = '{}\n';
  const r = scan(repo(files), { limits: { maxFiles: 4 } });
  assert.equal(r.truncated, true);
  assert.equal(r.skippedByLimit.files, 6);
  assert.equal(r.skippedByLimit.manifests, 0);
  assert.equal(r.skippedByLimit.code, 3);
  assert.equal(r.skippedByLimit.data, 3);
  const w = r.truncationWarnings.join('\n');
  assert.match(w, /3 code files skipped/);
  assert.match(w, /3 data files skipped/);
  assert.match(w, /Findings in the skipped code and config files are missing/);
  assert.doesNotMatch(w, /mostly data/);
  assert.doesNotMatch(w, /\(0 MB\)/);
  assert.match(formatText(r), /3 code files skipped/);
  // only data skipped
  const d = scan(repo({ 'package.json': '{"name":"x"}', 'data/a.json': '{}\n', 'data/b.json': '{}\n' }), { limits: { maxFiles: 1 } });
  assert.match(d.truncationWarnings.join('\n'), /0 code files skipped.*Only data files were skipped/);
});

test('0.10 #8 a manifest declares a library only in a dependency section', () => {
  const tags = 'export const add = (shop) => myClient(shop).scriptTag.create({ src: u });\n';
  const sc = (pkg) => sev(scan(repo({ 'package.json': pkg, 'src/t.js': tags })), 'SCRIPTTAG_REST');
  assert.deepEqual(sc('{"keywords":["shopify-api-node"],"description":"like shopify-api-node","dependencies":{"got":"^14"}}'), ['medium']);
  assert.deepEqual(sc('{"dependencies":{"shopify-api-node":"^3.15.0"}}'), ['high']);
  assert.deepEqual(sc('{"devDependencies":{"shopify-api-node":"^3.15.0"}}'), ['high']);
  // Python: an optional extra is not a dependency of the app
  const call = 'token = shopify.Session(shop, ver).request_token(params)\n';
  const py = (manifest) => sev(scan(repo({ ...manifest, 'a.py': call })), 'TOKEN_AUTH_LIB');
  assert.deepEqual(py({ 'pyproject.toml': '[project]\nname = "b"\ndependencies = ["requests"]\n[project.optional-dependencies]\nlegacy = ["ShopifyAPI==8.0.0"]\n' }), ['medium']);
  assert.deepEqual(py({ 'pyproject.toml': '[project]\nname = "b"\ndependencies = ["ShopifyAPI>=12"]\n' }), ['high']);
  assert.deepEqual(py({ 'requirements.txt': 'ShopifyAPI==12.0.0\n' }), ['high']);
  // Gemfile: only gem lines
  const rb = (gemfile) => sev(scan(repo({ 'Gemfile': gemfile, 'a.rb': 'ShopifyAPI::ScriptTag.create(src: u)\n' })), 'SCRIPTTAG_REST');
  assert.deepEqual(rb('source "https://rubygems.org"\n# shopify_api\n'), ['medium']);
  assert.deepEqual(rb('gem "shopify_api", "~> 14.0"\n'), ['high']);
});

test('0.10 #9 ShopifyApp as a string literal is not use of shopify_app', () => {
  const setup = 'ShopifyAPI::Context.setup(api_key: k, api_secret_key: s, scope: "read_products", is_private: false, is_embedded: true, api_version: "2025-10")\n';
  const own = scan(repo({ 'Gemfile': 'gem "shopify_api", "~> 16.0"\n', 'config/shopify.rb': setup, 'app/o.rb': 'APP_NAME = "ShopifyApp"\n' }));
  assert.deepEqual(sev(own, 'TOKEN_RUBY_FLAG_MISSING'), ['medium']);
  const real = scan(repo({ 'Gemfile': 'gem "shopify_api", "~> 16.0"\n', 'config/shopify.rb': setup, 'config/initializers/shopify_app.rb': 'ShopifyApp.configure do |config|\n  config.api_key = k\nend\n' }));
  assert.deepEqual(sev(real, 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
});

test('0.10 #10 app folders are resolved by nearest ancestor: nested apps, many apps', () => {
  // nested: the inner app keeps its own flag, the outer app its own
  const app = (flag) => 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nexport default shopifyApp({ future: { expiringOfflineAccessTokens: ' + flag + ' } });\n';
  const r = scan(repo({ 'package.json': REMIX, 'app/shopify.server.ts': app('true'), 'apps/inner/package.json': REMIX, 'apps/inner/app/shopify.server.ts': app('false') }));
  assert.deepEqual(r.findings.filter((f) => f.id === 'TOKEN_FLAG_FALSE').map((f) => f.file), ['apps/inner/app/shopify.server.ts']);
  assert.deepEqual(find(r, 'TOKEN_FLAG_OK').map((f) => f.file), ['app/shopify.server.ts']);
  // many apps stay fast enough to finish (a quadratic walk over the roots took 40 s for 4,000)
  const files = {};
  for (let i = 0; i < 600; i++) { files[`apps/a${i}/package.json`] = '{"name":"a' + i + '"}'; files[`apps/a${i}/src/x.js`] = 'export const x = ' + i + ';\n'; }
  const t0 = Date.now();
  scan(repo(files));
  assert.ok(Date.now() - t0 < 60_000);
});

test('0.10 docs: the changelog entry has a migration note, and the free scanner does not name the kit as a product', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const changelog = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  const src = fs.readFileSync(path.join(dir, 'kinetiq-cutover-scan.mjs'), 'utf8');
  const entry = changelog.split(/^## /m).find((s) => s.startsWith('0.10.0')) || '';
  assert.ok(entry.length > 500);
  assert.match(entry, /Migration note for CI users/);
  for (const id of ['SCRIPTTAG_REST', 'TOKEN_SESSION_NO_REFRESH_COLUMNS', 'TOKEN_FLAG_DYNAMIC', 'NETWORK_ACCESS_MISSING', 'SCRIPTTAG_RUBY_CONFIG']) assert.ok(entry.includes(id), id);
  for (const bad of [/CRITICAL/i, /false pass/i, /review round/i, /reviewer/i]) assert.doesNotMatch(entry, bad);
  assert.doesNotMatch(readme, /\bpaid\b/i);
  assert.doesNotMatch(src, /\bpaid\b/i);
  assert.doesNotMatch(readme, /HIGH only when no refresh request exists at all/);
});
