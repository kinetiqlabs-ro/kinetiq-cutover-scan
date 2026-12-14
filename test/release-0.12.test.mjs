import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scan, formatText, VERSION } from '../kinetiq-cutover-scan.mjs';

// Tests for 0.12.0: Shopify's ID token validation patch (December 2026): library versions and hand-written checks without the admin issuer.

const TMP_DIRS = [];
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scs12-'));
  TMP_DIRS.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}
const idt = (files) => scan(repo(files)).findings.filter((f) => f.area === 'idtoken');
const lib = (files) => idt(files).filter((f) => f.id === 'IDTOKEN_LIB_UNPATCHED');
const iss = (files) => idt(files).filter((f) => f.id === 'IDTOKEN_ISSUER_UNCHECKED');
const pj = (deps) => JSON.stringify({ name: 'x', dependencies: deps });
const lock = (name, version) => JSON.stringify({ lockfileVersion: 3, packages: { [`node_modules/${name}`]: { version } } });
const CHECKOUT_EXT = 'api_version = "2026-10"\n[[extensions]]\ntype = "ui_extension"\nhandle = "c"\n[[extensions.targeting]]\nmodule = "./src/C.jsx"\ntarget = "purchase.checkout.block.render"\n';
const ACCOUNT_EXT = CHECKOUT_EXT.replace('purchase.checkout.block.render', 'customer-account.order-status.block.render');
const ADMIN_EXT = CHECKOUT_EXT.replace('purchase.checkout.block.render', 'admin.product-details.block.render');
const FUNCTION_EXT = 'api_version = "2026-10"\n[[extensions]]\ntype = "function"\n[[extensions.targeting]]\ntarget = "purchase.payment-customization.run"\n';

const PATCHED = [['@shopify/shopify-app-remix', '6.0.8', '6.0.7'], ['@shopify/shopify-app-react-router', '4.0.6', '4.0.5'], ['@shopify/shopify-app-express', '8.0.8', '8.0.7'], ['@shopify/shopify-api', '15.1.4', '15.1.3']];

test('0.12 npm libraries: the version before the patch is MEDIUM, the patched one and later are silent', () => {
  for (const [name, ok, old] of PATCHED) {
    const at = (v) => lib({ 'package.json': pj({ [name]: `^${v.split('.')[0]}.0.0` }), 'package-lock.json': lock(name, v) });
    assert.deepEqual(at(old).map((f) => f.severity), ['medium'], name);
    assert.match(at(old)[0].message, new RegExp(`locked at ${old.replaceAll('.', '\\.')} in package-lock\\.json`));
    assert.match(at(old)[0].fix, new RegExp(ok.replaceAll('.', '\\.')));
    assert.deepEqual(at(ok), [], name);
    assert.deepEqual(lib({ 'package.json': pj({ [name]: old }) }).map((f) => f.severity), ['medium'], `${name} exact, no lockfile`);
    assert.deepEqual(lib({ 'package.json': pj({ [name]: `^${ok}` }) }), [], `${name} patched range`);
  }
});

test('0.12 a range that can install the patched version, without a lockfile, is INFO; tags and workspace ranges are not judged', () => {
  for (const v of ['^4.0.0', '>=4.0.0', '4.x']) assert.deepEqual(lib({ 'package.json': pj({ '@shopify/shopify-app-react-router': v }) }).map((f) => f.severity), ['info'], v);
  for (const v of ['latest', 'workspace:*', '*']) assert.deepEqual(lib({ 'package.json': pj({ '@shopify/shopify-app-react-router': v }) }), [], v);
});

test('0.12 HIGH (exit 1) needs a checkout or customer account extension of the same app', () => {
  const base = { 'shopify.app.toml': 'client_id = "x"\n', 'package.json': pj({ '@shopify/shopify-app-remix': '6.0.7' }) };
  const sev = (toml) => lib({ ...base, 'extensions/c/shopify.extension.toml': toml }).map((f) => f.severity);
  assert.deepEqual(sev(CHECKOUT_EXT), ['high']);
  assert.deepEqual(sev(ACCOUNT_EXT), ['high']);
  assert.deepEqual(sev('type = "checkout_ui_extension"\n'), ['high']);
  assert.deepEqual(sev(ADMIN_EXT), ['medium']);
  assert.deepEqual(sev(FUNCTION_EXT), ['medium'], 'a Shopify Function target is not a UI extension');
  assert.deepEqual(sev(CHECKOUT_EXT.replace('target =', '# target =')), ['medium'], 'a commented-out target does not count');
});

test('0.12 the extension is looked up from shopify.app.toml (web/package.json), and another app of a monorepo does not count', () => {
  const express = lib({ 'shopify.app.toml': 'client_id = "x"\n', 'web/package.json': pj({ '@shopify/shopify-app-express': '8.0.7' }), 'extensions/c/shopify.extension.toml': CHECKOUT_EXT });
  assert.deepEqual(express.map((f) => [f.severity, f.file]), [['high', 'web/package.json']]);
  const mono = lib({
    'apps/a/shopify.app.toml': 'client_id = "a"\n', 'apps/a/package.json': pj({ '@shopify/shopify-app-remix': '6.0.7' }),
    'apps/b/shopify.app.toml': 'client_id = "b"\n', 'apps/b/package.json': pj({ '@shopify/shopify-app-remix': '6.0.8' }), 'apps/b/extensions/c/shopify.extension.toml': CHECKOUT_EXT,
  });
  assert.deepEqual(mono.map((f) => [f.severity, f.file]), [['medium', 'apps/a/package.json']]);
});

