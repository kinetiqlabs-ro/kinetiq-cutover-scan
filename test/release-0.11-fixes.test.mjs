import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan } from '../kinetiq-cutover-scan.mjs';

// Tests for the changes made to 0.11.0 late in development. Every exclusion is tried with the same token in a ternary, a type
// annotation, a GraphQL field list, a data file and a test file; every class-style write with a multi-line (Prettier) payload and with a
// constructor that is followed only by .delete() or .reload().

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs11r9-'));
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
const REMIX = '{"dependencies":{"@shopify/shopify-app-remix":"^6.0.5","@shopify/shopify-app-session-storage-prisma":"^8.0.0"}}';
const API = '{"dependencies":{"@shopify/shopify-api":"^12.2.0"}}';
const NODE = '{"dependencies":{"shopify-api-node":"^3.0.0"}}';
const SERVER_OK = 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const shopify = shopifyApp({ apiKey: "k", future: { expiringOfflineAccessTokens: true } });\n';

test('0.11 case 1 a ScriptTag instance that is only deleted or reloaded is not a write; saved or filled in, it is', () => {
  const route = (...body) => lines('export async function action({ request }) {', '  const { admin, session } = await authenticate.admin(request);', ...body, '}');
  const files = (r) => ({ 'package.json': REMIX, 'shopify.app.toml': TOML, 'app/shopify.server.ts': SERVER_OK, 'app/routes/a.tsx': r });
  // delete / reload only: LOW read, no HIGH, no NETWORK_ACCESS_MISSING
  for (const tail of ['  tag.id = 1;\n  await tag.delete();', '  tag.id = 1;\n  await tag.reload();']) {
    const r = scan(repo(files(route('  const tag = new admin.rest.resources.ScriptTag({ session });', ...tail.split('\n')))));
    assert.equal(r.counts.high, 0, tail);
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST_READ'), ['low'], tail);
    assert.equal(find(r, 'NETWORK_ACCESS_MISSING').length, 0, tail);
  }
  // saved right away, through the variable (also a chain that Prettier moved to the next line), or built from a payload: a write
  for (const body of [
    ['  await new admin.rest.resources.ScriptTag({ session }).save({ update: true });'],
    ['  const tag = new admin.rest.resources.ScriptTag({ session });', '  await tag.save({ update: true });'],
    ['  const tag = new admin.rest.resources.ScriptTag({ session });', '  await tag', '    .save({ update: true });'],
    ['  const tag = new admin.rest.resources.ScriptTag({ session });', '  tag.src = "https://cdn.example.com/w.js";'],
    ['  const tag = new admin.rest.resources.ScriptTag({', '    session,', '    src: "https://cdn.example.com/w.js",', '  });'],
  ]) {
    const r = scan(repo(files(route(...body))));
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['high'], body.join('|'));
  }
  // a delete instance and a real write in one file: the HIGH sits on the write
  const both = scan(repo(files(route('  const d = new admin.rest.resources.ScriptTag({ session });', '  d.id = 1;', '  await d.delete();', '  const t = new admin.rest.resources.ScriptTag({ session });', '  t.src = "https://cdn.example.com/w.js";', '  await t.save({ update: true });'))));
  assert.deepEqual(find(both, 'SCRIPTTAG_REST').map((f) => [f.severity, f.line]), [['high', 6]]);
  // the other languages
  const rb = scan(repo({ 'Gemfile': "gem 'shopify_api'\n", 'a.rb': 'tag = ShopifyAPI::ScriptTag.new(session: s)\ntag.id = 1\ntag.destroy\n' }));
  assert.equal(find(rb, 'SCRIPTTAG_REST').length, 0);
  const py = scan(repo({ 'requirements.txt': 'ShopifyAPI==12.0.0\n', 'a.py': 'import shopify\ntag = shopify.ScriptTag()\ntag.id = 1\ntag.destroy()\n' }));
  assert.equal(find(py, 'SCRIPTTAG_REST').length, 0);
  // an enclosing route handler (`app.post(...)`) does not turn a delete into a write
  const handler = scan(repo({ 'package.json': API, 'a.js': 'app.post("/cleanup", async (req, res) => {\n  const tag = new shopify.rest.ScriptTag({ session });\n  tag.id = 1;\n  await tag.delete();\n});\n' }));
  assert.equal(find(handler, 'SCRIPTTAG_REST').length, 0);
});

