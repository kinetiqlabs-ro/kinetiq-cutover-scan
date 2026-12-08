import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan, nearestRootIn } from '../kinetiq-cutover-scan.mjs';

// Tests for the 0.11.0 changes. Each fix is tried in its sibling forms (other languages, other packages that expose the same API,
// heredocs as well as docstrings).

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs11-'));
  TMP_DIRS.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}
const lines = (...l) => l.join('\n') + '\n';
const find = (r, id) => r.findings.filter((f) => f.id === id);
const sev = (r, id) => find(r, id).map((f) => f.severity);
const TOML = 'client_id = "x"\n[access_scopes]\nscopes = "write_script_tags"\n';
const MUT = 'mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }';

test('0.11 #1 REST resources of the template packages (remix, react-router, express) are a library write API', () => {
  const route = lines('export const action = async ({ request }) => {', '  const { admin, session } = await authenticate.admin(request);', '  const tag = new admin.rest.resources.ScriptTag({ session });', '  tag.src = "https://cdn.example.com/w.js";', '  await tag.save({ update: true });', '};');
  for (const pkg of ['@shopify/shopify-app-remix', '@shopify/shopify-app-react-router', '@shopify/shopify-app-express']) {
    const r = scan(repo({ 'package.json': `{"dependencies":{"${pkg}":"^6.0.0"}}`, 'shopify.app.toml': TOML, 'app/routes/a.tsx': route }));
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['high'], pkg);
    assert.deepEqual(sev(r, 'NETWORK_ACCESS_MISSING'), ['high'], pkg);
  }
  // no package of the family declared: not judged as the library's
  const none = scan(repo({ 'package.json': '{"dependencies":{"express":"^4"}}', 'shopify.app.toml': TOML, 'app/routes/a.tsx': route }));
  assert.deepEqual(sev(none, 'SCRIPTTAG_REST'), ['medium']);
});

test('0.11 #2 an extra such as "uvicorn[standard]" does not cut a dependency section short', () => {
  const call = 'import shopify\ntoken = shopify.Session(shop, ver).request_token(params)\n';
  const py = (manifest) => sev(scan(repo({ ...manifest, 'a.py': call })), 'TOKEN_AUTH_LIB');
  assert.deepEqual(py({ 'pyproject.toml': '[project]\nname = "b"\ndependencies = [\n  "uvicorn[standard]>=0.30",\n  "ShopifyAPI>=12.0",\n]\n' }), ['high']);
  assert.deepEqual(py({ 'pyproject.toml': '[project]\nname = "b"\ndependencies = ["httpx[http2]", "ShopifyAPI>=12"]\n' }), ['high']);
  assert.deepEqual(py({ 'pyproject.toml': '[project]\nname = "b"\ndependencies = [\n  "a[x]",  # see [docs] ]\n  \'ShopifyAPI>=12\',\n]\n' }), ['high']);
  assert.deepEqual(py({ 'setup.py': 'setup(name="b", install_requires=["requests[security]>=2", "ShopifyAPI>=12"])\n' }), ['high']);
  // the optional extra stays out, also after an extra in the main list
  assert.deepEqual(py({ 'pyproject.toml': '[project]\ndependencies = ["uvicorn[standard]"]\n[project.optional-dependencies]\nold = ["ShopifyAPI==8.0.0"]\n' }), ['medium']);
  // Gemfile: `gem('shopify_api')` with parentheses is a declaration
  const rb = sev(scan(repo({ 'Gemfile': "gem('shopify_api', '~> 13.0')\n", 'a.rb': 'ShopifyAPI::ScriptTag.create(src: u)\n' })), 'SCRIPTTAG_REST');
  assert.deepEqual(rb, ['high']);
});

