import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan } from '../kinetiq-cutover-scan.mjs';

// Tests for 0.11.0: custom-app detection keyed on the library, osiset/laravel-shopify, the session-storage
// minimum versions, the Express fix texts, ScriptTag write forms, duplicates, vendored folders and quoted whitespace.

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs011c-'));
  TMP_DIRS.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}
const find = (r, id) => r.findings.filter((f) => f.id === id);
const sev = (r, id) => find(r, id).map((f) => f.severity);
const REMIX = '{"dependencies":{"@shopify/shopify-app-remix":"^6.0.5","@shopify/shopify-app-session-storage-prisma":"^8.0.0"}}';
const RR = '{"dependencies":{"@shopify/shopify-app-react-router":"^4.0.3"}}';
const EXPRESS6 = '{"dependencies":{"@shopify/shopify-app-express":"^6.0.1"}}';
const remixSrc = (opts) => `import { shopifyApp, AppDistribution } from "@shopify/shopify-app-remix/server";\nexport const s = shopifyApp({\n  apiKey: "k",\n${opts}});\n`;
const rrSrc = (opts) => `import { shopifyApp, AppDistribution } from "@shopify/shopify-app-react-router/server";\nexport const s = shopifyApp({\n  apiKey: "k",\n${opts}});\n`;
const expressSrc = (opts) => `import { shopifyApp } from "@shopify/shopify-app-express";\nexport const s = shopifyApp({\n${opts}});\n`;

test('0.11 case 13: Remix and React Router read only the top-level distribution', () => {
  const run = (pkg, file, src) => scan(repo({ 'package.json': pkg, [file]: src }));
  for (const [pkg, file, mk] of [[REMIX, 'app/shopify.server.js', remixSrc], [RR, 'app/shopify.server.js', rrSrc]]) {
    // a top-level isCustomStoreApp is ignored by the library (it sets the value from distribution itself): public
    assert.deepEqual(sev(run(pkg, file, mk('  isCustomStoreApp: true,\n  distribution: AppDistribution.AppStore,\n')), 'TOKEN_FLAG_MISSING'), ['high']);
    // api: { isCustomStoreApp } is an Express option: public
    assert.deepEqual(sev(run(pkg, file, mk('  api: { isCustomStoreApp: true },\n  distribution: AppDistribution.AppStore,\n')), 'TOKEN_FLAG_MISSING'), ['high']);
    assert.deepEqual(sev(run(pkg, file, mk('  isCustomStoreApp: true,\n')), 'TOKEN_FLAG_MISSING'), ['high']);
    // distribution: ShopifyAdmin and SingleMerchant (the scanner's own rule) are custom
    assert.deepEqual(sev(run(pkg, file, mk('  distribution: AppDistribution.ShopifyAdmin,\n')), 'TOKEN_FLAG_MISSING'), ['medium']);
    assert.deepEqual(sev(run(pkg, file, mk('  distribution: AppDistribution.SingleMerchant,\n')), 'TOKEN_FLAG_MISSING'), ['medium']);
  }
});

test('0.11 case 14: Express reads only api.isCustomStoreApp', () => {
  const run = (src) => scan(repo({ 'package.json': EXPRESS6, 'shopify.js': src }));
  assert.deepEqual(sev(run(expressSrc('  api: { isCustomStoreApp: true },\n')), 'TOKEN_EXPRESS_LIB_OLD'), ['medium']);
  assert.deepEqual(sev(run(expressSrc('  distribution: "single_merchant",\n')), 'TOKEN_EXPRESS_LIB_OLD'), ['high']);
  assert.deepEqual(sev(run(expressSrc('  distribution: AppDistribution.ShopifyAdmin,\n')), 'TOKEN_EXPRESS_LIB_OLD'), ['high']);
  assert.deepEqual(sev(run(expressSrc('  isCustomStoreApp: true,\n')), 'TOKEN_EXPRESS_LIB_OLD'), ['high']);
});