test('0.11 case 2 order_status as a ternary branch is a scope; as a key, in a validation set or in a Literal type it is not', () => {
  const create = (v) => lines("import Shopify from 'shopify-api-node';", 'const shopify = new Shopify({ shopName: s, accessToken: t });', 'export async function install(thanks) {', '  await shopify.scriptTag.create({', "    event: 'onload',", '    src: "https://cdn.example.com/w.js",', v, '  });', '}');
  const high = (src, id = 'SCRIPTTAG_ORDER_STATUS') => find(scan(repo({ 'package.json': NODE, 'shopify.app.toml': TOML, 'src/install.js': src })), id);
  assert.equal(high(create("    display_scope: thanks ? 'order_status' : 'online_store',")).length, 1);
  assert.equal(high(create("    display_scope: thanks\n      ? \"order_status\"\n      : \"online_store\",")).length, 1);
  assert.equal(high(create("    display_scope: 'order_status',")).length, 1);
  assert.equal(high(create('    meta: { order_status: thanks },')).length, 0);
  assert.equal(high(create('    meta: { order_status?: thanks },')).length, 0);
  // Ruby and Python
  const rb = scan(repo({ 'Gemfile': "gem 'shopify_api'\n", 'a.rb': 'ShopifyAPI::ScriptTag.create(session: s, event: "onload", src: "x", display_scope: t ? "order_status" : "online_store")\n' }));
  assert.equal(find(rb, 'SCRIPTTAG_ORDER_STATUS').length, 1);
  const py = (src) => scan(repo({ 'requirements.txt': 'ShopifyAPI==12.0.0\n', 'a.py': src }));
  assert.equal(find(py('import shopify\nshopify.ScriptTag.create({"display_scope": "order_status", "src": "x"})\n'), 'SCRIPTTAG_ORDER_STATUS').length, 1);
  const constants = py('import shopify\nfrom typing import Literal\n_VALID = {"ONLINE_STORE", "ORDER_STATUS"}\ndef add(display_scope: Literal["ONLINE_STORE", "ORDER_STATUS"] = "ONLINE_STORE"):\n    return shopify.ScriptTag.create({"display_scope": display_scope, "src": "x"})\n');
  assert.equal(find(constants, 'SCRIPTTAG_ORDER_STATUS').length, 0);
  assert.equal(find(constants, 'SCRIPTTAG_REST').length, 1);
  // a constant that holds a real payload is still found
  assert.equal(find(py('import shopify\nPAYLOAD = {"display_scope": "order_status", "src": "x"}\nshopify.ScriptTag.create(PAYLOAD)\n'), 'SCRIPTTAG_ORDER_STATUS').length, 1);
});

test('0.11 case 3 order_status in a multi-line library payload is found (shopify-api-node, go-shopify)', () => {
  const r = scan(repo({ 'package.json': NODE, 'shopify.app.toml': TOML, 'a.js': "import Shopify from 'shopify-api-node';\nconst shopify = new Shopify({});\nawait shopify.scriptTag.create({\n  event: 'onload',\n  display_scope: 'order_status',\n});\n" }));
  assert.deepEqual(find(r, 'SCRIPTTAG_ORDER_STATUS').map((f) => f.line), [5]);
  const go = scan(repo({ 'go.mod': 'module x\n\nrequire github.com/bold-commerce/go-shopify/v4 v4.0.0\n', 'shopify.app.toml': TOML,
    'a.go': 'package main\n\nimport shopify "github.com/bold-commerce/go-shopify/v4"\n\nfunc f(ctx context.Context, c *shopify.Client) {\n\tc.ScriptTag.Create(ctx, shopify.ScriptTag{\n\t\tSrc: "https://x/y.js",\n\t\tDisplayScope: "order_status",\n\t})\n}\n' }));
  assert.deepEqual(sev(go, 'SCRIPTTAG_REST'), ['high']);
  assert.deepEqual(find(go, 'SCRIPTTAG_ORDER_STATUS').map((f) => f.line), [8]);
});

