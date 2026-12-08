import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan } from '../kinetiq-cutover-scan.mjs';

// Tests for the review-round-13 fixes to 0.11.0: an app that replaces the laravel-shopify install step, a ScriptTag write whose path sits inside a
// URL helper, a token-exchange URN that Prettier moved below `const X =`, the advisory text, an unused Prisma storage package, an open quote in a message.

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs11r13-'));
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

const OLD_LARAVEL = {
  'composer.json': JSON.stringify({ require: { 'kyon147/laravel-shopify': '^17.5' } }),
  'composer.lock': JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: 'v17.5.0' }] }),
};
const SUBCLASS = lines('<?php', 'namespace App\\Actions;', 'use Osiset\\ShopifyApp\\Actions\\InstallShop as BaseInstallShop;', 'class InstallShop extends BaseInstallShop', '{', '}');
const PROVIDER = lines('<?php', 'namespace App\\Providers;', 'class AppServiceProvider {', '  public function register() {',
  '    $this->app->bind(\\Osiset\\ShopifyApp\\Actions\\InstallShop::class, function ($app) { return new \\App\\Actions\\InstallShop(); });', '  }', '}');
const HAND_EXCHANGE = lines('<?php', 'class Tokens {', '  public function exchange($shop, $code) {',
  "    return Http::asForm()->post(\"https://{$shop}/admin/oauth/access_token\", ['client_id' => 'a', 'client_secret' => 'b', 'code' => $code, 'expiring' => 1]);", '  }', '}');

test('round 13 #1 laravel-shopify below 25.2.0 is MEDIUM when the app replaces the package install step, HIGH otherwise', () => {
  const plain = scan(repo({ ...OLD_LARAVEL, 'app/Other.php': '<?php\nclass Other {}\n' }));
  assert.deepEqual(sev(plain, 'TOKEN_AUTH_LIB'), ['high']);
  assert.equal(plain.counts.high, 1);
  for (const [name, files] of [
    ['a class extending the package InstallShop', { 'app/Actions/InstallShop.php': SUBCLASS }],
    ['a binding over the package InstallShop', { 'app/Providers/AppServiceProvider.php': PROVIDER }],
    ['a hand-written code exchange that sends expiring=1', { 'app/Services/Tokens.php': HAND_EXCHANGE }],
  ]) {
    const r = scan(repo({ ...OLD_LARAVEL, ...files }));
    assert.deepEqual(sev(r, 'TOKEN_AUTH_LIB'), ['medium'], name);
    assert.equal(r.counts.high, 0, name);
    assert.match(find(r, 'TOKEN_AUTH_LIB')[0].message, /seems to replace the package's install step/, name);
    assert.match(find(r, 'TOKEN_AUTH_LIB')[0].message, /check every install path requests expiring tokens/i, name);
  }
  // a fully qualified `extends` and the double-backslash form of a string class name count the same
  const fq = lines('<?php', 'class MyInstall extends \\Osiset\\ShopifyApp\\Actions\\InstallShop {}');
  assert.deepEqual(sev(scan(repo({ ...OLD_LARAVEL, 'app/MyInstall.php': fq })), 'TOKEN_AUTH_LIB'), ['medium']);
  // another class that merely names InstallShop (a test asserting on it, a plain use) does not
  const mention = lines('<?php', 'use Osiset\\ShopifyApp\\Actions\\InstallShop;', 'class T { function t() { return app(InstallShop::class); } }');
  assert.deepEqual(sev(scan(repo({ ...OLD_LARAVEL, 'app/T.php': mention })), 'TOKEN_AUTH_LIB'), ['high']);
  // the opt-in rules at 25.2.0 or later are unchanged: flag off is still HIGH even with a subclass
  const off = scan(repo({ 'composer.json': OLD_LARAVEL['composer.json'], 'composer.lock': JSON.stringify({ packages: [{ name: 'kyon147/laravel-shopify', version: 'v25.2.2' }] }), 'app/Actions/InstallShop.php': SUBCLASS }));
  assert.deepEqual(sev(off, 'TOKEN_AUTH_LIB'), ['high']);
});

test('round 13 #2 a ScriptTag write with the path inside a URL helper is MEDIUM SCRIPTTAG_REST; a read or delete stays LOW', () => {
  const js = (body) => repo({ 'package.json': '{"dependencies":{"express":"^4.0.0"}}', 'services/tag.js': lines("const adminUrl = (shop, p) => `https://${shop}/admin/api/2025-01/${p}`;", ...body) });
  const writes = {
    'fetch with a method': ["const res = await fetch(adminUrl(shop, 'script_tags.json'), {", "  method: 'POST',", '  body: JSON.stringify({ script_tag: { event: \'onload\', src } }),', '});'],
    'axios.post': ["await axios.post(adminUrl(shop, 'script_tags.json'), { script_tag: { event: 'onload', src } }, { headers });"],
    'a variable': ["const url = adminUrl(shop, 'script_tags.json');", "await fetch(url, { method: 'POST', headers, body });"],
    'new URL': ["await fetch(new URL('script_tags.json', base), { method: 'POST', headers, body });"],
    'new URL in a variable': ["const u = new URL('script_tags.json', base);", "await fetch(u, { method: 'POST', headers, body });"],
    'two levels': ["await send(JSON.stringify({ u: String(adminUrl(shop, 'script_tags.json')) }), { method: 'POST' });"],
  };
  for (const [name, body] of Object.entries(writes)) {
    const r = scan(js(body));
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), ['medium'], name);
    assert.equal(r.counts.high, 0, name);
  }
  const py = scan(repo({ 'requirements.txt': 'requests\n', 'tag.py': lines('def make(shop, src):', '    return requests.post(admin_url(shop, "script_tags.json"), json={"script_tag": {"event": "onload", "src": src}})') }));
  assert.deepEqual(sev(py, 'SCRIPTTAG_REST'), ['medium']);
  const pyVar = scan(repo({ 'requirements.txt': 'requests\n', 'tag.py': lines('def make(shop, src):', '    url = admin_url(shop, "script_tags.json")', '    return requests.post(url, json=payload)') }));
  assert.deepEqual(sev(pyVar, 'SCRIPTTAG_REST'), ['medium']);
  // reads and cleanup stay LOW
  for (const [name, body] of Object.entries({
    get: ["const r = await fetch(adminUrl(shop, 'script_tags.json'), { headers });"],
    delete: ["await fetch(adminUrl(shop, 'script_tags/123.json'), { method: 'DELETE', headers });"],
    'get in a variable': ["const url = adminUrl(shop, 'script_tags.json');", 'const r = await fetch(url, { headers });'],
    log: ["console.log(adminUrl(shop, 'script_tags.json'));"],
  })) {
    const r = scan(js(body));
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST'), [], name);
    assert.deepEqual(sev(r, 'SCRIPTTAG_REST_READ'), ['low'], name);
  }
});