test('0.11 case 15: shopifyApi() reads only a top-level isCustomStoreApp', () => {
  const API = '{"dependencies":{"@shopify/shopify-api":"^11.0.0"}}';
  const src = (opts) => `import { shopifyApi } from "@shopify/shopify-api";\nexport const api = shopifyApi({\n  apiKey: "k",\n${opts}});\nexport async function cb(req, res) { return api.auth.callback({ rawRequest: req, rawResponse: res }); }\n`;
  const custom = scan(repo({ 'package.json': API, 'api.js': src('  isCustomStoreApp: true,\n') }));
  assert.equal(custom.findings.filter((f) => f.area === 'tokens' && f.severity === 'high').length, 0);
  const nested = scan(repo({ 'package.json': API, 'api.js': src('  future: { isCustomStoreApp: true },\n') }));
  assert.ok(nested.findings.some((f) => f.area === 'tokens' && f.severity === 'high'));
});

test('0.11 case 16: a regex literal holding a quote does not break the option reading', () => {
  const src = 'import { shopifyApp } from "@shopify/shopify-app-express";\nconst s = shopifyApp({\n  auth: { callbackPath: "/cb".replace(/\'/g, "") },\n  api: { isCustomStoreApp: true },\n});\n';
  assert.deepEqual(sev(scan(repo({ 'package.json': EXPRESS6, 'shopify.js': src })), 'TOKEN_EXPRESS_LIB_OLD'), ['medium']);
  // a division is not a regex literal
  const div = 'import { shopifyApp } from "@shopify/shopify-app-express";\nconst s = shopifyApp({\n  retries: total / 2, label: \'a\', other: count / 3,\n  api: { isCustomStoreApp: true },\n});\n';
  assert.deepEqual(sev(scan(repo({ 'package.json': EXPRESS6, 'shopify.js': div })), 'TOKEN_EXPRESS_LIB_OLD'), ['medium']);
});

test('0.11 case 17: any declared osiset/laravel-shopify is HIGH; the custom-app rule still downgrades it', () => {
  const composer = (name) => JSON.stringify({ require: { [name]: '^17.1' } });
  const r = scan(repo({ 'composer.json': composer('osiset/laravel-shopify') }));
  assert.deepEqual(sev(r, 'TOKEN_AUTH_LIB'), ['high']);
  assert.match(find(r, 'TOKEN_AUTH_LIB')[0].message, /abandoned at v17\.3\.2; never requests expiring tokens; move to kyon147\/laravel-shopify >= 25\.2\.0 with expiring_offline_tokens on/);
  // the package's own composer.json (its "name") is not a declaration; require-dev is
  const own = scan(repo({ 'composer.json': JSON.stringify({ name: 'osiset/laravel-shopify', require: { php: '^8.1' } }) }));
  assert.deepEqual(sev(own, 'TOKEN_AUTH_LIB').filter((s) => s === 'high'), []);
  const dev = scan(repo({ 'composer.json': JSON.stringify({ 'require-dev': { 'osiset/laravel-shopify': '^17.1' } }) }));
  assert.deepEqual(sev(dev, 'TOKEN_AUTH_LIB'), ['high']);
  // its config file adds no second finding
  const cfg = scan(repo({ 'composer.json': composer('osiset/laravel-shopify'), 'config/shopify-app.php': "<?php\nreturn ['api_key' => 'x'];\n" }));
  assert.equal(find(cfg, 'TOKEN_AUTH_LIB').length, 1);
  // an app root that is a custom app keeps the policy: all token findings are MEDIUM, without the public-app deadline
  const custom = scan(repo({ 'composer.json': composer('osiset/laravel-shopify'), 'package.json': REMIX, 'app/shopify.server.js': remixSrc('  distribution: AppDistribution.ShopifyAdmin,\n') }));
  assert.deepEqual(sev(custom, 'TOKEN_AUTH_LIB'), ['medium']);
  assert.equal(find(custom, 'TOKEN_AUTH_LIB')[0].deadline, undefined);
});