test('0.11 case 4 the receiver decides whether .scriptTag.create( is shopify-api-node', () => {
  const one = (src, extra = {}) => scan(repo({ 'package.json': '{"dependencies":{"shopify-api-node":"^3.0.0","@prisma/client":"5"}}', 'shopify.app.toml': TOML, ...extra, 'a.js': src }));
  for (const recv of ['db', 'models', 'this.db', 'sequelize', 'prisma', 'repo']) {
    const r = one(`import Shopify from 'shopify-api-node';\nexport const save = (shop, src) => ${recv}.scriptTag.create({ shop, src });\n`);
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['medium'], recv);
    assert.deepEqual(sev(r, 'NETWORK_ACCESS_MISSING'), ['medium'], recv);
  }
  // a client named like the library, in a file that also uses Prisma, is the library
  for (const recv of ['shopify', 'this.shopify', 'client']) {
    const r = one(`import { PrismaClient } from '@prisma/client';\nconst prisma = new PrismaClient();\nexport const add = () => ${recv}.scriptTag.create({ event: 'onload', src: 'https://x/y.js' });\n`);
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['high'], recv);
  }
});

test('0.11 case 5 a docstring after a quoted annotation or a block header is prose; a dict key before a string is not', () => {
  const doc = (head) => scan(repo({ 'package.json': '{"name":"x"}', 'a.py': `${head}\n    """\n    mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }\n    """\n    return None\n` }));
  for (const head of ['def install(self, src) -> "Response":', 'async def install(self) -> "Response":', 'def f(a: "Mode" = "x") -> "Response":', 'if kind == "ready":', 'class A("Base"):', 'def f(\n    a,\n) -> "Response":']) {
    assert.equal(find(doc(head), 'SCRIPTTAG_GQL_WRITE').length, 0, head);
  }
  const key = scan(repo({ 'package.json': '{"name":"x"}', 'a.py': 'import requests\nrequests.post(u, json={\n    "query":\n    """mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }""",\n})\n' }));
  assert.equal(find(key, 'SCRIPTTAG_GQL_WRITE').length, 1);
});

test('0.11 case 6 a field line inside a GraphQL document is not a sentence in front of it; a sentence is', () => {
  const tsx = (body) => scan(repo({ 'package.json': REMIX, 'app/a.tsx': body }));
  const field = tsx('export const a = ({ admin }) => admin.graphql(\n  `#graphql\n  query current {\n    shop {\n      id name email currencyCode\n    }\n  }\n  mutation create {\n    scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } }\n  }`,\n);\n');
  assert.equal(find(field, 'SCRIPTTAG_GQL_WRITE').length, 1);
  const prompt = tsx('export const P = `You are a Shopify migration assistant. Old apps ran\n  mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }`;\n');
  assert.equal(find(prompt, 'SCRIPTTAG_GQL_WRITE').length, 0);
});

test('0.11 case 7 flag spreads: a quoted future key, an indexed member, a spread after a regex with a quote; a literal future replaces a spread one', () => {
  const app = (opts) => scan(repo({ 'package.json': REMIX, 'app/shopify.server.ts': `import { shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const s = shopifyApp({\n${opts}});\n` }));
  for (const opts of ['  "future": { ...FLAGS },\n', '  ...configs[process.env.APP_ENV],\n', '  customShopDomains: [/^[^\'"]+[.]example[.]com$/],\n  ...base,\n', '  future: { unstable_newEmbeddedAuthStrategy: true },\n  ...base,\n', '  ...base,\n  future: { ...FLAGS },\n']) {
    const r = app(opts);
    assert.deepEqual(sev(r, 'TOKEN_FLAG_DYNAMIC'), ['medium'], opts);
    assert.equal(find(r, 'TOKEN_FLAG_MISSING').length, 0, opts);
  }
  const replaced = app('  ...base,\n  future: { unstable_newEmbeddedAuthStrategy: true },\n');
  assert.deepEqual(sev(replaced, 'TOKEN_FLAG_MISSING'), ['high']);
});