test('0.11 #3 only a spread directly in the options (or in `future`) makes a missing flag uncertain', () => {
  const app = (body) => scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-app-react-router":"^4.0.6"}}', 'app/shopify.server.ts': 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nexport default shopifyApp({\n' + body + '\n});\n' }));
  for (const body of ['  scopes: [...BASE, "x"],', '  webhooks: {\n    ...handlers\n  },', '  hooks: { afterAuth: async ({ session }) => { await track({ ...session }); } },', '  billing: { ...PLANS },', '  scopes: ["a"].concat([...more]),']) {
    const r = app(body);
    assert.deepEqual(sev(r, 'TOKEN_FLAG_MISSING'), ['high'], body);
    assert.deepEqual(find(r, 'TOKEN_FLAG_DYNAMIC'), [], body);
  }
  for (const body of ['  ...baseConfig(),', '  ...base,', '  scopes: [...BASE],\n  ...rest,', '  future: { ...FLAGS },']) {
    const r = app(body);
    assert.deepEqual(sev(r, 'TOKEN_FLAG_DYNAMIC'), ['medium'], body);
    assert.deepEqual(find(r, 'TOKEN_FLAG_MISSING'), [], body);
  }
});

test('0.11 #3b Ruby Context.setup: options through a double splat or a variable are MEDIUM, a literal list without the flag is HIGH', () => {
  const rb = (setup) => scan(repo({ 'Gemfile': "gem 'shopify_app', '~> 23.0'\n", 'config/initializers/shopify_api.rb': setup }));
  assert.deepEqual(sev(rb('ShopifyAPI::Context.setup(**SHOPIFY_OPTS)\n'), 'TOKEN_RUBY_FLAG_DYNAMIC'), ['medium']);
  assert.deepEqual(sev(rb('ShopifyAPI::Context.setup(opts)\n'), 'TOKEN_RUBY_FLAG_DYNAMIC'), ['medium']);
  assert.deepEqual(find(rb('ShopifyAPI::Context.setup(**SHOPIFY_OPTS)\n'), 'TOKEN_RUBY_FLAG_MISSING'), []);
  assert.deepEqual(sev(rb('ShopifyAPI::Context.setup(api_key: k, api_secret_key: s, scope: "x", api_version: "2025-10")\n'), 'TOKEN_RUBY_FLAG_MISSING'), ['high']);
  assert.deepEqual(sev(rb('ShopifyAPI::Context.setup(api_key: k, expiring_offline_access_tokens: false)\n'), 'TOKEN_RUBY_FLAG_FALSE'), ['high']);
});

test('0.11 #4 a GraphQL string on its own line after `[`, `"key":`, `|>` or as a heredoc argument is an operation, a docstring is not', () => {
  const high = (rel, body, extra = {}) => sev(scan(repo({ [rel]: body, ...extra })), 'SCRIPTTAG_GQL_WRITE');
  assert.deepEqual(high('a.py', lines('QUERIES = [', '    """', '    ' + MUT, '    """,', ']')), ['high']);
  assert.deepEqual(high('a.py', lines('payload = {', '    "query":', '        """', '        ' + MUT, '        """,', '}')), ['high']);
  assert.deepEqual(high('a.ex', lines('defmodule A do', '  def f(shop) do', '    """', '    ' + MUT, '    """', '    |> graphql(shop)', '  end', 'end')), ['high']);
  assert.deepEqual(high('a.php', lines('<?php', '$client->query(', '    <<<QUERY', '    ' + MUT, '    QUERY', ');')), ['high']);
  assert.deepEqual(high('a.rb', lines('client.query(', '  <<~GRAPHQL', '    ' + MUT, '  GRAPHQL', ')')), ['high']);
  assert.deepEqual(high('a.rb', lines('client.query <<~GRAPHQL', '  ' + MUT, 'GRAPHQL')), ['high']);
  // prose stays prose
  assert.deepEqual(high('a.py', lines('class A:', '    def f(self):', '        """Used to run:', '        ' + MUT, '        """', '        return 1')), []);
  assert.deepEqual(high('a.py', lines('def f(', '    shop,', '):', '    """', '    ' + MUT, '    """')), []);
  assert.deepEqual(high('a.rb', lines('puts <<~QUERY', '  Old code ran this:', '  ' + MUT, 'QUERY')), []);
  assert.deepEqual(high('a.php', lines('<?php', 'echo <<<TEXT', '  Old code ran this:', '  ' + MUT, 'TEXT;')), []);
  assert.deepEqual(high('a.ts', 'export const P = `You are a migration assistant. Old apps ran\n' + MUT + '\nand must stop.`;\n'), []);
});