test('0.12 a custom app keeps the severity: the patch is not tied to the public-app deadlines', () => {
  const f = lib({ 'shopify.app.toml': 'client_id = "x"\n', 'package.json': pj({ '@shopify/shopify-app-remix': '6.0.7' }), 'extensions/c/shopify.extension.toml': CHECKOUT_EXT,
    'app/shopify.server.ts': 'import { shopifyApp, AppDistribution } from "@shopify/shopify-app-remix/server";\nexport default shopifyApp({ distribution: AppDistribution.ShopifyAdmin, future: { expiringOfflineAccessTokens: true } });\n' });
  assert.deepEqual(f.map((x) => [x.severity, x.deadline]), [['high', undefined]]);
});

test('0.12 one finding per app library: @shopify/shopify-api next to an unpatched app library is not repeated', () => {
  assert.equal(lib({ 'package.json': pj({ '@shopify/shopify-app-express': '8.0.7', '@shopify/shopify-api': '15.1.3' }) }).length, 1);
  assert.deepEqual(lib({ 'package.json': pj({ '@shopify/shopify-app-express': '8.0.8', '@shopify/shopify-api': '15.1.3' }) }).map((f) => /^@shopify\/shopify-api /.test(f.message)), [true]);
});

test('0.12 Ruby, Python and PHP: the locked version decides', () => {
  const gem = (v) => lib({ 'Gemfile.lock': `GEM\n  specs:\n    shopify_api (${v})\n    shopify_app (23.0.3)\n` }).length;
  assert.deepEqual([gem('16.4.0'), gem('16.4.1'), gem('17.0.0')], [1, 0, 0]);
  const req = (line) => lib({ 'requirements.txt': `flask\n${line}\n` }).length;
  assert.deepEqual([req('shopifyapp==1.1.0'), req('shopifyapp==1.1.1'), req('shopifyapp~=1.1.0'), req('shopifyapp'), req('ShopifyAPI==12.0.0'), req('# shopifyapp==1.0.0')], [1, 0, 0, 0, 0, 0]);
  const uv = (v, file = 'uv.lock') => lib({ 'pyproject.toml': '[project]\nname = "a"\ndependencies = ["shopifyapp>=1.0"]\n', [file]: `[[package]]\nname = "shopifyapp"\nversion = "${v}"\n` });
  assert.match(uv('1.1.0')[0].message, /locked at 1\.1\.0 in uv\.lock/);
  assert.equal(uv('1.1.0', 'poetry.lock').length, 1);
  assert.equal(uv('1.1.1').length, 0);
  const php = (v) => lib({ 'composer.json': JSON.stringify({ require: { 'shopify/shopify-app-php': '^1.0' } }), 'composer.lock': JSON.stringify({ packages: [{ name: 'shopify/shopify-app-php', version: v }] }) }).length;
  assert.deepEqual([php('v1.1.0'), php('v1.1.1')], [1, 0]);
});

const HAND = (extra) => `import jwt from "jsonwebtoken";\nexport function check(token) {\n  const payload = jwt.verify(token, process.env.SHOPIFY_API_SECRET, { algorithms: ["HS256"], audience: process.env.SHOPIFY_API_KEY });\n  ${extra}\n  return new URL(payload.dest).hostname;\n}\n`;

test('0.12 hand-written check: no issuer, or only its hostname, is MEDIUM; issuer compared with /admin is silent', () => {
  const none = iss({ 'a.ts': HAND('') });
  assert.deepEqual(none.map((f) => [f.severity, f.line]), [['medium', 3]]);
  assert.match(none[0].message, /no check of the `iss` claim/);
  const host = iss({ 'a.ts': HAND('if (new URL(payload.iss).hostname !== new URL(payload.dest).hostname) throw new Error("x");') });
  assert.match(host[0].message, /hostname match alone is not enough/);
  assert.deepEqual(iss({ 'a.ts': HAND('if (payload.iss !== `${payload.dest}/admin`) throw new Error("x");') }), []);
  // a path under /admin is not the issuer check, and a comment is not code
  assert.equal(iss({ 'a.ts': HAND('if (payload.iss) fetch(`${payload.dest}/admin/oauth/access_token`);') }).length, 1);
  assert.equal(iss({ 'a.ts': HAND('// payload.iss must be `${payload.dest}/admin`') }).length, 1);
});