test('round 13 #3 a token-exchange URN that Prettier moved below `const X =` is a name, not a request', () => {
  const file = (decl) => repo({ 'package.json': '{"dependencies":{"express":"^4.0.0"}}', 'app/migrate.server.ts': lines(decl,
    'export async function go(session) {', '  return fetch(`https://${session.shop}/admin/oauth/access_token`, {', '    method: "POST",',
    '    body: JSON.stringify({ client_id: id, grant_type: GRANT, subject_token: session.accessToken, expiring: "1" }),', '  });', '}') });
  for (const decl of ['const GRANT =\n  "urn:ietf:params:oauth:grant-type:token-exchange";', 'export const GRANT: string =\n  "urn:ietf:params:oauth:grant-type:token-exchange";', 'GRANT :=\n\t"urn:ietf:params:oauth:grant-type:token-exchange"']) {
    const r = scan(file(decl));
    assert.deepEqual(sev(r, 'TOKEN_NO_EXPIRING_PARAM'), [], decl);
  }
  // the URN as a value of a key on its own line is a request: without `expiring` it is still reported
  const req = repo({ 'package.json': '{"dependencies":{"express":"^4.0.0"}}', 'a.js': lines('await fetch(`https://${shop}/admin/oauth/access_token`, {', '  method: "POST",', '  body: JSON.stringify({', '    grant_type:', '      "urn:ietf:params:oauth:grant-type:token-exchange",', '    subject_token: t,', '  }),', '});') });
  assert.deepEqual(sev(scan(req), 'TOKEN_NO_EXPIRING_PARAM'), ['medium']);
});

test('round 13 #4 the laravel-shopify advisory text names the billing follow-up releases', () => {
  const r = scan(repo({ ...OLD_LARAVEL }));
  const fix = find(r, 'TOKEN_AUTH_LIB')[0].fix;
  assert.match(fix, /25\.2\.2 or later on 25\.x, 26\.1\.2 or later on 26\.x, 27\.2\.1 or later on 27\.x/);
  assert.match(fix, /GHSA-vj26-42vf-4x4v/);
  assert.doesNotMatch(fix, /Recommended: 25\.2\.1 or later/);
});

test('round 13 #5 a declared Prisma storage package below 8.0.0 is MEDIUM when no code mentions PrismaSessionStorage, HIGH when one does', () => {
  const pkg = '{"dependencies":{"@shopify/shopify-app-remix":"^3.8.2","@shopify/shopify-app-session-storage-prisma":"^6.0.6"}}';
  const server = 'import { shopifyApp } from "@shopify/shopify-app-remix/server";\nexport const shopify = shopifyApp({ apiKey: "k", future: { expiringOfflineAccessTokens: true } });\n';
  const own = scan(repo({ 'package.json': pkg, 'app/shopify.server.ts': server + 'class D1SessionStorage {}\n' }));
  assert.deepEqual(sev(own, 'TOKEN_PRISMA_STORAGE_OLD'), ['medium']);
  assert.match(find(own, 'TOKEN_PRISMA_STORAGE_OLD')[0].message, /no PrismaSessionStorage is referenced/);
  const used = scan(repo({ 'package.json': pkg, 'app/shopify.server.ts': server + 'import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";\nconst s = new PrismaSessionStorage(prisma);\n' }));
  assert.deepEqual(sev(used, 'TOKEN_PRISMA_STORAGE_OLD'), ['high']);
  // the other storage packages keep their verdict
  const pg = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-app-session-storage-postgresql":"^5.0.0"}}' }));
  assert.deepEqual(sev(pg, 'TOKEN_SESSION_STORAGE_OLD'), ['high']);
});

test('round 13 #6 a quoted match cut inside a string gets an ellipsis, so no quote stays open', () => {
  const r = scan(repo({ 'package.json': '{"dependencies":{"@shopify/shopify-api":"^12.0.0"}}', 'a.js': "const x = await client.get({ path: 'script_tags' });\n" }));
  const f = find(r, 'SCRIPTTAG_REST_READ')[0];
  assert.ok(f, 'a read finding exists');
  const m = /\(([^)]*)\)/.exec(f.message);
  assert.ok(m, f.message);
  assert.ok((m[1].split("'").length - 1) % 2 === 0 || m[1].endsWith('…'), m[1]);
  assert.doesNotMatch(f.message, /\(path: 'script_tags\)/);
});