test('0.11 #5 an explicit expiring of 0 in a Go / C# struct literal with the client secret and the code is HIGH', () => {
  const go = (exp) => lines('package app', 'func f(shop, code string) {', '\tbody := Payload{', '\t\tClientID: id,', '\t\tClientSecret: secret,', '\t\tCode: code,', '\t\tExpiring: ' + exp + ',', '\t}', '\tpost("https://"+shop+"/admin/oauth/access_token", body)', '}');
  assert.deepEqual(sev(scan(repo({ 'a.go': go(0) })), 'TOKEN_EXPIRING_ZERO'), ['high']);
  assert.deepEqual(find(scan(repo({ 'a.go': go(1) })), 'TOKEN_EXPIRING_ZERO'), []);
  const cs = lines('var body = new TokenRequest {', '  ClientId = id,', '  ClientSecret = secret,', '  Code = code,', '  Expiring = 0,', '};', 'Post("https://" + shop + "/admin/oauth/access_token", body);');
  assert.deepEqual(sev(scan(repo({ 'A.cs': cs })), 'TOKEN_EXPIRING_ZERO'), ['high']);
  // an `Expiring: 0` of another struct is not a token request
  const coupon = lines('package app', 'func c() Coupon {', '\treturn Coupon{', '\t\tName: "x",', '\t\tExpiring: 0,', '\t}', '}');
  assert.deepEqual(find(scan(repo({ 'a.go': coupon })), 'TOKEN_EXPIRING_ZERO'), []);
});