test('0.11 case 18: the SQL session storages below 6.0.0 are HIGH (Prisma below 8.0.0 as before)', () => {
  const pkg = (name, v) => JSON.stringify({ dependencies: { '@shopify/shopify-app-express': '^8.0.8', [`@shopify/shopify-app-session-storage-${name}`]: v } });
  const flag = expressSrc('  future: { expiringOfflineAccessTokens: true },\n');
  for (const name of ['postgresql', 'mysql', 'sqlite']) {
    assert.deepEqual(sev(scan(repo({ 'package.json': pkg(name, '^5.0.5'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD'), ['high'], name);
    assert.deepEqual(sev(scan(repo({ 'package.json': pkg(name, '4.0.20'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD'), ['high'], name);
    assert.deepEqual(sev(scan(repo({ 'package.json': pkg(name, '^6.0.0'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD'), [], name);
    assert.deepEqual(sev(scan(repo({ 'package.json': pkg(name, '^9.0.2'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD'), [], name);
    // a range that starts below 6 but reaches it, without a lockfile: MEDIUM
    assert.deepEqual(sev(scan(repo({ 'package.json': pkg(name, '>=5.0.0'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD'), ['medium'], name);
  }
  // the lockfile decides
  const locked = scan(repo({ 'package.json': pkg('postgresql', '^5.0.0'), 'shopify.js': flag, 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@shopify/shopify-app-session-storage-postgresql': { version: '5.0.5' } } }) }));
  assert.deepEqual(sev(locked, 'TOKEN_SESSION_STORAGE_OLD'), ['high']);
  // the message names the package, the minimum and the fix
  const f = find(scan(repo({ 'package.json': pkg('mysql', '^5.0.0'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD')[0];
  assert.match(f.message, /storage-mysql .*Versions below 6\.0\.0 do not store refreshToken \/ refreshTokenExpires/);
  assert.match(f.fix, /Upgrade @shopify\/shopify-app-session-storage-mysql to the storage major that matches your @shopify\/shopify-api \(6\.x for @shopify\/shopify-api \^13, 7\.x for \^14, 8\.x for \^15\)/);
  assert.doesNotMatch(f.fix, /6\.0\.0 or later/);
  // PostgreSQL also has 9.x, which refuses to start in production without verified TLS
  const pg = find(scan(repo({ 'package.json': pkg('postgresql', '^5.0.0'), 'shopify.js': flag })), 'TOKEN_SESSION_STORAGE_OLD')[0];
  assert.match(pg.fix, /8\.x for \^15; 9\.x also pairs with \^15\)/);
  assert.match(pg.fix, /9\.x refuses to start under NODE_ENV=production without TLS that verifies the certificate and host name/);
  assert.doesNotMatch(f.fix, /NODE_ENV/);
});

test('0.11 case 19: Express fix texts name the flag, the Express 5 peer and ensureValidOfflineSession', () => {
  const r = scan(repo({ 'package.json': EXPRESS6, 'shopify.js': expressSrc('  api: { apiVersion: "2024-10" },\n') }));
  const f = find(r, 'TOKEN_EXPRESS_LIB_OLD')[0];
  assert.match(f.fix, /8\.0\.0 added the `future\.expiringOfflineAccessTokens` flag; from 7\.0\.0 the package needs Express 5 as a peer dependency/);
  const jobs = scan(repo({
    'package.json': '{"dependencies":{"@shopify/shopify-app-express":"^8.0.8"}}',
    'shopify.js': expressSrc('  future: { expiringOfflineAccessTokens: true },\n'),
    'jobs.js': 'import { shopify } from "./shopify.js";\nexport async function run(shop) {\n  const [s] = await shopify.config.sessionStorage.findSessionsByShop(shop);\n  return fetch(`https://${shop}/admin/api/2024-10/shop.json`, { headers: { "X-Shopify-Access-Token": s.accessToken } });\n}\n',
  }));
  assert.match(find(jobs, 'TOKEN_RAW_SESSION_USE')[0].fix, /shopify\.ensureValidOfflineSession\(shop\)/);
  // a Remix app keeps unauthenticated.admin
  const remixJobs = scan(repo({
    'package.json': REMIX,
    'app/shopify.server.js': remixSrc('  future: { expiringOfflineAccessTokens: true },\n'),
    'app/jobs.js': 'import shopify from "./shopify.server";\nexport async function run(shop) {\n  const [s] = await shopify.sessionStorage.findSessionsByShop(shop);\n  return fetch(`https://${shop}/admin/api/2024-10/shop.json`, { headers: { "X-Shopify-Access-Token": s.accessToken } });\n}\n',
  }));
  assert.match(find(remixJobs, 'TOKEN_RAW_SESSION_USE')[0].fix, /unauthenticated\.admin/);
});

test('0.11 case 20: the ScriptTag fix of an admin-created custom app points to the theme', () => {
  const GQL = 'export const make = (admin) => admin.graphql(`#graphql\n  mutation { scriptTagCreate(input: { src: "https://x.example/y.js" }) { scriptTag { id } } }`);\n';
  const EXPRESS8 = '{"dependencies":{"@shopify/shopify-app-express":"^8.0.8"}}';
  const flag = '  future: { expiringOfflineAccessTokens: true },\n';
  const admin = scan(repo({ 'package.json': EXPRESS8, 'shopify.js': expressSrc('  api: { isCustomStoreApp: true },\n' + flag), 'tags.js': GQL }));
  assert.match(find(admin, 'SCRIPTTAG_GQL_WRITE')[0].fix, /cannot use theme app extensions: move the script into your theme itself \(kit decision guide, section 6\)/);
  const pub = scan(repo({ 'package.json': EXPRESS8, 'shopify.js': expressSrc(flag), 'tags.js': GQL }));
  assert.match(find(pub, 'SCRIPTTAG_GQL_WRITE')[0].fix, /app embed block/);
  // a single-merchant app made in the Partner Dashboard can use extensions
  const single = scan(repo({ 'package.json': REMIX, 'app/shopify.server.js': remixSrc('  distribution: AppDistribution.SingleMerchant,\n' + flag), 'tags.js': GQL }));
  assert.match(find(single, 'SCRIPTTAG_GQL_WRITE')[0].fix, /app embed block/);
  // ShopifyAdmin is an admin-created custom app
  const shopifyAdmin = scan(repo({ 'package.json': REMIX, 'app/shopify.server.js': remixSrc('  distribution: AppDistribution.ShopifyAdmin,\n' + flag), 'tags.js': GQL }));
  assert.match(find(shopifyAdmin, 'SCRIPTTAG_GQL_WRITE')[0].fix, /theme itself/);
});

test('0.11 case 21: shopify-api-node writes through a destructured scriptTag or a bracket access', () => {
  const NODE = '{"dependencies":{"shopify-api-node":"^3.12.0"}}';
  const head = 'import Shopify from "shopify-api-node";\nconst shopify = new Shopify({ shopName: "s", accessToken: "t" });\n';
  const call = '({ event: "onload", src: "https://x.example/y.js" })';
  for (const body of ['const { scriptTag } = shopify;\nscriptTag.create' + call + ';\n', 'const { scriptTag } = shopify;\nscriptTag.update(1, { src: "x" });\n', 'shopify["scriptTag"].create' + call + ';\n', "shopify['scriptTag'].update(1, { src: 'x' });\n"]) {
    assert.deepEqual(sev(scan(repo({ 'package.json': NODE, 'tags.js': head + body })), 'SCRIPTTAG_REST'), ['high'], body);
  }
  // the app's own Prisma model named scriptTag is not a write
  const prisma = 'import { PrismaClient } from "@prisma/client";\nconst prisma = new PrismaClient();\nconst { scriptTag } = prisma;\nscriptTag.create({ data: { src: "x" } });\n';
  assert.deepEqual(sev(scan(repo({ 'package.json': NODE, 'tags.js': prisma })), 'SCRIPTTAG_REST'), []);
  // a bare scriptTag.create( with no destructuring from a Shopify client is not judged
  assert.deepEqual(sev(scan(repo({ 'package.json': NODE, 'tags.js': 'const scriptTag = { create() {} };\nscriptTag.create({ src: "x" });\n' })), 'SCRIPTTAG_REST'), []);
});

test('0.11 case 22: identical findings from two shopifyApp files are reported once', () => {
  const r = scan(repo({
    'package.json': EXPRESS6,
    'a/shopify.js': expressSrc('  api: { apiVersion: "2024-10" },\n'),
    'b/shopify.js': expressSrc('  api: { apiVersion: "2024-10" },\n'),
  }));
  assert.equal(find(r, 'TOKEN_EXPRESS_LIB_OLD').length, 1);
  assert.equal(r.counts.high, r.findings.filter((f) => f.severity === 'high').length);
});

test('0.11 case 23: a folder whose name contains node_modules is vendored code', () => {
  const GQL = 'export const make = (admin) => admin.graphql(`#graphql\n  mutation { scriptTagCreate(input: { src: "https://x.example/y.js" }) { scriptTag { id } } }`);\n';
  const r = scan(repo({ 'package.json': '{"dependencies":{"x":"1"}}', '----node_modules-233/.vite/deps/chunk.js': GQL, 'NODE_MODULES_copy/a.js': GQL }));
  assert.equal(find(r, 'SCRIPTTAG_GQL_WRITE').length, 0);
  const own = scan(repo({ 'package.json': '{"dependencies":{"x":"1"}}', 'src/a.js': GQL }));
  assert.equal(find(own, 'SCRIPTTAG_GQL_WRITE').length, 1);
});

test('0.11 case 24: a quoted match carries no line break; other white space is left to the output escaping', () => {
  const NODE = '{"dependencies":{"shopify-api-node":"^3.12.0"}}';
  const src = 'import Shopify from "shopify-api-node";\nconst shopify = new Shopify({ shopName: "s", accessToken: "t" });\nconst make = () => shopify.scriptTag\n    \t.create({ event: "onload", src: "https://x.example/y.js" });\n';
  const f = find(scan(repo({ 'package.json': NODE, 'tags.js': src })), 'SCRIPTTAG_REST')[0];
  assert.ok(f.message.includes('(.scriptTag .create()'), f.message);
  assert.ok(!/[\r\n\t]/.test(f.message));
});

test('0.11 case 25: kyon147/laravel-shopify texts name the library command, the flag minimum and the advisory release', () => {
  const composer = (v) => JSON.stringify({ require: { php: '^8.2', 'kyon147/laravel-shopify': v } });
  const off = find(scan(repo({ 'composer.json': composer('^27.1'), 'config/shopify-app.php': "<?php\nreturn [\n  'expiring_offline_tokens' => false,\n];\n" })), 'TOKEN_AUTH_LIB')[0];
  assert.equal(off.severity, 'high');
  assert.doesNotMatch(off.fix, /README/);
  assert.match(off.fix, /the flag needs kyon147\/laravel-shopify 25\.2\.0 or later/);
  assert.match(off.fix, /25\.2\.2 or later on 25\.x, 26\.1\.2 or later on 26\.x, 27\.2\.1 or later on 27\.x.*GHSA-vj26-42vf-4x4v/);
  assert.match(off.fix, /php artisan shopify-app:migrate-expiring-offline-tokens` \(v27\.0\.0 and later; PHP \^8\.2, Laravel \^12 or \^13/);
  assert.match(off.fix, /Do not run another migrator alongside it/);
  const old = find(scan(repo({ 'composer.json': composer('^24.0') })), 'TOKEN_AUTH_LIB')[0];
  assert.doesNotMatch(old.fix, /README/);
  assert.match(old.fix, /Do not run another migrator alongside it/);
  const abandoned = find(scan(repo({ 'composer.json': JSON.stringify({ require: { 'osiset/laravel-shopify': '^17.1' } }) })), 'TOKEN_AUTH_LIB')[0];
  assert.match(abandoned.fix, /do not run another migrator alongside it/);
  assert.doesNotMatch(abandoned.fix, /README/);
  // 25.x with the flag on: INFO, with the reminder that stored tokens still need migrating and that the command is v27+
  const on25 = scan(repo({ 'composer.json': composer('^25.2.1'), 'config/shopify-app.php': "<?php\nreturn [\n  'expiring_offline_tokens' => true,\n];\n" }));
  const ok = find(on25, 'TOKEN_EXPIRING_OK')[0];
  assert.equal(ok.severity, 'info');
  assert.match(ok.message, /Stored tokens of existing installs still need migrating/);
  assert.match(ok.message, /shopify-app:migrate-expiring-offline-tokens/);
  assert.doesNotMatch(ok.message, /README/);
  // a locked 25.2.0 also names the advisory release
  const lock = JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: 'v25.2.0' }] });
  const on250 = scan(repo({ 'composer.json': composer('^25.2'), 'composer.lock': lock, 'config/shopify-app.php': "<?php\nreturn [\n  'expiring_offline_tokens' => true,\n];\n" }));
  const ok250 = find(on250, 'TOKEN_EXPIRING_OK')[0];
  assert.ok(ok250, 'locked 25.2.0 with the flag on is INFO');
  assert.match(ok250.message, /exists from v27\.0\.0, so this version leaves them as they are/);
  assert.match(ok250.message, /25\.2\.0 is also below 25\.2\.1.*GHSA-vj26-42vf-4x4v/);
});

test('0.11 case 26: Remix or React Router declared or locked below the first version with the flag, flag set, is HIGH (MEDIUM for a custom app)', () => {
  const src = remixSrc('  distribution: AppDistribution.AppStore,\n  future: { expiringOfflineAccessTokens: true },\n');
  const pkg = (v) => JSON.stringify({ dependencies: { '@shopify/shopify-app-remix': v } });
  const high = scan(repo({ 'package.json': pkg('3.8.5'), 'app/shopify.server.ts': src }));
  assert.deepEqual(sev(high, 'TOKEN_REMIX_LIB_OLD'), ['high']);
  assert.match(find(high, 'TOKEN_REMIX_LIB_OLD')[0].message, /is older than 4\.1\.0, the first version with future\.expiringOfflineAccessTokens/);
  assert.equal(find(high, 'TOKEN_FLAG_OK').length, 0);
  assert.equal(high.counts.high, 1);
  assert.deepEqual(sev(scan(repo({ 'package.json': pkg('^3.8.0'), 'app/shopify.server.ts': src })), 'TOKEN_REMIX_LIB_OLD'), ['high']);
  // at the first version with the flag: only the MEDIUM "below the kit minimum" finding
  const at = scan(repo({ 'package.json': pkg('4.1.0'), 'app/shopify.server.ts': src }));
  assert.deepEqual(sev(at, 'TOKEN_REMIX_LIB_OLD'), ['medium']);
  assert.equal(find(at, 'TOKEN_FLAG_OK').length, 1);
  // a range that can reach the flag version is not judged HIGH
  assert.deepEqual(sev(scan(repo({ 'package.json': pkg('>=3.8.0'), 'app/shopify.server.ts': src })), 'TOKEN_REMIX_LIB_OLD'), []);
  // a custom app: MEDIUM
  const custom = scan(repo({ 'package.json': pkg('3.8.5'), 'app/shopify.server.ts': remixSrc('  distribution: AppDistribution.ShopifyAdmin,\n  future: { expiringOfflineAccessTokens: true },\n') }));
  assert.deepEqual(sev(custom, 'TOKEN_REMIX_LIB_OLD'), ['medium']);
  // React Router
  const rr = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-app-react-router":"1.0.0"}}', 'app/shopify.server.ts': rrSrc('  future: { expiringOfflineAccessTokens: true },\n') }));
  assert.deepEqual(sev(rr, 'TOKEN_REACT_ROUTER_LIB_OLD'), ['high']);
});

test('0.11 case 27: a destructuring from an ORM handle named like a client is not shopify-api-node', () => {
  const write = 'export const make = () => scriptTag.create({ data: { src: "x" } });\n';
  for (const recv of ['prismaClient', 'dbClient', 'this.knexClient', 'sequelizeClient', 'mongoClient', 'drizzleClient', 'typeormClient', 'ormClient', 'databaseApi']) {
    const r = scan(repo({ 'package.json': '{"dependencies":{"shopify-api-node":"^3.12.0"}}', 'tags.js': `const { scriptTag } = ${recv};\n${write}` }));
    assert.equal(find(r, 'SCRIPTTAG_REST').length, 0, recv);
  }
  // a Shopify client with a name that only contains "orm" inside a word still counts
  for (const recv of ['shopifyClient', 'platformClient', 'formApiClient', 'client', 'shopify']) {
    const r = scan(repo({ 'package.json': '{"dependencies":{"shopify-api-node":"^3.12.0"}}', 'tags.js': `import Shopify from "shopify-api-node";\nconst { scriptTag } = ${recv};\n${write}` }));
    assert.equal(find(r, 'SCRIPTTAG_REST').length, 1, recv);
  }
});