test('0.12 hand-written check: jose, Ruby, Python and PHP; a JWT of another system is not reported', () => {
  assert.equal(iss({ 'a.ts': 'const { payload } = await jwtVerify(t, key); // x\nconst shop = payload.dest; const s = "shopify";\n' }).length, 1);
  assert.equal(iss({ 'a.rb': 'p = JWT.decode(t, ENV["SHOPIFY_API_SECRET"], true, algorithm: "HS256")[0]\nshop = p["dest"]\n' }).length, 1);
  assert.equal(iss({ 'a.py': 'p = jwt.decode(t, SHOPIFY_SECRET, algorithms=["HS256"], audience=KEY)\nshop = p["dest"]\n' }).length, 1);
  assert.equal(iss({ 'a.py': 'p = jwt.decode(t, SHOPIFY_SECRET, algorithms=["HS256"], audience=KEY)\nshop = p["dest"]\nif p["iss"] != f"{shop}/admin":\n    raise ValueError()\n' }).length, 0);
  assert.equal(iss({ 'a.php': '<?php\n$p = JWT::decode($t, new Key($shopifySecret, "HS256"));\n$shop = $p->dest;\n' }).length, 1);
  assert.equal(iss({ 'a.ts': 'const user = jwt.verify(t, process.env.JWT_SECRET);\nexport const id = user.sub; // shopify\n' }).length, 0);
});

test('0.12 decodeSessionToken() of shopify-api does not check the issuer, so a direct call is MEDIUM also on the patched version', () => {
  const files = (extra) => ({ 'package.json': pj({ '@shopify/shopify-api': '15.1.4' }), 'mw.js': `export async function mw(req, res, next) {\n  const p = await shopify.session.decodeSessionToken(req.headers.authorization.slice(7));\n  ${extra}\n  next();\n}\n` });
  const f = idt(files(''));
  assert.deepEqual(f.map((x) => [x.id, x.severity]), [['IDTOKEN_ISSUER_UNCHECKED', 'medium']]);
  assert.match(f[0].message, /also in the patched 15\.1\.4/);
  assert.deepEqual(idt(files('if (p.iss !== `${p.dest}/admin`) return res.sendStatus(401);')), []);
});

test('0.12 text output has its own section, and the docs name the rules', () => {
  const r = scan(repo({ 'package.json': pj({ '@shopify/shopify-app-remix': '6.0.7' }) }));
  assert.match(formatText(r), /== ID token validation \(security patch\) ==\n\[MEDIUM\] package\.json:1  IDTOKEN_LIB_UNPATCHED/);
  assert.equal(VERSION, '0.12.0');
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const id of ['IDTOKEN_LIB_UNPATCHED', 'IDTOKEN_ISSUER_UNCHECKED']) assert.ok(readme.includes(id), id);
});

test('0.12 hostile input: long lines around the new patterns stay fast', () => {
  const t0 = Date.now();
  scan(repo({ 'a.ts': 'jwt.verify(' + '{dest '.repeat(60_000) + ' shopify', 'b.ts': 'jwt.verify(x) shopify ' + '.dest('.repeat(60_000), 'extensions/c/shopify.extension.toml': '"purchase.' + 'a.'.repeat(60_000), 'requirements.txt': 'shopifyapp' + ' '.repeat(200_000) + 'x' }));
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
});

test('0.12 an older @shopify/shopify-api next to an app library, or as a devDependency, is never HIGH', () => {
  const ext = { 'shopify.app.toml': 'client_id = "x"\nembedded = true\n', 'extensions/c/shopify.extension.toml': CHECKOUT_EXT };
  const sev = (files) => lib({ ...ext, ...files }).map((f) => f.severity);
  assert.deepEqual(sev({ 'package.json': pj({ '@shopify/shopify-app-react-router': '^4.0.6', '@shopify/shopify-api': '^12.0.0' }) }), ['medium']);
  assert.deepEqual(sev({ 'package.json': pj({ '@shopify/shopify-app-react-router': '^4.0.6' }), 'worker/package.json': pj({ '@shopify/shopify-api': '^12.0.0' }) }), ['medium']);
  assert.deepEqual(sev({ 'package.json': JSON.stringify({ devDependencies: { '@shopify/shopify-api': '^12.0.0' } }) }), ['medium']);
  assert.deepEqual(sev({ 'package.json': pj({ '@shopify/shopify-api': '^12.0.0' }) }), ['high']);
});

test('0.12 embedded = false in every app toml is MEDIUM', () => {
  const at = (files) => lib({ 'package.json': pj({ '@shopify/shopify-api': '12.0.0' }), 'extensions/c/shopify.extension.toml': CHECKOUT_EXT, ...files });
  assert.deepEqual(at({ 'shopify.app.toml': 'embedded = false\n' }).map((f) => f.severity), ['medium']);
  assert.match(at({ 'shopify.app.toml': 'embedded = false\n' })[0].message, /`embedded = false`/);
  assert.deepEqual(at({ 'shopify.app.toml': 'embedded = false\n', 'shopify.app.prod.toml': 'embedded = true\n' }).map((f) => f.severity), ['high']);
});

test('0.12 the kit helper adminShopFromClaims() counts as the issuer check', () => {
  assert.deepEqual(iss({ 'a.js': 'const claims = await shopify.session.decodeSessionToken(t);\nconst shop = adminShopFromClaims(claims);\n' }), []);
});