test('0.11 #6 an ORM model named ScriptTag, or an aliased import, is not the library write API', () => {
  const node = (body, pkg = '{"dependencies":{"shopify-api-node":"^3.12.0","@prisma/client":"^5"}}') => scan(repo({ 'package.json': pkg, 'shopify.app.toml': TOML, 'a.js': body }));
  const prisma = node(lines('import { PrismaClient } from "@prisma/client";', 'const prisma = new PrismaClient();', 'await prisma.scriptTag.create({ data: { shop, src } });'));
  assert.deepEqual(sev(prisma, 'SCRIPTTAG_REST'), ['medium']);
  assert.deepEqual(sev(prisma, 'NETWORK_ACCESS_MISSING'), ['medium']);
  assert.deepEqual(sev(node('export const m = (id) => db.scriptTag.update({ where: { id }, data: { removed: true } });\n'), 'SCRIPTTAG_REST'), ['medium']);
  // the shopify-api-node client stays HIGH, also in a file that uses Prisma
  const both = node(lines('import Shopify from "shopify-api-node";', 'import { PrismaClient } from "@prisma/client";', 'const shopify = new Shopify({ shopName: s, accessToken: t });', 'await shopify.scriptTag.create({ event: "onload", src: u });'));
  assert.deepEqual(sev(both, 'SCRIPTTAG_REST'), ['high']);
  // Go: an Ent builder has no argument, go-shopify takes the object
  const goMod = 'module x\nrequire github.com/bold-commerce/go-shopify/v4 v4.6.0\n';
  assert.deepEqual(sev(scan(repo({ 'go.mod': goMod, 'a.go': 'func f(ctx context.Context, c *ent.Client) { c.ScriptTag.Create().SetSrc(s).Save(ctx) }\n' })), 'SCRIPTTAG_REST'), ['medium']);
  assert.deepEqual(sev(scan(repo({ 'go.mod': goMod, 'a.go': 'func f(ctx context.Context, c *goshopify.Client) { c.ScriptTag.Create(ctx, goshopify.ScriptTag{Src: s}) }\n' })), 'SCRIPTTAG_REST'), ['high']);
  // aliased imports: the class named ScriptTag is the app's own
  const ts = lines('import type { ScriptTag as ShopifyScriptTag } from "@shopify/shopify-api/rest/admin/2024-07/script_tag";', 'import ScriptTag from "../models/script-tag";', 'await ScriptTag.create({ shop, src });');
  assert.deepEqual(sev(scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11"}}', 'a.ts': ts })), 'SCRIPTTAG_REST'), ['medium']);
  const php = lines('<?php', 'use App\\Models\\ScriptTag;', 'use Shopify\\Rest\\Admin2024_10\\ScriptTag as ShopifyScriptTag;', 'ScriptTag::create([\'src\' => $s]);');
  assert.deepEqual(sev(scan(repo({ 'composer.json': '{"require":{"shopify/shopify-api":"^5"}}', 'a.php': php })), 'SCRIPTTAG_REST'), ['medium']);
  const py = lines('from shopify import ScriptTag as ShopifyScriptTag', 'from app.models import ScriptTag', 'ScriptTag.create(shop=s, src=u)');
  assert.deepEqual(sev(scan(repo({ 'requirements.txt': 'ShopifyAPI==12.4.0\n', 'a.py': py })), 'SCRIPTTAG_REST'), ['medium']);
  // the class imported without a rename is the library's
  const real = lines('import { ScriptTag } from "@shopify/shopify-api/rest/admin/2024-07/script_tag";', 'await ScriptTag.create({ src });');
  assert.deepEqual(sev(scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11"}}', 'a.ts': real })), 'SCRIPTTAG_REST'), ['high']);
});

test('0.11 #7 PrismaSessionStorage: options in a variable or spread, a table name that is not a literal, a `}` inside a default, a late model', () => {
  const app = (storage, schema) => scan(repo({
    'package.json': '{"dependencies":{"@shopify/shopify-app-react-router":"^4.0.6","@shopify/shopify-app-session-storage-prisma":"^8.0.0"}}',
    'app/shopify.server.ts': 'import { shopifyApp } from "@shopify/shopify-app-react-router/server";\nimport { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";\nexport default shopifyApp({ sessionStorage: ' + storage + ', future: { expiringOfflineAccessTokens: true } });\n',
    'prisma/schema.prisma': schema,
  }));
  const noRefresh = (name) => `model ${name} {\n  id String @id\n  shop String\n  accessToken String\n}\n`;
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma, storageOptions)', noRefresh('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma, { ...opts })', noRefresh('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma, { tableName: TABLE })', noRefresh('ShopifySession')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma)', noRefresh('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma, { connectionRetries: 2 })', noRefresh('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
  // a `}` inside an @default string does not end the model before refreshToken
  const brace = 'model Session {\n  id String @id\n  meta Json @default("{}")\n  refreshToken String?\n  refreshTokenExpires DateTime?\n}\n';
  assert.deepEqual(find(app('new PrismaSessionStorage(prisma)', brace), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), []);
  // the Session model after 300 other models
  let big = '';
  for (let i = 0; i < 300; i++) big += `model M${i} {\n  id Int @id\n}\n\n`;
  assert.deepEqual(sev(app('new PrismaSessionStorage(prisma)', big + noRefresh('Session')), 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
});

test('0.11 #8 order_status: a key is not a scope; the object may be kept on `self` / `this` / `@`', () => {
  const key = lines('const tag = new shopify.rest.ScriptTag({ session });', 'tag.src = "https://cdn.example.com/w.js";', 'await tag.save({ update: true });', 'log(tag.id, { order_status: order.financial_status });');
  const r = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11"}}', 'a.js': key }));
  assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['high']);
  assert.deepEqual(find(r, 'SCRIPTTAG_ORDER_STATUS'), []);
  const status = (rel, body, extra) => sev(scan(repo({ [rel]: body, ...extra })), 'SCRIPTTAG_ORDER_STATUS');
  assert.deepEqual(status('a.py', lines('class I:', '    def run(self):', '        self.tag = shopify.ScriptTag()', '        self.tag.display_scope = "order_status"', '        self.tag.save()'), { 'requirements.txt': 'ShopifyAPI==12.4.0\n' }), ['high']);
  assert.deepEqual(status('a.js', lines('class I {', '  async run(shopify, session) {', '    this.tag = new shopify.rest.ScriptTag({ session });', '    this.tag.display_scope = "order_status";', '    await this.tag.save();', '  }', '}'), { 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11"}}' }), ['high']);
  assert.deepEqual(status('a.rb', lines('class I', '  def call(s)', '    @tag = ShopifyAPI::ScriptTag.new(session: s)', "    @tag.display_scope = 'order_status'", '    @tag.save!', '  end', 'end'), { 'Gemfile': "gem 'shopify_api'\n" }), ['high']);
});

test('0.11 #9 Ruby: a session built from the stored token column outside with_shopify_session is MEDIUM TOKEN_RAW_SESSION_USE', () => {
  const gem = { 'Gemfile': "gem 'shopify_app', '~> 23.0'\n" };
  const job = lines('class SyncJob < ApplicationJob', '  def perform(shop)', '    session = ShopifyAPI::Auth::Session.new(shop: shop.shopify_domain, access_token: shop.shopify_token)', '    ShopifyAPI::Product.all', '  end', 'end');
  assert.deepEqual(sev(scan(repo({ ...gem, 'app/jobs/sync_job.rb': job })), 'TOKEN_RAW_SESSION_USE'), ['medium']);
  const rocket = lines('class C', '  def build(shop)', '    ShopifyAPI::Auth::Session.new(:shop => shop.domain, :access_token => shop.shopify_token)', '  end', 'end');
  assert.deepEqual(sev(scan(repo({ ...gem, 'app/c.rb': rocket })), 'TOKEN_RAW_SESSION_USE'), ['medium']);
  const ok = lines('class SyncJob < ApplicationJob', '  def perform(shop)', '    shop.with_shopify_session do', '      ShopifyAPI::Product.all', '    end', '  end', 'end');
  assert.deepEqual(find(scan(repo({ ...gem, 'app/jobs/sync_job.rb': ok })), 'TOKEN_RAW_SESSION_USE'), []);
  // a migration that adds the column is not use of it
  const migration = lines('class AddToken < ActiveRecord::Migration[7.1]', '  def change', '    add_column :shops, :shopify_token, :string', '  end', 'end');
  assert.deepEqual(find(scan(repo({ ...gem, 'db/migrate/1_add_token.rb': migration })), 'TOKEN_RAW_SESSION_USE'), []);
});

test('0.11 performance: a 1 MB file with 500 ScriptTag usages is scanned in about a second (0.10.0 took half a minute)', () => {
  // `ScriptTag.create({ src })` lines without a quote or `;`: the import check of 0.10.0 ran over the whole file once per usage
  const body = 'ScriptTag.create({ src })\n'.repeat(38_000).slice(0, 990_000);
  const dir = repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^11"}}', 'big.js': body, 'big2.js': 'new ScriptTag({ session, src })\n'.repeat(30_000).slice(0, 990_000) });
  // a measurement that looks slow is repeated (a stall of a loaded machine breaks one run, a quadratic scan breaks all of them)
  const times = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const r = scan(dir);
    times.push(Date.now() - t0);
    assert.ok(r.filesScanned >= 2);
    if (times[i] < 2000) return;
  }
  assert.fail(`scan took ${times.join(', ')} ms`);
});

test('0.11 robustness: the app folder of a file 10,000 folders deep is found without recursion', () => {
  // in memory: the folder chain is a string, so the depth does not depend on what the file system allows
  const deep = Array(10_000).fill('a').join('/');
  const roots = new Set(['', 'a', deep.slice(0, 2 * 5_000 - 1)]);
  const of = nearestRootIn(roots);
  assert.equal(of(deep + '/x.js'), deep.slice(0, 2 * 5_000 - 1));
  assert.equal(of('a/b/x.js'), 'a');
  assert.equal(of('x.js'), '');
  assert.equal(nearestRootIn(new Set())(deep + '/x.js'), '');
});

// Slow on some file systems (about a minute on Windows), so it runs only when KCS_DEEP_TEST=1; the in-memory test above covers the logic.
test('0.11 robustness: a chain of nested folders (up to 10,000 deep) does not crash the scan', { timeout: 600_000, skip: process.env.KCS_DEEP_TEST !== '1' && 'set KCS_DEEP_TEST=1 to run (slow)' }, (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scs11-deep-'));
  let p = base, depth = 0;
  // removed one folder at a time, from the bottom: fs.rmSync recurses and overflows its own stack on Node 22 at about 3,700 levels
  const cleanup = () => {
    try { fs.rmSync(path.join(p, 'x.js'), { force: true }); fs.rmSync(path.join(base, 'package.json'), { force: true }); } catch { /* best effort */ }
    for (let i = 0, q = p; i < depth && q !== base; i++, q = path.dirname(q)) { try { fs.rmdirSync(q); } catch { break; } }
    fs.rmSync(base, { recursive: true, force: true });
  };
  t.after(cleanup);
  // One folder at a time. Making a path that long takes quadratic time in the file system (about 20 seconds for 3,000 levels on a Windows
  // laptop with a virus scanner), so the chain stops growing after 45 seconds; on an ordinary disk it reaches 10,000 well before that.
  const t0 = Date.now();
  try {
    while (depth < 10_000 && (depth % 100 !== 0 || Date.now() - t0 < 45_000)) { p = path.join(p, 'a'); fs.mkdirSync(p); depth++; }
  } catch (e) {
    if (depth === 0 || (e.code !== 'ENAMETOOLONG' && e.code !== 'ENOENT')) throw e;
    // the file system's own path limit (Linux: 4,096 characters)
  }
  if (depth < 200) { t.skip(`this file system does not allow a path of that length (reached ${depth} levels)`); return; }
  t.diagnostic(`chain of ${depth} nested folders`);
  fs.writeFileSync(path.join(p, 'x.js'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(base, 'package.json'), '{"name":"x"}');
  const r = scan(base);
  assert.ok(r.filesScanned >= 1);
});

test('0.11 docs: changelog entry, no "paid" and no "buyer review" in the scanner, its README, its changelog or the fixture copies', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const changelog = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  const entry = changelog.split(/^## /m).find((s) => s.startsWith('0.11.0')) || '';
  assert.ok(entry.length > 500);
  assert.match(entry, /Migration note for CI users/);
  for (const bad of [/CRITICAL/i, /false pass/i, /review round/i, /reviewer/i, /\bpaid\b/i]) assert.doesNotMatch(entry, bad);
  const texts = ['README.md', 'CHANGELOG.md', 'kinetiq-cutover-scan.mjs'].map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]);
  // fixture copies of older versions (a README, a CHANGELOG and a scanner inside a fixture folder) hold the same wording; the units that hold
  // a copy of the kit itself are not published and are left out
  const fixtures = [path.join(dir, '..', 'tools', 'scanner-corpus', 'fixtures'), path.join(dir, 'tools', 'scanner-corpus', 'fixtures')].find((p) => fs.existsSync(p));
  if (fixtures) {
    const PRIVATE = new Set(['r3/kitcopy', 'r4/ck', 'r4/ck2']);
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    for (const f of walk(fixtures)) {
      const rel = path.relative(fixtures, f).split(path.sep).join('/');
      if ([...PRIVATE].some((u) => rel.startsWith(u + '/'))) continue;
      if (!/\.(md|mjs|txt)$/.test(f)) continue;
      texts.push([`fixtures/${rel}`, fs.readFileSync(f, 'utf8')]);
    }
    assert.ok(texts.length > 3, 'fixture copies were found');
  }
  for (const [name, text] of texts) {
    assert.doesNotMatch(text, /\bpaid\b/i, name);
    assert.doesNotMatch(text, /buyer review/i, name);
  }
});