test('0.11 case 8 Prisma storage options: the shorthand { tableName } is not read as `session`; a default call keeps the Session model HIGH', () => {
  const app = (storages, schema) => scan(repo({ 'package.json': REMIX, 'prisma/schema.prisma': schema,
    'app/shopify.server.ts': `import { shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const s = shopifyApp({ apiKey: "k", sessionStorage: ${storages[0]}, future: { expiringOfflineAccessTokens: true } });\n`,
    ...(storages[1] ? { 'app/other.server.ts': `export const o = ${storages[1]};\n` } : {}) }));
  const shorthand = app(['new PrismaSessionStorage(prisma, { tableName })'], 'model Session {\n  id String @id\n}\n');
  assert.deepEqual(sev(shorthand, 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  const two = app(['new PrismaSessionStorage(prisma)', 'new PrismaSessionStorage(prisma, storageOptions)'], 'model Session {\n  id String @id\n}\n');
  assert.deepEqual(sev(two, 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['high']);
});

test('0.11 case 9 imports: a parenthesised Python import list and a PHP group use declare the library', () => {
  const py = scan(repo({ 'requirements.txt': 'ShopifyAPI==12.0.0\n', 'shopify.app.toml': TOML, 'a.py': 'from shopify import (\n    ScriptTag,\n    Shop,\n)\n\nScriptTag.create({"src": "x"})\n' }));
  assert.deepEqual(sev(py, 'SCRIPTTAG_REST'), ['high']);
  const php = scan(repo({ 'composer.json': '{"require":{"shopify/shopify-api":"^5.0"}}', 'shopify.app.toml': TOML, 'a.php': '<?php\nuse Shopify\\Rest\\Admin2024_01\\{ScriptTag, Shop};\n$t = new ScriptTag($session);\n$t->src = "x";\n$t->save(true);\n' }));
  assert.deepEqual(sev(php, 'SCRIPTTAG_REST'), ['high']);
  // renamed: still the app's own model
  const renamed = scan(repo({ 'requirements.txt': 'ShopifyAPI==12.0.0\n', 'a.py': 'from shopify import (\n    ScriptTag as ST,\n)\n\nScriptTag.create({"src": "x"})\n' }));
  assert.deepEqual(sev(renamed, 'SCRIPTTAG_REST'), ['medium']);
});

test('0.11 case 10 custom apps: the token findings are MEDIUM with the custom-app wording; ScriptTag and public apps keep HIGH', () => {
  const server = (opts, flag = '') => `import { AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const s = shopifyApp({\n  apiKey: "k",\n${opts}${flag}});\n`;
  const run = (opts, flag, extra = {}) => scan(repo({ 'package.json': REMIX, 'app/shopify.server.ts': server(opts, flag), ...extra }));
  for (const dist of ['AppDistribution.SingleMerchant', 'AppDistribution.ShopifyAdmin', '"single_merchant"', '"shopify_admin"']) {
    const missing = run(`  distribution: ${dist},\n`);
    assert.deepEqual(sev(missing, 'TOKEN_FLAG_MISSING'), ['medium'], dist);
    assert.match(find(missing, 'TOKEN_FLAG_MISSING')[0].message, /applies to public apps and to custom apps created on or after 2026-12-01; custom apps created before then can keep non-expiring tokens/, dist);
    assert.equal(missing.counts.high, 0, dist);
    assert.equal(find(missing, 'TOKEN_FLAG_MISSING')[0].deadline, undefined, dist);
  }
  const off = run('  distribution: AppDistribution.SingleMerchant,\n', '  future: { expiringOfflineAccessTokens: false },\n');
  assert.deepEqual(sev(off, 'TOKEN_FLAG_FALSE'), ['medium']);
  // public, unknown, a ternary and a comment stay HIGH
  for (const opts of ['  distribution: AppDistribution.AppStore,\n', '', '  distribution: isStore ? AppDistribution.AppStore : AppDistribution.SingleMerchant,\n', '  // distribution: AppDistribution.SingleMerchant,\n']) {
    assert.deepEqual(sev(run(opts), 'TOKEN_FLAG_MISSING'), ['high'], opts);
  }
  // the ScriptTag verdict of a custom app is unchanged
  const tags = run('  distribution: AppDistribution.SingleMerchant,\n', '', { 'shopify.app.toml': TOML, 'app/a.tsx': 'export const a = ({ admin }) => admin.graphql(`#graphql\n  mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }`);\n' });
  assert.deepEqual(sev(tags, 'SCRIPTTAG_GQL_WRITE'), ['high']);
  assert.deepEqual(sev(tags, 'NETWORK_ACCESS_MISSING'), ['high']);
  // express below 8 and the Session model follow the same rule
  const express = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-app-express":"^7.0.0"}}', 'a.js': 'import { shopifyApp } from "@shopify/shopify-app-express";\nshopifyApp({ api: { isCustomStoreApp: true } });\n' }));
  assert.deepEqual(sev(express, 'TOKEN_EXPRESS_LIB_OLD'), ['medium']);
  const model = run('  distribution: AppDistribution.SingleMerchant,\n  sessionStorage: new PrismaSessionStorage(prisma),\n', '', { 'prisma/schema.prisma': 'model Session {\n  id String @id\n}\n' });
  assert.deepEqual(sev(model, 'TOKEN_SESSION_NO_REFRESH_COLUMNS'), ['medium']);
  // a shopifyApp example in a JSON data file is not the app's configuration
  const json = scan(repo({ 'package.json': REMIX, 'docs/example.json': JSON.stringify({ code: 'import { shopifyApp } from "@shopify/shopify-app-remix/server"; shopifyApp({ apiKey: "k" });' }) }));
  assert.equal(find(json, 'TOKEN_FLAG_MISSING').length, 0);
});

test('0.11 case 11 @shopify/shopify-app-session-storage-prisma below 8.0.0 is HIGH (lockfile first); an open range without a lockfile is MEDIUM', () => {
  const pkg = (range) => `{"dependencies":{"@shopify/shopify-app-remix":"^6.0.5","@shopify/shopify-app-session-storage-prisma":"${range}"}}`;
  const lock = (v) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/@shopify/shopify-app-session-storage-prisma': { version: v } } });
  const USED = 'import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";\nexport const sessionStorage = new PrismaSessionStorage(prisma);\n';
  const one = (range, extra = {}) => scan(repo({ 'package.json': pkg(range), 'app/shopify.server.ts': SERVER_OK + USED, ...extra }));
  assert.deepEqual(sev(one('^7.0.0', { 'package-lock.json': lock('7.0.3') }), 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  assert.deepEqual(sev(one('^6.0.0'), 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  assert.deepEqual(sev(one('7.0.3'), 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  assert.equal(find(one('^8.0.0'), 'TOKEN_PRISMA_STORAGE_OLD').length, 0);
  assert.equal(find(one('^7.0.0 || ^8.0.0', { 'package-lock.json': lock('8.0.1') }), 'TOKEN_PRISMA_STORAGE_OLD').length, 0);
  // a lockfile entry that does not satisfy the declared range is not used (the range is judged)
  assert.deepEqual(sev(one('^7.0.0', { 'package-lock.json': lock('8.0.0') }), 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  assert.deepEqual(sev(one('>=7.0.0'), 'TOKEN_PRISMA_STORAGE_OLD'), ['medium']);
  assert.equal(find(one('latest'), 'TOKEN_PRISMA_STORAGE_OLD').length, 0);
  // declared without a template library, and the message says what it breaks
  const bare = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^12.2.0","@shopify/shopify-app-session-storage-prisma":"^7.0.0"}}', 'app/db.server.ts': USED }));
  assert.deepEqual(sev(bare, 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  assert.match(find(bare, 'TOKEN_PRISMA_STORAGE_OLD')[0].message, /do not store refreshToken/);
});

test('0.11 case 12 new Session({ accessToken: <stored row value> }) is MEDIUM TOKEN_RAW_SESSION_USE; literals, the environment, responses and refreshing functions are not', () => {
  const js = (body) => scan(repo({ 'package.json': API, 'jobs/sync.js': `import { Session } from '@shopify/shopify-api';\n${body}\n` }));
  const mk = (value) => `export const load = (r, shop) => new Session({ id: 'x', shop, state: 's', isOnline: false, accessToken: ${value} });`;
  for (const v of ['r.access_token', 'r.accessToken', 'rows[0].access_token', "r['access_token']", 'row?.token']) assert.deepEqual(sev(js(mk(v)), 'TOKEN_RAW_SESSION_USE'), ['medium'], v);
  assert.deepEqual(sev(js('export function load(rows, shop) {\n  return new Session({\n    id: "x",\n    accessToken:\n      rows[0].accessToken,\n  });\n}'), 'TOKEN_RAW_SESSION_USE'), ['medium']);
  for (const v of ['process.env.SHOPIFY_TOKEN', "'shpat_placeholder'", 'data.access_token', 'response.access_token', 'token']) assert.equal(find(js(mk(v)), 'TOKEN_RAW_SESSION_USE').length, 0, v);
  assert.equal(find(js('export async function load(db, shop) {\n  const r = db.get(shop);\n  await shopify.unauthenticated.admin(shop);\n  return new Session({ accessToken: r.access_token });\n}'), 'TOKEN_RAW_SESSION_USE').length, 0);
  assert.equal(scan(repo({ 'package.json': API, 'jobs/sync.js': mk('r.access_token') })).counts.high, 0);
});
