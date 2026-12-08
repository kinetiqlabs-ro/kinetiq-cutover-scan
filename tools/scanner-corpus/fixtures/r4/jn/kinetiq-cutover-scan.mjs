#!/usr/bin/env node
// kinetiq-cutover-scan — static scan of a local Shopify app repo for the 2027 cutoffs:
//   * non-expiring offline access tokens (delisting 2027-01-01, Admin API 403 on 2027-04-01)
//   * ScriptTag usage (storefront injection stops 2027-03-01)
//   * missing / malformed [network_access] allowed_sources in shopify.app*.toml (deploys rejected 2026-12-08)
// Zero dependencies. Reads files only; makes no network calls; never prints or sends token values.
// Sources (checked 2026-12-07):
//   https://shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens
//   https://shopify.dev/docs/apps/build/online-store/script-tag-deprecation
//   https://shopify.dev/docs/apps/build/security/storefront/declare-network-access
//   https://shopify.dev/docs/apps/build/cli-for-apps/app-configuration (network_access)
// Library facts (checked 2026-12-08 on GitHub): kyon147/laravel-shopify v25.2.0 (2026-04-28) added the opt-in
// `expiring_offline_tokens` config; bold-commerce/go-shopify v5.0.0 (2026-11-23) added GetExpiringAccessToken & co.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VERSION = '0.7.0';

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.cache', 'coverage', 'vendor',
  '.shopify', '.turbo', '.vercel', '.output', 'tmp', 'log', 'logs', '__pycache__', '.venv', 'venv',
  'locales', 'translations', 'i18n', 'lang',
]);
const TEST_DIRS = new Set(['test', 'tests', 'spec', '__tests__', '__mocks__', 'mocks', 'fixtures', 'e2e', 'cypress',
  '__e2etests__', '__e2e__', '__fixtures__', '__snapshots__', '__test-helpers__', '__test-helpers', 'test-helpers']);
const TEST_FILE = /\.(test|spec)\.[a-z]+$|_(test|spec)\.(rb|py|go|php)$|^test_.*\.py$/i;
const EXTS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte',
  '.rb', '.erb', '.php', '.py', '.go', '.java', '.kt', '.cs', '.rs', '.ex', '.exs',
  '.toml', '.json', '.yml', '.yaml', '.graphql', '.gql', '.env', '.prisma',
]);
const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock']);
const MAX_BYTES = 1_000_000;

// Finding codes in one place: rules that depend on other rules (network access reads the ScriptTag findings)
// refer to these constants, not to string literals.
export const ID = Object.freeze({
  NETWORK_ACCESS_ENTRY: 'NETWORK_ACCESS_ENTRY',
  NETWORK_ACCESS_EXTENSION_ONLY: 'NETWORK_ACCESS_EXTENSION_ONLY',
  NETWORK_ACCESS_MISSING: 'NETWORK_ACCESS_MISSING',
  NETWORK_ACCESS_OK: 'NETWORK_ACCESS_OK',
  SCRIPTTAG_DELETE: 'SCRIPTTAG_DELETE',
  SCRIPTTAG_GQL_QUERY: 'SCRIPTTAG_GQL_QUERY',
  SCRIPTTAG_GQL_WRITE: 'SCRIPTTAG_GQL_WRITE',
  SCRIPTTAG_ORDER_STATUS: 'SCRIPTTAG_ORDER_STATUS',
  SCRIPTTAG_REST: 'SCRIPTTAG_REST',
  SCRIPTTAG_REST_READ: 'SCRIPTTAG_REST_READ',
  SCRIPTTAG_RUBY_CONFIG: 'SCRIPTTAG_RUBY_CONFIG',
  SCRIPTTAG_SCOPE: 'SCRIPTTAG_SCOPE',
  TOKEN_API_LIB_OLD: 'TOKEN_API_LIB_OLD',
  TOKEN_AUTH_LIB: 'TOKEN_AUTH_LIB',
  TOKEN_EXPIRING_ELSEWHERE: 'TOKEN_EXPIRING_ELSEWHERE',
  TOKEN_EXPIRING_OK: 'TOKEN_EXPIRING_OK',
  TOKEN_EXPIRING_UNCERTAIN: 'TOKEN_EXPIRING_UNCERTAIN',
  TOKEN_EXPIRING_ZERO: 'TOKEN_EXPIRING_ZERO',
  TOKEN_EXPRESS_LIB: 'TOKEN_EXPRESS_LIB',
  TOKEN_FLAG_DYNAMIC: 'TOKEN_FLAG_DYNAMIC',
  TOKEN_FLAG_FALSE: 'TOKEN_FLAG_FALSE',
  TOKEN_FLAG_MISSING: 'TOKEN_FLAG_MISSING',
  TOKEN_FLAG_OK: 'TOKEN_FLAG_OK',
  TOKEN_LIB_CALL: 'TOKEN_LIB_CALL',
  TOKEN_NO_EXPIRING_PARAM: 'TOKEN_NO_EXPIRING_PARAM',
  TOKEN_NO_REFRESH: 'TOKEN_NO_REFRESH',
  TOKEN_ONLINE_ONLY: 'TOKEN_ONLINE_ONLY',
  TOKEN_REACT_ROUTER_LIB_OLD: 'TOKEN_REACT_ROUTER_LIB_OLD',
  TOKEN_REFRESH_NOT_STORED: 'TOKEN_REFRESH_NOT_STORED',
  TOKEN_REFRESH_UNUSED: 'TOKEN_REFRESH_UNUSED',
  TOKEN_REFRESH_REQUEST: 'TOKEN_REFRESH_REQUEST',
  TOKEN_EXPRESS_LIB_OLD: 'TOKEN_EXPRESS_LIB_OLD',
  TOKEN_RAW_SESSION_USE: 'TOKEN_RAW_SESSION_USE',
  TOKEN_REMIX_LIB_OLD: 'TOKEN_REMIX_LIB_OLD',
  TOKEN_RUBY_FLAG_DYNAMIC: 'TOKEN_RUBY_FLAG_DYNAMIC',
  TOKEN_RUBY_FLAG_FALSE: 'TOKEN_RUBY_FLAG_FALSE',
  TOKEN_RUBY_FLAG_MISSING: 'TOKEN_RUBY_FLAG_MISSING',
  TOKEN_RUBY_FLAG_OK: 'TOKEN_RUBY_FLAG_OK',
  TOKEN_RUBY_GEM_OLD: 'TOKEN_RUBY_GEM_OLD',
  TOKEN_SESSION_NO_REFRESH_COLUMNS: 'TOKEN_SESSION_NO_REFRESH_COLUMNS',
  TOKEN_SHOPS_NO_REFRESH_COLUMNS: 'TOKEN_SHOPS_NO_REFRESH_COLUMNS',
});

export const DEADLINES = {
  network_access: '2026-12-08 deploys and App Store submissions rejected without allowed_sources; 2027-01-01 public apps delisted and blocked from new installs (existing installs keep working)',
  tokens: '2027-01-01 delisting / new installs blocked; 2027-04-01 Admin API returns 403',
  scripttags_storefront: '2027-03-01 Shopify stops injecting script tags into storefronts (create/update blocked since 2026-10-01)',
  scripttags_order_status: 'already stopped: 2026-08-26 (Plus stores: 2025-08-28)',
};

const RE = {
  // also without a leading slash ("admin/oauth/access_token" appended to a base URL); the match starts at "admin"
  tokenEndpoint: /(?:^|(?<=[\/'"`]))admin\/oauth\/access_token\b/,
  // "/oauth/access_token" appended to a base URL that the file builds with "/admin" (`"%s/oauth/access_token" % api_domain`,
  // `api_domain + "/oauth/access_token"`): the match starts at "oauth". Only counted when the file also names an /admin base.
  tokenEndpointRel: /(?<=['"`]\/|%s\/|\}\/)oauth\/access_token\b/,
  adminBase: /(?:['"`]|%s|\})\/admin(?:['"`\/\s)]|$)/m,
  // JWT audience / *_AUDIENCE constant holding the endpoint: a name for the token URL, not a request to it
  // (tail only: the identifier before the operator is read with a backwards loop in endsWithAudience, which is linear)
  audienceOperatorTail: /(?:=>|[:=])\s*[\[(]?\s*[a-z]?$/i,
  tokenExchangeGrant: /urn:ietf:params:oauth:grant-type:token-exchange/,
  shopifyTokenType: /urn:shopify:params:oauth:token-type:/,
  clientCredentials: /\bgrant_type['"]?\s*(?:=>|[:=,])\s*['"]?client_credentials\b/,
  rawTokenHeader: /['"`]x-shopify-access-token['"`]/i,
  // loadSession / findSessionsByShop, or a Prisma query on the template's Session table (`prisma.session.findFirst(`)
  rawSessionLoad: /\b(?:loadSession|findSessionsByShop)\s*\(|\.session\.find(?:First|Unique|Many)\w*\s*\(/,
  rawAccessToken: /\.accessToken\b/,
  unauthenticatedAdmin: /\bunauthenticated\.admin\s*\(/,
  onlineTokenType: /urn:shopify:params:oauth:token-type:online-access-token/,
  offlineTokenType: /urn:shopify:params:oauth:token-type:offline-access-token/,
  // expiring=<v>, expiring: <v>, "expiring" => <v>, 'expiring', '1', "expiring": {"1"}, Expiring: 1
  expiringParam: /\bexpiring['"]?\]?\s*(?:=>|[:=,])\s*\{?\s*(['"]?)([^\s,;)}\]'"&]{0,200})\1?/gi,
  refreshToken: /\brefresh_token\b|\brefreshToken\b/,
  // Shopify refresh handling: the library's helpers, or a grant_type=refresh_token request to /admin/oauth/access_token
  refreshContext: /\bauth\.refreshToken\s*\(|\bensureOfflineTokenIsNotExpired\b|\brefresh_access_token\b|\b[rR]efreshAccessToken\b|::RefreshToken\b|\bunauthenticated\.admin\s*\(|\bnew\s+TokenManager\s*\(/,
  refreshGrant: /\bgrant_type['"]?\s*(?:=>|[:=,])\s*\{?\s*['"]?refresh_token\b/,
  // a client built from a loaded session: new shopify.api.clients.Graphql({ session }) / clients.Rest({ session })
  sessionClient: /\bclients\.(?:Graphql|Rest|Storefront)\s*\(\s*\{[^}]*\bsession\b|\bnew\s+\w*(?:Graphql|Rest)(?:Client)?\s*\(\s*\{[^}]*\bsession\b/,
  refreshKey: /\brefresh_token['"]?\s*(?:=>|[:=,])/,
  codeKey: /['"]?\bcode['"]?\s*(?:=>|[:=])(?![=>])|[{,]\s*code\s*[,}]/,
  shopifyAppPkg: /['"]@shopify\/shopify-app-(remix|react-router|express)(?:\/[\w-]+)?['"]/,
  shopifyAppCall: /\bshopifyApp\s*\(/,
  expiringFlag: /\bexpiringOfflineAccessTokens\s*:\s*([\w.$]+)/,
  libTokenExchange: /\.auth\.tokenExchange\s*\(/,
  libAuthCallback: /\.auth\.callback\s*\(/,
  rubyContextSetup: /ShopifyAPI::Context\.setup\s*\(/,
  rubyFlag: /\bexpiring_offline_access_tokens\s*(?::|=>)\s*([\w.:\[\]'"]+)/,
  rubyScriptTagsConfig: /\bconfig\.script_?tags\s*=(?!\s*(?:\[\s*\]|nil\b))/,
  // laravel-shopify config: 'scripttags' => [ [ 'src' => ... ] ] (non-empty; the package creates them on every auth)
  phpScriptTagsConfig: /['"]script_?tags['"]\s*=>\s*\[(?!\s*\])/,
  // Token issued inside a dependency: we can only point at it.
  // [regex, name, hard, needsShopify]: hard = the library's current source never sends `expiring` (checked December
  // 2026), so the call is a non-expiring token request (HIGH); the others only point at a library we cannot judge
  // (MEDIUM). Generic method names (request_token, GetAccessToken, OAuth::callback) count only in a file that mentions Shopify.
  hiddenAuthLibs: [
    [/['"]@shopify\/koa-shopify-auth['"]/, '@shopify/koa-shopify-auth (archived)', true, false],
    [/\bprovider\s+:shopify\b/, 'omniauth-shopify-oauth2 (provider :shopify)', false, false],
    // the `use Shopify\Auth\OAuth;` import alone is not a call (Utils.php imports it for getOfflineSessionId); only OAuth::callback( is
    [/\bOAuth::callback\s*\(/, 'shopify/shopify-api (PHP) OAuth::callback', true, true],
    [/\.request_token\s*\(/, 'ShopifyAPI Python Session.request_token', true, true],
    // go-shopify (a `.GetAccessToken(` call in a file that imports go-shopify) is handled by the Go rules in scan(): the label
    // comes from the import, not from the method name, which any repo can define itself.
    [/['"](?:osiset\/laravel-shopify|kyon147\/laravel-shopify)['"]|(?<![\w.\/\-])shopify-app\.php\b/, 'laravel-shopify', false, false],
  ],
  // go-shopify (bold-commerce, v5.0.0 of 2026-11-23): an import of a go-shopify path, expiring calls, the plain call
  goImport: /["'`][^"'`\n]*go-shopify[^"'`\n]*["'`]/,
  goExpiringCall: /\.(?:GetExpiringAccessToken|ExchangeIDTokenForExpiringAccessToken|MigrateToExpiringAccessToken)\s*\(/,
  goGetAccessToken: /\.GetAccessToken\s*\(/,
  // shopify-api <= 6 style (no expiring support at all): Shopify.Auth.beginAuth / validateAuthCallback
  oldApiAuth: /\bAuth\.(?:validateAuthCallback|beginAuth)\s*\(/,
  // The path tail is bounded ({1,200}) so a long line of repeated "script_tags/x" stays linear.
  restScriptTagPath: /script_tags(?:\/[^\s'"`]{1,200})?\.json|\bpath\s*:\s*['"`]script_tags\b|\/script_tags\b|\(\s*['"`]script_tags['"`]\s*[,)]/,
  restScriptTagClass: /\bnew\s+[\w.\\]*ScriptTag\s*\(|\bresources\.ScriptTag\b|\brest(?:Resources)?\.ScriptTag\b|ShopifyAPI::ScriptTag\b|\bScriptTag::\w+|\bshopify\.ScriptTag\b|\bScriptTag\.(?:all|find|create|delete|count|save)\b|\.ScriptTag\.(?:Create|Update|Delete|List|Count|Get)\s*\(/,
  gqlWrite: /\bscriptTag(Create|Update)\b/,
  gqlDelete: /\bscriptTagDelete\b/,
  gqlQuery: /\bscriptTags\s*(?:\(\s*(?:first|last|after|before|src|query)\s*:|\{)/,
  orderStatusScope: /\b(ORDER_STATUS|order_status)\b|display_?[sS]cope['"]?\s*(?:=>|[:=])\s*['"]?(all|ALL)\b/,
  scope: /\b(write_script_tags|read_script_tags)\b|(?:scopes?\s*=\s*['"][^'"]{0,500}\bscript_tags\b)/i,
  // A scope mention only counts in a scope context (config file, or a scopes key / SCOPES a few lines above),
  // not in prose such as an error message that names the scope.
  scopeContext: /\bscopes?['"]?\s*(?:=>|[:=])|\bSCOPES\b|\baccess_scopes\b/i,
};

// ---------------------------------------------------------------- helpers

// A folder that holds a copy of the Kinetiq Cutover Kit (LICENSE.md / README.md with the kit's first line).
// Its sample extensions and tools are not the app's own code, so the folder is skipped and reported.
function isKitDir(dir, entries) {
  for (const [name, head] of [['LICENSE.md', '# Kinetiq Cutover Kit: License'], ['README.md', '# Kinetiq Cutover Kit']]) {
    if (!entries.some((e) => e.isFile() && e.name === name)) continue;
    try {
      const fd = fs.openSync(path.join(dir, name), 'r');
      try {
        const buf = Buffer.alloc(200);
        const n = fs.readSync(fd, buf, 0, 200, 0);
        const first = buf.toString('utf8', 0, n).replace(/^\ufeff/, '').split(/\r?\n/, 1)[0].trim();
        if (first.startsWith(head)) return true;
      } finally { fs.closeSync(fd); }
    } catch { /* unreadable: not a kit */ }
  }
  return false;
}

function* walk(root, includeTests, onKit) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    if (dir !== root && isKitDir(dir, entries)) { onKit?.(dir); continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && (includeTests || !TEST_DIRS.has(e.name))) stack.push(full);
        continue;
      }
      if (!e.isFile() || SKIP_FILES.has(e.name)) continue;
      if (e.name === 'Gemfile.lock') { yield full; continue; }
      if (!includeTests && TEST_FILE.test(e.name)) continue;
      if (e.name.endsWith('.d.ts')) continue; // generated type declarations
      const ext = path.extname(e.name).toLowerCase();
      const isEnv = e.name === '.env' || e.name.startsWith('.env.');
      if (!EXTS.has(ext) && !isEnv) continue;
      yield full;
    }
  }
}

/// Blank out comments while keeping every offset and newline in place,
// so matches never come from commented-out code and line numbers stay exact.
const HASH_COMMENTS = new Set(['.rb', '.erb', '.py', '.toml', '.yml', '.yaml', '.env', '.ex', '.exs', '.graphql', '.gql']);
const SLASH_COMMENTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte',
  '.go', '.java', '.kt', '.cs', '.rs', '.prisma']);
// Only these languages have /regex/ literals, whose quotes and slashes must not start strings or comments.
const REGEX_LITERAL_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte']);
const REGEX_PREV = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'await', 'yield']);
const IDENT = /[A-Za-z0-9_$]/;

// Closing "/" of a regex literal starting at text[start] === "/". Returns { end } or, when the rest of the line
// does not look like one (the slash is a division), { end: -1, stop } with the position where the look-ahead gave
// up, so the caller never re-scans the same stretch (keeps long look-alike lines linear).
function regexLiteralEnd(text, start) {
  let inClass = false;
  const stop = Math.min(text.length, start + 2000); // real regex literals are short
  for (let i = start + 1; i < stop; i++) {
    const c = text[i];
    if (c === '\n' || c === '\r') return { end: -1, stop: i };
    if (c === '\\') { i++; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return i > start + 1 ? { end: i } : { end: -1, stop: i };
  }
  return { end: -1, stop };
}

export function stripComments(text, rel) {
  const base = path.posix.basename(rel);
  const ext = base.startsWith('.env') ? '.env' : path.posix.extname(base).toLowerCase();
  const hash = HASH_COMMENTS.has(ext) || ext === '.php';
  const slash = SLASH_COMMENTS.has(ext) || ext === '.php';
  if (!hash && !slash) return text;
  const regexLiterals = REGEX_LITERAL_EXTS.has(ext);
  const ranges = []; // [start, end) spans to blank
  let i = 0, quote = null;
  const tmplStack = []; // brace depth of each open `${ ... }` (JS family)
  let noRegexUntil = 0;
  let lastSig = '', word = '', lineStart = true; // last significant char, the identifier ending there, nothing but spaces on this line yet
  while (i < text.length) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i += 2; continue; }
      // `${ ... }` inside a template literal is code again (nested templates, strings and `//` inside it are real syntax)
      if (quote === '`' && regexLiterals && c === '$' && text[i + 1] === '{' && tmplStack.length < 50) {
        tmplStack.push(0); quote = null; lastSig = '{'; word = ''; lineStart = false; i += 2; continue;
      }
      if (c === quote || (c === '\n' && quote !== '`')) quote = null;
      i++; continue;
    }
    if (tmplStack.length && c === '{') tmplStack[tmplStack.length - 1]++;
    else if (tmplStack.length && c === '}') {
      if (tmplStack[tmplStack.length - 1] === 0) { tmplStack.pop(); quote = '`'; lastSig = '`'; word = ''; i++; continue; }
      tmplStack[tmplStack.length - 1]--;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; lastSig = c; word = ''; lineStart = false; i++; continue; }
    if (slash && c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i); const e = end < 0 ? text.length : end; ranges.push([i, e]); i = e; continue;
    }
    if (slash && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2); const e = end < 0 ? text.length : end + 2; ranges.push([i, e]); i = e; continue;
    }
    if (hash && c === '#' && !(ext === '.rb' && text[i + 1] === '{')) {
      const end = text.indexOf('\n', i); const e = end < 0 ? text.length : end; ranges.push([i, e]); i = e; continue;
    }
    if (regexLiterals && c === '/' && i >= noRegexUntil) {
      const operatorBefore = lastSig === '' || REGEX_PREV.has(lastSig) || (IDENT.test(lastSig) && REGEX_KEYWORDS.has(word));
      let end = -1;
      if (operatorBefore || lineStart) {
        const r = regexLiteralEnd(text, i);
        end = r.end;
        if (end < 0) noRegexUntil = r.stop;
        else if (!operatorBefore) {
          // a line that merely starts with "/": only a regex if it looks like one (no leading space, used like a value after it)
          let k = end + 1;
          while (k < text.length && /[a-z]/.test(text[k])) k++;
          if (text[i + 1] === ' ' || !/[.,;)\]}:?!&|\s]/.test(text[k] ?? '\n')) end = -1;
        }
      }
      if (end > 0) {
        i = end + 1;
        while (i < text.length && /[a-z]/.test(text[i])) i++; // flags
        lastSig = 'a'; word = 'regex'; lineStart = false;
        continue;
      }
    }
    if (c === '\n') lineStart = true;
    else if (c !== ' ' && c !== '\t' && c !== '\r') {
      lineStart = false;
      if (IDENT.test(c)) { word = (i > 0 && IDENT.test(text[i - 1])) ? word + c : c; } else word = '';
      lastSig = c;
    }
    i++;
  }
  if (!ranges.length) return text;
  const parts = [];
  let pos = 0;
  for (const [a, b] of ranges) {
    parts.push(text.slice(pos, a), text.slice(a, b).replace(/[^\n\r]/g, ' '));
    pos = b;
  }
  parts.push(text.slice(pos));
  return parts.join('');
}

// Line lookup, built on first use (most files never need it).
function makeLineOf(text) {
  let starts = null;
  return (index) => {
    if (!starts) {
      starts = [0];
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) starts.push(i + 1);
      }
    }
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

function firstMatch(text, re) {
  const m = re.exec(text);
  return m ? { index: m.index, match: m[0], groups: m } : null;
}

// expiring value classification: ok | zero | bool | dynamic
function classify(raw) {
  const v = raw.toLowerCase();
  if (v === '1') return 'ok';
  if (v === 'true') return 'bool';
  if (v === '0' || v === 'false') return 'zero';
  return 'dynamic';
}

// Is the `expiring` assignment under a condition (`if (x) body.expiring = '1'`, `x ? {expiring: 1} : {}`, `x && ...`)?
// Then it is not sent on every request: treated as dynamic.
const COND_SAME_LINE = /\b(?:if|unless|elsif|elseif|else|when)\b[^\n{]*$|\s\?\s[^:\n]*$|&&[^,\n]*$|\|\|[^,\n]*$|^[ \t]*[?:][ \t][^\n]*$/;
// Head of a conditional block (the line that opens the block the `expiring` assignment sits in) and of a function.
const COND_HEAD = /^[ \t]*(?:\}[ \t]*)?(?:else[ \t]+if|elseif|elsif|elif|if|unless|else|case|when|switch|match)\b(?![ \t]*[=.,)])/;
const LOOP_HEAD = /^[ \t]*(?:\}[ \t]*)?(?:for|while|catch|with|try|do|finally|begin|until|loop)\b/;
const FN_HEAD = /\b(?:function|def|defp|class|module|fn|func|sub|lambda)\b|=>[ \t]*\{?[ \t]*$|\)[ \t]*(?::[^{;=]+)?\{[ \t]*$/;
const indentLen = (l) => { let n = 0; while (n < l.length && (l[n] === ' ' || l[n] === '\t')) n++; return n; };

// Is the `expiring` at idx inside a conditional block (if / else / unless / case / when / switch) that ends before the
// request? Walks up the chain of less-indented lines (the block heads) until a function head. Works for brace and
// indent languages alike. Returns { lo, hi } (the block's text range) or null.
function blockConditional(text, idx) {
  let pos = lineStartNear(text, idx, 300);
  let cur = indentLen(text.slice(pos, pos + 200));
  for (let hops = 0; hops < 80 && pos > 0; hops++) {
    const pe = pos - 1;
    const ps = lineStartNear(text, pe, 300);
    const l = text.slice(ps, pe);
    pos = ps;
    if (/^\s*$/.test(l)) continue;
    const ind = indentLen(l);
    if (ind >= cur) continue;
    if (COND_HEAD.test(l)) {
      let hi = text.length, p2 = pe + 1;
      for (let n = 0; n < 400 && p2 < text.length; n++) {
        let nl = text.indexOf('\n', p2); if (nl < 0) nl = text.length;
        const ln = text.slice(p2, Math.min(nl, p2 + 300));
        if (!/^\s*$/.test(ln) && indentLen(ln) <= ind) { hi = p2; break; }
        p2 = nl + 1;
      }
      return { lo: ps, hi };
    }
    if (!LOOP_HEAD.test(l) && FN_HEAD.test(l)) return null;
    cur = ind;
    if (cur === 0) return null;
  }
  return null;
}

// `{ ..., expiring: 1 } if cond else {...}` / `{...} if cond`: the conditional follows the literal that holds `expiring`.
function followedByCondition(text, end) {
  const after = text.slice(end, end + 400);
  let depth = 0, close = -1;
  for (let k = 0; k < after.length; k++) {
    const c = after[k];
    if (c === '\n') break;
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') { if (depth === 0) { close = k; break; } depth--; }
  }
  return close >= 0 && /^[ \t]*(?:if|unless)\s/.test(after.slice(close + 1, close + 40));
}
const COND_PREV_LINE = /^\s*(?:\}\s*)?(?:else\b|(?:else\s+)?if\b|unless\b|elsif\b)[^\n]*$/;
// Start of the line holding idx, looking back at most `max` characters (an enormous line is cut there, so a file with
// thousands of matches on one line stays linear).
function lineStartNear(text, idx, max = 300) {
  const from = Math.max(0, idx - max);
  const k = text.slice(from, idx).lastIndexOf('\n');
  return k < 0 ? from : from + k + 1;
}

function isConditional(text, index, end = index) {
  const ls = lineStartNear(text, index, 200);
  if (COND_SAME_LINE.test(text.slice(Math.max(ls, index - 200), index))) return true;
  if (/^[^\n,;)}\]]{0,80}?\s(?:if|unless)\s/.test(text.slice(end, end + 120))) return true; // postfix `... if cond`
  if (followedByCondition(text, end)) return true; // `{ ..., expiring: 1 } if cond else {...}`
  if (ls === 0) return false;
  const pls = lineStartNear(text, ls - 1, 300);
  // `if (x)` on the previous line with a brace-less body. A previous line that opens a block (ends with `{` or `:`) is the
  // block rule's case (blockConditional), which also knows where the block ends.
  const prev = text.slice(pls, Math.min(ls - 1, pls + 300));
  return COND_PREV_LINE.test(prev) && !/[{:][ \t\r]*$/.test(prev);
}

const MAX_BLOCK_CHECKS = 300; // per text: the block walk is bounded work, a file full of `expiring` words stays linear
function allExpiring(text) {
  const out = [];
  const g = globalOf(RE.expiringParam);
  let m, blockChecks = 0;
  while ((m = g.exec(text))) {
    // "expiring=1." in prose / a sentence: drop the trailing punctuation (backwards loop: linear)
    let end = m[2].length;
    while (end > 0 && (m[2][end - 1] === '.' || m[2][end - 1] === '!' || m[2][end - 1] === ':')) end--;
    const raw = m[2].slice(0, end);
    let kind = classify(raw);
    const cond = kind !== 'zero' && isConditional(text, m.index, m.index + m[0].length);
    if (cond) kind = 'dynamic';
    // a conditional block around the assignment counts only for requests outside that block (see the request judgement)
    const condBlock = kind !== 'zero' && !cond && blockChecks++ < MAX_BLOCK_CHECKS ? blockConditional(text, m.index) : null;
    out.push({ index: m.index, raw, kind, cond, condBlock });
  }
  return out;
}

// Is `pre` (the text before an endpoint match on its line) `aud: '`, `audience => "`, `FOO_AUDIENCE = ` ...? Linear: one
// anchored tail test, then the identifier before the operator is read backwards and tested alone.
function endsWithAudience(pre) {
  let q = -1;
  for (let i = pre.length - 1; i >= 0; i--) { const c = pre[i]; if (c === '"' || c === "'" || c === '`') { q = i; break; } }
  const head = q < 0 ? pre : pre.slice(0, q);
  const op = RE.audienceOperatorTail.exec(head);
  if (!op) return false;
  let e = op.index;
  while (e > 0 && /[\s'"\]]/.test(head[e - 1])) e--;
  let s = e;
  while (s > 0 && /\w/.test(head[s - 1])) s--;
  return /audience|^aud$/i.test(head.slice(s, e));
}

// The token endpoint named as a request target (not in an error message, docstring or heredoc).
function hasTokenEndpoint(t) {
  for (const re of endpointRegexes(t)) {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(t)) && n++ < 20) if (!endpointIsProse(t, m.index)) return true;
  }
  return false;
}
// The endpoint patterns that apply to a file: the full path always; the "/oauth/access_token" tail (a base URL built with
// /admin) only in a file that names an /admin base and mentions Shopify.
function endpointRegexes(t) {
  return RE.adminBase.test(t) && /shopify/i.test(t) ? [RE.tokenEndpoint, RE.tokenEndpointRel] : [RE.tokenEndpoint];
}
const isTokenContext = (t) => hasTokenEndpoint(t) || RE.tokenExchangeGrant.test(t) || RE.offlineTokenType.test(t)
  || /\b(?:subject_token|requested_token_type|client_secret|grant_type)\b/.test(t);


// ---------------------------------------------------------------- network_access helpers

const APP_TOML = /(^|\/)shopify\.app(\.[^/]+)?\.toml$/;
const EXT_TOML = /(^|\/)shopify\.extension\.toml$/;
// Hosts shared by many owners (explicit, short list; the docs give github.io, s3.amazonaws.com and
// *.amazonaws.com as examples, the rest follow the same "shared by many owners / public suffix" rule).
const SHARED_SUFFIXES = new Set(['github.io', 'gitlab.io', 'herokuapp.com', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev',
  'web.app', 'firebaseapp.com', 'appspot.com', 'azurewebsites.net', 'blogspot.com', 'cloudfront.net', 'amazonaws.com']);
// Of those, the storage hosts (and amazonaws.com) are the ones the documentation / CLI treat specially (bucket form);
// the rest are this scanner's own list and only get a MEDIUM "too broad" note.
const DOCUMENTED_SHARED = (bare) => /^s3(\.[a-z0-9-]+)?\.amazonaws\.com$/.test(bare) || bare === 'amazonaws.com'
  || bare === 'storage.googleapis.com' || bare === 'firebasestorage.googleapis.com';
const SHOPIFY_DOMAINS = ['myshopify.com', 'shopifycdn.com', 'shopify.com'];
const hostIsOrUnder = (host, dom) => host === dom || host.endsWith('.' + dom);
const isIp = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[');
const isLocalhost = (h) => h === 'localhost' || h.endsWith('.localhost');

// Spans [start, end) of multi-line strings ("""...""" and '''...''') in a TOML text: a table header or key written inside
// one is text, not TOML. Single-line strings and comments are skipped so a quote inside them cannot open a span.
let spanCache = { text: null, spans: [] };
function tomlStringSpans(text) {
  if (spanCache.text === text) return spanCache.spans;
  const spans = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '#') { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; continue; }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const q = text.slice(i, i + 3);
      let k = i + 3;
      while (k < text.length && !text.startsWith(q, k)) k += (q[0] === '"' && text[k] === '\\') ? 2 : 1;
      // a closing run of 4-5 quotes keeps the extra quotes inside the string
      let end = Math.min(text.length, k + 3);
      while (end < text.length && text[end] === q[0] && end - k < 5) end++;
      spans.push([i, end]); i = end; continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== '\n') k += (c === '"' && text[k] === '\\') ? 2 : 1;
      i = k + 1; continue;
    }
    i++;
  }
  spanCache = { text, spans };
  return spans;
}
const inSpans = (spans, idx) => { for (const [a, b] of spans) { if (idx < a) return false; if (idx < b) return true; } return false; };
// First match of a global multiline regex at or after `from` that does not start inside a multi-line string.
function execOutsideStrings(re, text, from = 0) {
  const spans = tomlStringSpans(text);
  re.lastIndex = from;
  let m, n = 0;
  while ((m = re.exec(text)) && n++ < 5000) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    if (!inSpans(spans, m.index)) return m;
  }
  return null;
}

// Text of a [table] (up to the next table header), with its offset in the file.
function tomlTable(text, name) {
  // Header spellings: [name], [ name ], ["name"], ['name'] (dotted names: every part may be quoted, spaces around dots).
  const part = (x) => `(?:${x}|"${x}"|'${x}')`;
  const dotted = name.split('.').map((x) => part(x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('[ \\t]*\\.[ \\t]*');
  const h = execOutsideStrings(new RegExp(`^[ \\t]*\\[[ \\t]*${dotted}[ \\t]*\\][ \\t]*(?:\\r?\\n|$)`, 'gm'), text);
  if (!h) return null;
  const start = h.index + h[0].length;
  const next = execOutsideStrings(/^[ \t]*\[/gm, text, start);
  return { start, headerIndex: h.index, body: text.slice(start, next ? next.index : text.length) };
}

// Parse the string literals of an array whose opening "[" is just before position i of text.
function parseStringArray(text, i, base) {
  const items = [];
  let closed = false;
  while (i < text.length) {
    const c = text[i];
    if (c === ']') { closed = true; break; }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      // multiline basic / literal string; a newline right after the opening quotes is dropped
      const q = text.slice(i, i + 3);
      let k = i + 3, val = '';
      if (text[k] === '\r' && text[k + 1] === '\n') k += 2; else if (text[k] === '\n') k++;
      while (k < text.length && !text.startsWith(q, k)) { if (q[0] === '"' && text[k] === '\\') { val += text[k + 1] ?? ''; k += 2; continue; } val += text[k]; k++; }
      items.push({ value: val.trim(), index: base + i });
      i = k + 3; continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1, val = '';
      while (k < text.length && text[k] !== c && text[k] !== '\n') { if (c === '"' && text[k] === '\\') { val += text[k + 1] ?? ''; k += 2; continue; } val += text[k]; k++; }
      items.push({ value: val, index: base + i });
      i = k + 1; continue;
    }
    i++;
  }
  return { items, closed };
}

// allowed_sources / allowed_navigation_hosts, in any of the valid TOML spellings:
//   [network_access] + key = [..]   (bare, "quoted" or 'quoted' key)
//   network_access = { key = [..] } (top-level inline table)
//   network_access.key = [..]       (top-level dotted key)
// Returns null when the key is absent.
function findNetworkArray(text, table, key) {
  const k = `["']?${key}["']?`;
  const ws = '[ \t]*';
  if (table) {
    const m = execOutsideStrings(new RegExp(`^${ws}${k}${ws}=${ws}\\[`, 'gm'), text, table.start);
    if (m && m.index < table.start + table.body.length) {
      const r = parseStringArray(text, m.index + m[0].length, 0);
      return { ...r, index: m.index };
    }
  }
  const firstHeader = execOutsideStrings(/^[ \t]*\[/gm, text);
  const top = firstHeader ? text.slice(0, firstHeader.index) : text;
  const dotted = execOutsideStrings(new RegExp(`^${ws}["']?network_access["']?${ws}\\.${ws}${k}${ws}=${ws}\\[`, 'gm'), top);
  if (dotted) { const r = parseStringArray(top, dotted.index + dotted[0].length, 0); return { ...r, index: dotted.index }; }
  const inline = execOutsideStrings(/^[ \t]*["']?network_access["']?[ \t]*=[ \t]*\{/gm, top);
  if (inline) {
    const from = inline.index + inline[0].length;
    const end = top.indexOf('}', from);
    const body = top.slice(from, end < 0 ? top.length : end + 1);
    const m = new RegExp(`(?:^|[{,\\s])${k}${ws}=${ws}\\[`).exec(body);
    if (m) { const r = parseStringArray(body, m.index + m[0].length, from); return { ...r, index: from + m.index }; }
  }
  return null;
}

// Positive grammar of Shopify CLI for allowed_sources:  ^(https|wss)://(\*\.)?(label\.)+label(:port)?$
// plus the documented bucket-path form on shared storage hosts. Anything else is reported with the reason.
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
// Second-level labels that make "<label>.<cc>" look like a public suffix (co.uk, com.au, ac.jp ...).
const SLD_LABELS = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'nom', 'ltd', 'plc', 'mil', 'sch']);

function parseOrigin(v) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(v);
  if (!m) return null;
  const rest = m[2];
  const end = rest.search(/[\/?#]/);
  const authority = (end < 0 ? rest : rest.slice(0, end)).toLowerCase();
  const tail = end < 0 ? '' : rest.slice(end);
  return { scheme: m[1].toLowerCase(), authority, tail };
}

function sourceProblems(v) {
  const out = [];
  if (v === '') return ['empty entry'];
  if (/[A-Z]/.test(v)) out.push('not lowercase');
  if (/\s/.test(v)) out.push('contains whitespace');
  const o = parseOrigin(v);
  if (!o) { out.push('no scheme: use a lowercase https:// or wss:// origin'); return out; }
  if (o.scheme !== 'https' && o.scheme !== 'wss') out.push(`scheme ${o.scheme}:// is not allowed (https or wss only)`);
  let { authority } = o;
  const { tail } = o;
  if (authority.includes('@')) { out.push('userinfo (user@) is not allowed'); authority = authority.slice(authority.lastIndexOf('@') + 1); }
  let pth = '';
  if (tail) {
    if (/[?#]/.test(tail)) out.push('no query string or fragment allowed');
    pth = tail.startsWith('/') ? tail.split(/[?#]/)[0] : '';
  }
  if (authority === '') { out.push('empty host'); return out; }
  const ipv6 = authority.startsWith('[');
  let host = authority, port = null;
  if (!ipv6) {
    const pm = /^(.*?)(?::(.*))?$/.exec(authority);
    host = pm[1]; port = pm[2] ?? null;
  }
  if (port !== null) {
    if (!/^\d+$/.test(port)) out.push('invalid port');
    else if (Number(port) < 1 || Number(port) > 65535) out.push('port must be between 1 and 65535');
    else if (port === '443') out.push('default port 443 must be omitted');
  }
  if (ipv6 || isIp(host)) { out.push('IP addresses are not allowed'); return out; }
  const wild = host.startsWith('*.');
  const bare = wild ? host.slice(2) : host;
  if (isLocalhost(bare)) out.push('localhost is not allowed');
  if (SHOPIFY_DOMAINS.some((d) => hostIsOrUnder(bare, d))) out.push('Shopify domains are not allowed');
  if (bare.includes('*')) out.push('a wildcard is only allowed as a leading `*.`');
  else if (bare === '') out.push('empty host after the wildcard');
  else {
    const labels = bare.split('.');
    if (bare.endsWith('.')) out.push('no trailing dot');
    else if (labels.some((l) => l === '')) out.push('empty label (leading or doubled dot)');
    else if (labels.some((l) => !DNS_LABEL.test(l))) out.push('host labels may only use a-z, 0-9 and hyphens (no underscores or other characters, no leading/trailing hyphen)');
    if (labels.length < 2 && !isLocalhost(bare)) {
      out.push(wild ? 'a wildcard on a single label (such as https://*.com) would allow a whole top-level domain'
        : 'the host must be a fully qualified domain (at least two labels)');
    }
  }
  const s3 = /^s3(\.[a-z0-9-]+)?\.amazonaws\.com$/.test(bare);
  const shared = DOCUMENTED_SHARED(bare);
  if (pth) {
    const bucketForm = wild ? false : (s3 || host === 'storage.googleapis.com') ? /^\/[^/?#]+\/$/.test(pth)
      : host === 'firebasestorage.googleapis.com' ? /^\/v0\/b\/[^/?#]+\/$/.test(pth) : false;
    if (!bucketForm) out.push(pth === '/' ? 'no trailing slash allowed' : 'no path allowed (only the documented bucket-path form on shared storage hosts)');
  } else if (shared) {
    out.push('shared domain (many owners): use your own bucket host (https://my-bucket.s3.amazonaws.com) or the bucket-path form (https://s3.amazonaws.com/my-bucket/)');
  }
  return out;
}

// Entries that pass the grammar but look too broad (cannot be sure without the public suffix list): MEDIUM.
function sourceWarnings(v) {
  if (sourceProblems(v).length) return [];
  const o = parseOrigin(v);
  if (!o) return [];
  const hostOnly = o.authority.replace(/:\d+$/, '');
  const bareHost = hostOnly.startsWith('*.') ? hostOnly.slice(2) : hostOnly;
  // shared hosting suffix of this scanner's own list (not stated in the docs): too broad, not a documented violation
  if (SHARED_SUFFIXES.has(bareHost) && !DOCUMENTED_SHARED(bareHost)) {
    return [`\`${hostOnly}\` is a host shared by many owners (this scanner's own list, not a documented rule); list the host that belongs to you (for example https://my-app.${bareHost}) instead of every host under ${bareHost}`];
  }
  if (!hostOnly.startsWith('*.')) return [];
  const labels = hostOnly.slice(2).split('.');
  if (labels.length === 2 && labels[1].length === 2 && SLD_LABELS.has(labels[0])) {
    return [`\`*.${labels.join('.')}\` looks like a public suffix (every site under it would be allowed); list the hosts that belong to you`];
  }
  return [];
}

function hostProblems(v) {
  const out = [];
  if (/[A-Z]/.test(v)) out.push('not lowercase');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) out.push('no scheme');
  const rest = v.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  if (rest.includes('/')) out.push('no path');
  const host = rest.split('/')[0].toLowerCase();
  if (/:\d+$/.test(host) && !host.startsWith('[')) out.push('no port');
  if (host.includes('*')) out.push('no wildcard');
  const bare = host.replace(/:\d+$/, '');
  if (isIp(bare)) out.push('IP addresses are not allowed');
  if (isLocalhost(bare)) out.push('localhost is not allowed');
  if (SHOPIFY_DOMAINS.some((d) => hostIsOrUnder(bare, d))) out.push('Shopify domains are not allowed');
  if (!bare.includes('.') && !host.includes('*') && !isIp(bare) && !isLocalhost(bare) && bare) out.push('a public suffix on its own is not allowed');
  else if (bare === 'github.io' || DOCUMENTED_SHARED(bare)) out.push(`a public suffix on its own (${bare}) is not allowed`);
  return out;
}

// Minimum versions from the official changelogs (shopify-app-js, entry ecbcb1b): authenticate.webhook
// returned 500 for uninstalled shops with expiringOfflineAccessTokens on; these releases are the first with a fix for it
// (necessary, not proven sufficient for invalid_grant: 4.0.6 tolerates only 401 invalid_request).
// Third value: first version that has the flag at all.
const LIB_MINIMUMS = [
  ['@shopify/shopify-app-remix', '6.0.5', '4.1.0', ID.TOKEN_REMIX_LIB_OLD],
  ['@shopify/shopify-app-react-router', '4.0.3', '1.1.0', ID.TOKEN_REACT_ROUTER_LIB_OLD],
];

const cmpVer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };

// Upper bound of one npm comparator set (space-separated comparators): { v, inclusive } or null (unbounded).
// Returns undefined when something in the set is not understood (then the range is left unjudged).
function setUpper(set) {
  let upper = null;
  const tighten = (v, inclusive) => {
    if (!upper) { upper = { v, inclusive }; return; }
    const c = cmpVer(v, upper.v);
    if (c < 0 || (c === 0 && !inclusive)) upper = { v, inclusive };
  };
  const words = set.trim().split(/\s+/).filter(Boolean);
  const toks = [];
  for (let w = 0; w < words.length; w++) {
    if (words[w] === '-') toks.push('HYPHEN');
    else if (/^(?:[<>]=?|=|\^|~)$/.test(words[w]) && w + 1 < words.length) toks.push(words[w] + words[++w]);
    else toks.push(words[w]);
  }
  for (let i = 0; i < toks.length; i++) {
    let t = toks[i];
    if (t === 'HYPHEN') {
      const hi = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(toks[i + 1] || '');
      if (!hi) return undefined;
      i++;
      const [maj, min, pat] = [hi[1], hi[2], hi[3]].map((x) => (x === undefined || /[xX*]/.test(x) ? null : Number(x)));
      if (maj === null) continue;
      if (min === null) tighten([maj + 1, 0, 0], false);
      else if (pat === null) tighten([maj, min + 1, 0], false);
      else tighten([maj, min, pat], true);
      continue;
    }
    const m = /^([<>]=?|=|\^|~)?v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(t);
    if (!m) return undefined;
    const op = m[1] || '';
    const part = [m[2], m[3], m[4]].map((x) => (x === undefined || /[xX*]/.test(x) ? null : Number(x)));
    const [maj, min, pat] = part;
    if (op === '>' || op === '>=') continue; // lower bounds do not limit the maximum
    if (maj === null) continue; // * / x
    if (op === '^') {
      if (maj > 0 || min === null) tighten([maj + 1, 0, 0], false);
      else if (min > 0 || pat === null) tighten([0, min + 1, 0], false);
      else tighten([0, 0, pat + 1], false);
    } else if (op === '~' || op === '' || op === '=' || op === '<=') {
      const exactish = op === '' || op === '=' || op === '<=';
      if (min === null) tighten([maj + 1, 0, 0], false);
      else if (pat === null) tighten([maj, min + 1, 0], false);
      else if (op === '~') tighten([maj, min + 1, 0], false);
      else tighten([maj, min, pat], true);
      void exactish;
    } else if (op === '<') {
      tighten([maj, min ?? 0, pat ?? 0], false);
    }
  }
  return upper;
}

// True only when NO version >= fix can satisfy the declared range ("^4.1.0", ">=4.1.0 <6.0.5", "4.1.0 - 6.0.4",
// "6.0.4"). Ranges it does not understand (tags, workspace:, git urls...) are never judged.
function libBelowFix(range, fix) {
  const f = fix.split('.').map(Number);
  const r = String(range).trim();
  if (r.length > 200) return false; // not a real version range: leave it unjudged
  if (!r || /^(?:workspace|file|link|git|https?|npm|github):|\//i.test(r) || /[a-z]{2,}/i.test(r.replace(/\bx\b/gi, ''))) return false;
  for (const set of r.split('||')) {
    const up = setUpper(set.trim());
    if (up === undefined) return false;
    if (up === null) return false;
    const c = cmpVer(up.v, f);
    if (c > 0 || (c === 0 && up.inclusive)) return false;
  }
  return true;
}

// Up to maxLines lines of text starting at pos, each cut to 300 characters (lets callers walk a file line by line).
function* linesFrom(text, pos, maxLines = 8) {
  for (let n = 0; n < maxLines && pos <= text.length; n++) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    yield text.slice(pos, Math.min(nl, pos + 300));
    pos = nl + 1;
  }
}

// bun.lock is JSONC text (comments and trailing commas). Strip both, outside strings, then JSON.parse.
function parseJsonc(text) {
  let out = '', i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let k = i + 1;
      while (k < text.length && text[k] !== '"') k += text[k] === '\\' ? 2 : 1;
      out += text.slice(i, k + 1); i = k + 1; continue;
    }
    if (c === '/' && text[i + 1] === '/') { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    out += c; i++;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

// Does a concrete version satisfy an npm range? true / false, or null when the range is not understood
// (tags, workspace:, git urls...: then nothing is judged against it).
function satisfiesRange(version, range) {
  const v = String(version).split('.').map(Number);
  const r = String(range).trim();
  if (!r || r.length > 200 || /^(?:workspace|file|link|git|https?|npm|github):|\//i.test(r) || /[a-z]{2,}/i.test(r.replace(/\bx\b/gi, ''))) return null;
  let understood = true;
  const partOf = (x) => (x === undefined || /[xX*]/.test(x) ? null : Number(x));
  const cmp = (a, b) => cmpVer(a, b);
  const setOk = (set) => {
    const words = set.trim().split(/\s+/).filter(Boolean);
    const toks = [];
    for (let w = 0; w < words.length; w++) {
      if (words[w] === '-') toks.push('HYPHEN');
      else if (/^(?:[<>]=?|=|\^|~)$/.test(words[w]) && w + 1 < words.length) toks.push(words[w] + words[++w]);
      else toks.push(words[w]);
    }
    const rules = []; // [op, [a,b,c]]
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === 'HYPHEN') {
        const lo = rules.pop();
        const hi = /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(toks[++i] || '');
        if (!lo || !hi || lo[0] !== '>=') { understood = false; return false; }
        const [a, b, c] = [hi[1], hi[2], hi[3]].map(partOf);
        if (a === null) continue;
        if (b === null) rules.push(['<', [a + 1, 0, 0]]);
        else if (c === null) rules.push(['<', [a, b + 1, 0]]);
        else rules.push(['<=', [a, b, c]]);
        continue;
      }
      const m = /^([<>]=?|=|\^|~)?v?(\d+|[xX*])?(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(t);
      if (!m) { understood = false; return false; }
      const op = m[1] || '';
      const [a, b, c] = [m[2], m[3], m[4]].map(partOf);
      if (a === null) continue; // * / x
      if (op === '>=') rules.push(['>=', [a, b ?? 0, c ?? 0]]);
      else if (op === '>') {
        if (b === null) rules.push(['>=', [a + 1, 0, 0]]); else if (c === null) rules.push(['>=', [a, b + 1, 0]]); else rules.push(['>', [a, b, c]]);
      } else if (op === '<') rules.push(['<', [a, b ?? 0, c ?? 0]]);
      else if (op === '<=') {
        if (b === null) rules.push(['<', [a + 1, 0, 0]]); else if (c === null) rules.push(['<', [a, b + 1, 0]]); else rules.push(['<=', [a, b, c]]);
      } else if (op === '^') {
        rules.push(['>=', [a, b ?? 0, c ?? 0]]);
        if (a > 0 || b === null) rules.push(['<', [a + 1, 0, 0]]);
        else if (b > 0 || c === null) rules.push(['<', [0, b + 1, 0]]);
        else rules.push(['<', [0, 0, c + 1]]);
      } else if (op === '~') {
        rules.push(['>=', [a, b ?? 0, c ?? 0]]);
        rules.push(['<', b === null ? [a + 1, 0, 0] : [a, b + 1, 0]]);
      } else { // exact / x-range
        rules.push(['>=', [a, b ?? 0, c ?? 0]]);
        rules.push(['<', b === null ? [a + 1, 0, 0] : c === null ? [a, b + 1, 0] : [a, b, c + 1]]);
      }
    }
    return rules.every(([op, x]) => {
      const c = cmp(v, x);
      return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : c <= 0;
    });
  };
  let any = false;
  for (const set of r.split('||')) { if (setOk(set)) any = true; if (!understood) return null; }
  return any;
}

// Reads lockfiles at most once per scan (parsed forms are cached too) and counts their bytes against the scan's
// byte budget; lookups are capped, so many apps sharing one big workspace lockfile cost one read and one parse.
export const MAX_LOCK_LOOKUPS = 2000;
function newLockCtx(budgetBytes) {
  return { files: new Map(), parsed: new Map(), memo: new Map(), bytes: 0, budgetBytes, lookups: 0, skipped: 0 };
}

// Resolved version of one package from an npm / pnpm / yarn / bun lockfile, if there is one. Looks in the
// package's own folder and in every folder above it up to the scan root (workspace root lockfiles). The pnpm
// importer is matched by the package's path relative to the lockfile folder. Only the one package is looked up.
// A locked version that does not satisfy the declared range is ignored (a hoisted copy for another workspace).
function lockedVersion(absDir, realRoot, pkgName, absRoot = absDir, range = null, ctx = newLockCtx(Infinity)) {
  const key = `${absDir}\n${pkgName}\n${range}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key);
  if (ctx.lookups++ >= MAX_LOCK_LOOKUPS) return null;
  const res = lockedVersionUncached(absDir, realRoot, pkgName, absRoot, range, ctx);
  ctx.memo.set(key, res);
  return res;
}
function lockedVersionUncached(absDir, realRoot, pkgName, absRoot, range, ctx) {
  const esc = pkgName.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const ver = '(\\d+\\.\\d+\\.\\d+)';
  const lineVersion = (line) => new RegExp('^\\s*version:?\\s*[\'"]?' + ver).exec(line);
  const accept = (version, file) => (range && satisfiesRange(version, range) === false ? null : { version, file });
  const dirs = [];
  for (let d = absDir; ; d = path.dirname(d)) {
    const r = path.relative(absRoot, d);
    if (r.startsWith('..') || path.isAbsolute(r)) break;
    dirs.push(d);
    if (d === absRoot || path.dirname(d) === d) break;
  }
  for (const dir of dirs) {
    const importer = (path.relative(dir, absDir).split(path.sep).join('/')) || '.';
    const readLock = (name) => {
      const f = path.join(dir, name);
      if (ctx.files.has(f)) return ctx.files.get(f);
      // Regular files only (lstat: a symlinked lockfile, FIFO or device is never opened), inside the scanned root, size-capped.
      let text = null;
      try {
        const st = fs.lstatSync(f);
        if (st.isFile() && st.size <= MAX_LOCK_BYTES) {
          const real = fs.realpathSync(f);
          const relToRoot = path.relative(realRoot, real);
          if (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot)) {
            if (ctx.bytes + st.size > ctx.budgetBytes) ctx.skipped++;
            else { text = fs.readFileSync(f, 'utf8'); ctx.bytes += st.size; }
          }
        }
      } catch { text = null; }
      ctx.files.set(f, text);
      return text;
    };
    const parsedOnce = (name, text, fn) => {
      const k = path.join(dir, name);
      if (!ctx.parsed.has(k)) { let v = null; try { v = fn(text); } catch { v = null; } ctx.parsed.set(k, v); }
      return ctx.parsed.get(k);
    };
    const npm = readLock('package-lock.json');
    if (npm) {
      const j = parsedOnce('package-lock.json', npm, JSON.parse);
      if (j) {
        const keys = importer === '.' ? [`node_modules/${pkgName}`] : [`${importer}/node_modules/${pkgName}`, `node_modules/${pkgName}`];
        for (const k of keys) { const v = j.packages?.[k]?.version; if (typeof v === 'string') { const a = accept(v, 'package-lock.json'); if (a) return a; } }
        const v1 = j.dependencies?.[pkgName]?.version;
        if (typeof v1 === 'string') { const a = accept(v1, 'package-lock.json'); if (a) return a; }
      }
    }
    const pnpm = readLock('pnpm-lock.yaml');
    if (pnpm) {
      // Parsed once per lockfile: the lines and an importer -> [start, end) map (not re-walked for every app).
      const pl = parsedOnce('pnpm-lock.yaml', pnpm, (t) => {
        const lines = t.split(/\r?\n/);
        const imp = lines.findIndex((l) => /^importers:\s*$/.test(l));
        const ranges = new Map();
        if (imp >= 0) {
          // importers: "  <path>:" at indent 2, its dependencies deeper
          let cur = null;
          for (let i = imp + 1; i <= lines.length; i++) {
            const l = i < lines.length ? lines[i] : '';
            const top = i >= lines.length || /^\S/.test(l);
            const k = top ? null : /^ {2}(['"]?)([^\s'"].*?)\1:\s*$/.exec(l);
            if (top || k) {
              if (cur) { cur.end = i; if (!ranges.has(cur.name)) ranges.set(cur.name, [cur.start, cur.end]); cur = null; }
              if (top) break;
              cur = { name: k[2], start: i };
            }
          }
        }
        return { lines, imp, ranges };
      });
      const lines = pl ? pl.lines : [], imp = pl ? pl.imp : -1;
      if (imp >= 0) {
        const range = pl.ranges.get(importer);
        const start = range ? range[0] : -1, end = range ? range[1] : lines.length;
        if (start >= 0) {
          const keyRe = new RegExp('^\\s+[\'"]?' + esc + '[\'"]?:\\s*$');
          for (let i = start + 1; i < end; i++) {
            if (!keyRe.test(lines[i])) continue;
            for (let j = i + 1; j < Math.min(end, i + 8); j++) {
              const v = lineVersion(lines[j]);
              if (v) { const a = accept(v[1], 'pnpm-lock.yaml'); if (a) return a; break; }
              if (!/^\s*(?:specifier:|$)/.test(lines[j])) break;
            }
            break;
          }
        }
      } else {
        // pnpm lockfile without an importers section (older formats): one project per lockfile
        const key = new RegExp('^[ \\t]*[\'"]?' + esc + '[\'"]?:[ \\t\\r]*$', 'm').exec(pnpm);
        if (key) {
          for (const line of linesFrom(pnpm, key.index + key[0].length + 1)) {
            const v = lineVersion(line);
            if (v) { const a = accept(v[1], 'pnpm-lock.yaml'); if (a) return a; break; }
            if (!/^\s*(?:specifier:|$)/.test(line)) break;
          }
        }
        const m = new RegExp(esc + '@' + ver).exec(pnpm);
        if (m) { const a = accept(m[1], 'pnpm-lock.yaml'); if (a) return a; }
      }
    }
    const yarn = readLock('yarn.lock');
    if (yarn) {
      const keyRe = new RegExp('^"?' + esc + '@[^\\n]*:[ \\t\\r]*$', 'gm');
      let key, n = 0, first = null;
      while ((key = keyRe.exec(yarn)) && n++ < 50) {
        let found = null;
        for (const line of linesFrom(yarn, key.index + key[0].length + 1)) {
          const v = lineVersion(line);
          if (v) { found = v[1]; break; }
          if (!/^\s*$/.test(line)) break;
        }
        if (!found || !accept(found, 'yarn.lock')) continue;
        // prefer the entry whose key lists the declared range
        if (range && key[0].includes(`${pkgName}@${range}`) || range && key[0].includes(`${pkgName}@npm:${range}`)) return { version: found, file: 'yarn.lock' };
        if (!first) first = found;
      }
      if (first) return { version: first, file: 'yarn.lock' };
    }
    const bun = readLock('bun.lock');
    if (bun) {
      const j = parsedOnce('bun.lock', bun, parseJsonc);
      if (j) {
        for (const k of importer === '.' ? [pkgName] : [`${importer}/${pkgName}`, pkgName]) {
          const entry = j.packages?.[k];
          const id = Array.isArray(entry) ? entry[0] : null;
          const m = typeof id === 'string' ? new RegExp('^' + esc + '@' + ver).exec(id) : null;
          if (m) { const a = accept(m[1], 'bun.lock'); if (a) return a; }
        }
      }
    }
  }
  return null;
}

// Locked version of a Composer package from the composer.lock in the project folder (regular file inside the scanned
// root, size-capped, counted against the byte budget, parsed once). null when there is no usable lock or no such package.
function composerLockedVersion(absDir, realRoot, pkgName, ctx) {
  const f = path.join(absDir, 'composer.lock');
  if (!ctx.files.has(f)) {
    let text = null;
    try {
      const st = fs.lstatSync(f);
      if (st.isFile() && st.size <= MAX_LOCK_BYTES) {
        const rel = path.relative(realRoot, fs.realpathSync(f));
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          if (ctx.bytes + st.size > ctx.budgetBytes) ctx.skipped++;
          else { text = fs.readFileSync(f, 'utf8'); ctx.bytes += st.size; }
        }
      }
    } catch { text = null; }
    ctx.files.set(f, text);
  }
  const text = ctx.files.get(f);
  if (!text) return null;
  if (!ctx.parsed.has(f)) { let j = null; try { j = JSON.parse(text); } catch { j = null; } ctx.parsed.set(f, j); }
  const j = ctx.parsed.get(f);
  for (const list of [j?.packages, j?.['packages-dev']]) {
    if (!Array.isArray(list)) continue;
    const p = list.find((x) => x && x.name === pkgName);
    if (p && typeof p.version === 'string') return p.version;
  }
  return null;
}

// Body of `create_table "shops"` in db/schema.rb, found by walking lines (linear; no lazy multi-line regex).
function shopsTable(text) {
  const head = /create_table\s+"shops"[^\n]*\n/.exec(text);
  if (!head) return null;
  const start = head.index + head[0].length;
  let pos = start;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    if (/^\s*end\b/.test(text.slice(pos, Math.min(nl, pos + 200)))) return { index: head.index, body: text.slice(start, pos) };
    if (nl >= text.length) break;
    pos = nl + 1;
  }
  return null;
}

// A value quoted from a scanned file inside a finding: truncated. (Control characters are escaped when printing.)
function snip(v, max = 80) {
  const t = String(v);
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// Limits. Anything skipped because of them is listed in the output; nothing is dropped silently.
const MAX_FILES = 20_000;
const MAX_TOTAL_BYTES = 250_000_000;
const MAX_SKIP_COUNT = 200_000; // stop even counting skipped files after this many
const MAX_LOCK_BYTES = 20_000_000;
const MAX_LISTED = 1000;
const MAX_ENTRY_FINDINGS = 20;
const RAW_CODE_FILE = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|vue|svelte|rb|py|php|go|java|kt|cs|rs|ex|exs)$/;
const SELF_NAME = 'kinetiq-cutover-scan.mjs';
const SELF_HEADER = '// kinetiq-cutover-scan';
const CONFIG_FILE = /(^|\/)(package\.json|Gemfile\.lock|schema\.rb)$|\.prisma$/;

const globalOf = (re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
const REST_REGEXES = [globalOf(RE.restScriptTagPath), globalOf(RE.restScriptTagClass)];
const SCOPE_GLOBAL = globalOf(RE.scope);

// Is a ScriptTag REST usage a write? Structural, not a word search:
//  - class style: ScriptTag.create / .save / .new, ScriptTag::create, new ScriptTag(...), ScriptTag(...) on this usage;
//  - path style (script_tags.json, path: 'script_tags'): the call whose arguments contain the path must be a write call:
//    a post/put/patch callee, a method value ('POST', method: 'post'), a body: key or a script_tag payload key.
// Words like "post-cleanup" in a log line, a body: key of some other call, or db.auditLog.create( do not count.
const WRITE_RECEIVER = /ScriptTag(?:\.|::)(?:create|save|new|update)\b|\bnew\s+[\w.\\]*ScriptTag\s*\(|\bScriptTag\s*\(/i;
const WRITE_METHOD_KEY = /\bmethod\s*:\s*['"`](?:post|put|patch)['"`]/i;
const WRITE_METHOD_VALUE = /['"`](?:POST|PUT|PATCH)['"`]/;
const WRITE_CALLEE = /(?:\.|->|::)(?:post|put|patch)\s*$/i;
const WRITE_PAYLOAD = /\bbody\s*:|['"]?script_tag['"]?\s*(?:=>|:)/;

// Innermost bracket pair around idx (bracket matching, bounded to a few KB): the call (callee text and argument
// text) or, with '{', the object literal.
function enclosingCall(text, idx, openCh = '(', closeCh = ')') {
  let depth = 0, open = -1;
  for (let i = idx - 1; i >= Math.max(0, idx - 2000); i--) {
    const c = text[i];
    if (c === closeCh) depth++;
    else if (c === openCh) { if (depth === 0) { open = i; break; } depth--; }
  }
  if (open < 0) return null;
  let close = Math.min(text.length, idx + 3000);
  depth = 1;
  for (let j = idx; j < close; j++) {
    const c = text[j];
    if (c === openCh) depth++;
    else if (c === closeCh) { depth--; if (depth === 0) { close = j; break; } }
  }
  return { open, callee: text.slice(Math.max(0, open - 60), open), args: text.slice(open + 1, close) };
}
const callWrites = (call) => WRITE_METHOD_KEY.test(call.args) || WRITE_METHOD_VALUE.test(call.args)
  || WRITE_CALLEE.test(call.callee) || WRITE_PAYLOAD.test(call.args);

function usageIsWrite(text, idx, match) {
  // a match that starts at the call's own "(" (a path string as first argument) belongs to that call
  if (match.startsWith('(')) { idx++; match = match.slice(1); }
  if (WRITE_RECEIVER.test(text.slice(Math.max(0, idx - 40), idx + match.length + 30))) return true;
  const call = enclosingCall(text, idx);
  if (call) return callWrites(call);
  // Not inside a call: "const url = '.../script_tags.json'" (judge the calls that use the variable later) or a
  // request object ({ path: 'script_tags', method: 'post' }).
  if (/^path\b/.test(match)) {
    const obj = enclosingCall(text, idx, '{', '}');
    if (obj && WRITE_METHOD_KEY.test(obj.args)) return true;
  }
  const before = text.slice(Math.max(0, idx - 200), idx);
  const assigned = /([A-Za-z_$][\w$]*)\s*=\s*[`'"]?[^`'"\n=]*$/.exec(before);
  if (assigned) {
    const use = new RegExp('\\b' + assigned[1].replace(/\$/g, '\\$') + '\\b', 'g');
    const after = text.slice(idx + match.length, idx + match.length + 1500);
    let m, n = 0;
    while ((m = use.exec(after)) && n++ < 10) {
      const c = enclosingCall(text, idx + match.length + m.index);
      if (c && callWrites(c)) return true;
    }
  }
  return false;
}

// Is a class-style ScriptTag usage (`ScriptTag.create`) prose rather than code: inside a string literal that has whitespace
// before the usage (an error message, a prompt, a markdown array element), or on a line of a multi-line string that reads as
// two plain words before it ("Flag any ScriptTag.save() call")? The string state is tracked from the start of the line
// (escapes and the other quote kinds inside a string are skipped), bounded to 6000 characters.
function classUsageIsProse(text, idx) {
  const ls = lineStartNear(text, idx, 6000);
  let quote = null, qStart = -1;
  for (let i = ls; i < idx; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') { quote = c; qStart = i; }
  }
  if (quote) {
    const seg = text.slice(qStart + 1, idx).replace(/\$\{[^}]*\}|#\{[^}]*\}/g, '');
    return /\s|\\[nrt]/.test(seg);
  }
  const pre = text.slice(Math.max(ls, idx - 200), idx).replace(/[ \t]+$/, '');
  const w = /(?:^|[^\w$.])([A-Za-z]{2,})[ \t]+([A-Za-z]{2,})$/.exec(pre);
  return !!w && !CODE_WORDS.has(w[1]) && !CODE_WORDS.has(w[2]);
}

// ScriptTag REST usages in a file (capped), each judged as write or read by its own surroundings, in file order.
function scriptTagRestUsages(text) {
  const out = [];
  for (const re of REST_REGEXES) {
    re.lastIndex = 0;
    let m, n = 0;
    while ((m = re.exec(text)) && n < 500) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (RE.scope.test(m[0])) continue;
      if (re === REST_REGEXES[0] && !m[0].startsWith('(') && endpointIsProse(text, m.index)) continue; // a path named in a log / error message
      if (re === REST_REGEXES[1] && classUsageIsProse(text, m.index)) continue; // `ScriptTag.create` in an error message / prompt / markdown string
      out.push({ index: m.index, match: m[0], writes: usageIsWrite(text, m.index, m[0]) });
      n++;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

// First script-tag scope mention that is really a scope declaration (config file, or a scopes key just above),
// not prose such as an error message naming the scope.
function scriptTagScope(text, rel) {
  const configFile = /\.(toml|env|json|ya?ml)$/i.test(rel) || path.posix.basename(rel).startsWith('.env');
  SCOPE_GLOBAL.lastIndex = 0;
  let m, n = 0;
  while ((m = SCOPE_GLOBAL.exec(text)) && n++ < 500) {
    if (m[0].length === 0) { SCOPE_GLOBAL.lastIndex++; continue; }
    const ctx = text.slice(Math.max(0, m.index - 300), m.index + m[0].length);
    if (configFile || /=/.test(m[0]) || RE.scopeContext.test(ctx)) return { index: m.index, match: m[0] };
  }
  return null;
}

// ---------------------------------------------------------------- token request helpers

// Flag matches (expiringOfflineAccessTokens / expiring_offline_access_tokens) in a file. With futureOnly, only
// matches inside an object that belongs to a `future` key / variable count (a feature table or a docs object
// that merely uses the same word is ignored).
const FUTURE_OBJECT_BEFORE = /\bfuture\w*\s*(?::\s*[\w.<>]+\s*)?[:=]\s*(?:\w+\s*\()?\s*$/i;
function allFlags(text, re, futureOnly) {
  const g = globalOf(re);
  const out = [];
  let m, n = 0;
  while ((m = g.exec(text)) && n++ < 200) {
    if (futureOnly) {
      const obj = enclosingCall(text, m.index, '{', '}');
      if (!obj || !FUTURE_OBJECT_BEFORE.test(obj.callee)) continue;
    }
    out.push({ index: m.index, value: m[1] });
  }
  return out;
}
const flagRank = (v) => (v === 'false' ? 2 : v === 'true' ? 0 : 1);
// "Any non-true wins": false beats an unknown expression beats true.
function pickFlag(matches) {
  let best = null;
  for (const x of matches) if (!best || flagRank(x.value) > flagRank(best.value)) best = x;
  return best;
}
function mergeFlag(map, root, flag) {
  const prev = map.get(root);
  if (!prev || flagRank(flag.value) > flagRank(prev.value)) map.set(root, flag);
}

// A request call is "inline" when its own arguments hold the request body keys.
const REQUEST_ARGS = /\b(?:grant_type|client_secret|subject_token|expiring|refresh_token)\b|['"]?\bcode['"]?\s*(?:=>|:)/;

// Token request sites in a file: /admin/oauth/access_token matches, plus the RFC 8693 token-exchange URN when
// the file is Shopify-related (endpoint or Shopify token types present: Okta & co. use the same URN).
// Each site gets the text region that belongs to it, so one request's `expiring` never covers another request.

// Is an endpoint match prose (an error message, docstring, heredoc line, markdown in a string) rather than a request
// target? A request target is a URL/path string: from the opening quote to the endpoint there is no whitespace
// (interpolations such as ${shop} / #{shop} / {shop} are ignored). Without a quote on the line, the match must follow
// an operator (`=`, `(`, `,`, `:`, `+`) to count.
function endpointIsProse(text, idx) {
  const ls = lineStartNear(text, idx, 300);
  const pre = text.slice(Math.max(ls, idx - 300), idx);
  let q = -1;
  for (let i = pre.length - 1; i >= 0; i--) { const c = pre[i]; if (c === '"' || c === "'" || c === '`') { q = i; break; } }
  if (q < 0) {
    const t = pre.replace(/[ \t]+$/, '');
    return t !== '' && !/[=(:,+\[{]$/.test(t);
  }
  const seg = pre.slice(q + 1).replace(/\$\{[^}]*\}|#\{[^}]*\}|\{[^{}]*\}/g, '');
  if (/\s/.test(seg)) return true;
  // a quote that follows two plain words ("Exchange the code at `/admin/...`") is inline markup in prose, not the start of a string
  const w = /(?:^|[^\w$.])([A-Za-z]{2,})[ \t]+([A-Za-z]{2,})$/.exec(pre.slice(0, q).replace(/[ \t]+$/, ''));
  return !!w && !CODE_WORDS.has(w[1]) && !CODE_WORDS.has(w[2]);
}
const CODE_WORDS = new Set(['return', 'await', 'yield', 'puts', 'print', 'echo', 'raise', 'throw', 'new', 'else', 'then', 'do', 'and', 'or', 'not',
  'in', 'of', 'case', 'when', 'unless', 'if', 'elsif', 'async', 'static', 'const', 'let', 'var', 'final', 'define', 'def', 'end', 'to', 'self']);

// ---- endpoint constants (`const TOKEN_PATH = '/admin/oauth/access_token'`) and operands (`url.includes(TOKEN_PATH)`)
// A call whose callee tests / compares / transforms its argument does not send a request to it.
const OPERAND_CALLEE = /(?:^|[^\w$])(?:includes|startsWith|endsWith|indexOf|lastIndexOf|match|matchAll|test|search|replace|replaceAll|split|has|contains|Contains|HasPrefix|HasSuffix|startswith|endswith|find|include\?|start_with\?|end_with\?|match\?|str_contains|str_starts_with|str_ends_with|strpos|stripos|preg_match|preg_replace|strstr|equals|equalsIgnoreCase|redact|mask|scrub|sanitize|sanitise)\s*$/;
const LOG_CALLEE = /(?:^|[^\w$])(?:console\.\w+|log\w*\.\w+|logger\.\w+|print\w*|puts|echo|warn|debug\w*|trace\w*)\s*$|outputDebug|logDebug|\.(?:debug|info|warn|error|trace|log)\s*$/i;
const COMPARE_BEFORE = /(?:[!=]==?|=~|\bcase|\bwhen)[ \t]*['"`]?[^\s'"`]*$/;
function isOperandUse(text, idx, len) {
  const call = enclosingCall(text, idx);
  if (call && OPERAND_CALLEE.test(call.callee)) return true;
  if (COMPARE_BEFORE.test(text.slice(Math.max(0, idx - 40), idx))) return true;
  return /^['"`]?[ \t]+in[ \t]/.test(text.slice(idx + len, idx + len + 12));
}
// `const NAME = '/admin/oauth/access_token'` (the value is only the path or a plain URL): { name, declIdx } or null.
function constDeclFor(text, idx, len) {
  const ls = lineStartNear(text, idx, 200);
  const pre = text.slice(ls, idx);
  const eq = pre.lastIndexOf('=');
  if (eq < 0 || /[=!<>]$/.test(pre.slice(0, eq)) || pre[eq + 1] === '=' || pre[eq + 1] === '>') return null;
  if (!/^\s*['"`]?(?:https?:\/\/[^\s'"`${}]*)?\/?$/.test(pre.slice(eq + 1))) return null;
  if (!/^['"`]?(?:\.freeze)?[ \t]*[;,]?[ \t]*(?:\r?\n|$)/.test(text.slice(idx + len, idx + len + 24))) return null;
  const head = pre.slice(0, eq);
  if (!/^\s*(?:[\w$@.:<>\[\]]+\s+){0,5}\$?[A-Za-z_][\w$]*\s*(?::[^=\n]*)?$/.test(head)) return null;
  const nm = /\$?([A-Za-z_][\w$]*)\s*(?::[^=\n]*)?$/.exec(head);
  return nm ? { name: nm[1], declIdx: idx } : null;
}
// Uses of an identifier that send a request: inside a call that is not a test / comparison / log call, or (one or two
// levels) assigned to another variable that is. The declaration line itself is skipped.
function constRequestUses(text, name, declIdx, depth = 0) {
  const out = [];
  const declLine = lineStartNear(text, declIdx, 200);
  let from = 0, n = 0;
  while (n < 40) {
    const i = text.indexOf(name, from);
    if (i < 0) break;
    from = i + name.length;
    if (/[\w$]/.test(text[i - 1] ?? '') || /[\w$]/.test(text[i + name.length] ?? '')) continue;
    if (lineStartNear(text, i, 200) === declLine && Math.abs(i - declIdx) < 200) continue;
    n++;
    if (isOperandUse(text, i, name.length) || /^\.\w/.test(text.slice(i + name.length, i + name.length + 2))) continue;
    const call = enclosingCall(text, i);
    if (call) { if (!LOG_CALLEE.test(call.callee)) out.push(i); continue; }
    if (depth < 2) {
      const as = /([A-Za-z_$][\w$]*)\s*=\s*[^=\n;]*$/.exec(text.slice(Math.max(0, i - 200), i));
      if (as && as[1] !== name) out.push(...constRequestUses(text, as[1], i, depth + 1));
    }
  }
  return out;
}

// Is idx a direct argument of the call (no bracket opened between the call's "(" and idx)? A route handler or callback that
// merely contains the endpoint is not the request.
function directArg(text, call, idx) {
  let depth = 0;
  for (let i = call.open + 1; i < idx; i++) {
    const c = text[i];
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
  }
  return depth <= 0;
}

// ---- merged request bodies (`{**X, ...}`, `{...X}`, Object.assign({}, X, ...), X.merge(...), array_merge(X, ...))
const BODY_KEYS = /\b(?:code|client_secret|client_id|grant_type|subject_token)\b/;
const lastIdent = (raw) => { const m = /([A-Za-z_$][\w$]*)\s*$/.exec(raw.trim()); return m ? m[1] : null; };
function mergedNames(args) {
  const names = new Set();
  const add = (raw) => { const n = lastIdent(raw); if (n && n !== 'self' && n !== 'this') names.add(n); };
  const spread = /(?:\.\.\.|\*\*)[ \t]*\$?([\w$.:>-]{1,80})/g;
  let m, n = 0;
  while ((m = spread.exec(args)) && n++ < 20) {
    const lit = enclosingCall(args, m.index, '{', '}') || enclosingCall(args, m.index, '(', ')');
    if (lit && BODY_KEYS.test(lit.args)) add(m[1]);
  }
  for (const re of [/\bObject\.assign\s*\(([^)]{0,300})\)/g, /\barray_merge\s*\(([^)]{0,300})\)/g]) {
    n = 0;
    while ((m = re.exec(args)) && n++ < 5) for (const part of m[1].split(',')) if (/^\s*\$?[\w$.:>-]{1,80}\s*$/.test(part)) add(part);
  }
  const mg = /([\w$.:>]{1,80})\.merge!?\s*\(/g;
  n = 0;
  while ((m = mg.exec(args)) && n++ < 5) add(m[1]);
  return [...names];
}
// The `expiring` in the literal assigned to NAME in this file: { kind: ok | zero | dynamic, index } or null.
function resolveExpiring(text, name) {
  const re = new RegExp('(?:^|[^\\w$.])\\$?' + name.replace(/\$/g, '\\$') + '[ \\t]*(?::[^=\\n]{0,40})?=(?![=>])[ \\t]*', 'gm');
  let m, n = 0;
  while ((m = re.exec(text)) && n++ < 5) {
    const at = m.index + m[0].length;
    const open = /^[^{\[(]{0,30}([{\[(])/.exec(text.slice(at, at + 40));
    if (!open) continue;
    const o = at + open[0].length - 1;
    const lit = enclosingCall(text, o + 1, open[1], open[1] === '{' ? '}' : open[1] === '[' ? ']' : ')');
    if (!lit) continue;
    const hits = allExpiring(lit.args);
    const pick = hits.find((h) => h.kind === 'zero') || hits.find((h) => h.kind === 'ok') || hits[0];
    if (pick) return { kind: pick.kind === 'bool' ? 'dynamic' : pick.kind, index: o + 1 + pick.index };
  }
  return null;
}
// Parameter names of the function around a request (null when unknown).
function fnParams(fb, text, rel) {
  let sig;
  if (/\.(?:rb|py|ex|exs)$/.test(rel)) {
    const s = text.slice(fb.lo, fb.lo + 400);
    const open = s.indexOf('(');
    const end = s.search(/\)\s*(?:->[^:\n]*)?:|\)\s*\n/);
    sig = open >= 0 && end > open ? s.slice(open + 1, end) : '';
  } else {
    const head = text.slice(Math.max(0, fb.lo - 300), fb.lo);
    const m = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)[^()]*$/.exec(head);
    sig = m ? m[1] : '';
  }
  return sig ? new Set([...sig.matchAll(/\$?([A-Za-z_]\w*)/g)].map((x) => x[1])) : null;
}

// A request whose body is a parameter of the enclosing function (`'json' => $json`, `json=payload`, `body: data`) is a
// generic poster: its body keys live in the callers, so it is judged like a spread / params body.
const BODY_KEY = /\b(?:json|body|data|form|form_params|params|payload|fields|options)['"]?\s*(?:=>|[:=])\s*\$?([A-Za-z_]\w*)\s*(?=[,)\]}\s]|$)/g;
function bodyIsParam(call, fb, text, rel) {
  const params = fnParams(fb, text, rel);
  if (!params) return false;
  BODY_KEY.lastIndex = 0;
  let m;
  while ((m = BODY_KEY.exec(call.args))) if (params.has(m[1])) return true;
  return false;
}

const MAX_GENERIC_SITES = 5;
const MAX_CONST_RESOLVE = 20; // endpoint constants resolved to their uses per file (bounded work)
function tokenRequestSites(text, rel = '') {
  const cands = [];
  // A URN inside a constant declaration (const X = '...', X = '...') is a name for the value, not a request.
  // Only the last ~200 characters before the match are looked at (a minified one-line file must stay linear).
  const isConstDecl = (idx) => {
    const ls = lineStartNear(text, idx, 200);
    const from = ls;
    const pre = text.slice(from, idx);
    const eq = pre.lastIndexOf('=');
    if (eq < 0 || !/^\s*['"`]?$/.test(pre.slice(eq + 1))) return false;
    const head = pre.slice(0, eq);
    return /\b(?:const|let|var|final|static|define)\b[^=\n]*$/.test(head) || ((ls === 0 || text[ls - 1] === '\n') && /^\s*[A-Z][A-Z0-9_]*\s*[:]?$/.test(head));
  };
  // The endpoint as a JWT `aud` / *_AUDIENCE value is a name for the URL, not a request to it.
  const isAudience = (idx) => {
    const ls = lineStartNear(text, idx, 300);
    return endsWithAudience(text.slice(Math.max(ls, idx - 300), idx));
  };
  let resolved = 0;
  const collectEndpoint = (re) => {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(text)) && n++ < 200) {
      const i = m.index;
      if (isAudience(i) || endpointIsProse(text, i)) continue;
      // `url.includes(TOKEN_PATH)`, `path === '/admin/oauth/access_token'`: the endpoint is tested, not requested
      if (isOperandUse(text, i, m[0].length)) continue;
      // `const TOKEN_PATH = '/admin/oauth/access_token'`: judged by the requests that use the constant (none: not a request)
      const decl = resolved < MAX_CONST_RESOLVE ? constDeclFor(text, i, m[0].length) : null;
      if (decl) {
        resolved++;
        for (const u of constRequestUses(text, decl.name, decl.declIdx)) cands.push({ index: u, len: decl.name.length });
        continue;
      }
      cands.push({ index: i, len: m[0].length });
    }
  };
  for (const re of endpointRegexes(text)) collectEndpoint(re);
  const collectUrn = (re, skip) => {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(text)) && n++ < 200) if (!skip(m.index)) cands.push({ index: m.index, len: m[0].length });
  };
  if (cands.length || RE.shopifyTokenType.test(text)) collectUrn(RE.tokenExchangeGrant, isConstDecl);
  cands.sort((a, b) => a.index - b.index);
  const kept = [];
  let generics = 0;
  for (const c of cands) {
    const call = enclosingCall(text, c.index);
    // a request whose body is a params variable is a generic poster: its body keys live in the callers
    c.generic = !!call && /(?<![:\w.])params(?![\w:])/.test(call.args);
    c.merged = [];
    // only a call that the endpoint is a direct argument of is "the request" (not a route handler that merely contains it)
    if (call && !c.generic && directArg(text, call, c.index)) {
      const names = mergedNames(call.args);
      if (names.length) {
        // a spread / merge of a parameter of this function is a generic poster; of anything else, a body merged from another
        // object in this file, which is resolved to its `expiring` in the request judgement
        c.fb = functionBlock(text, c.index, rel);
        const ps = c.fb.lo === 0 && c.fb.hi === text.length ? null : fnParams(c.fb, text, rel);
        if (ps && names.some((x) => ps.has(x))) c.generic = true; else c.merged = names;
      }
    }
    c.call = call && REQUEST_ARGS.test(call.args) && !c.generic ? call : null;
    c.anyCall = call;
    if (call && !c.call && !c.generic) {
      c.fb = c.fb || functionBlock(text, c.index, rel);
      if (!(c.fb.lo === 0 && c.fb.hi === text.length) && bodyIsParam(call, c.fb, text, rel)) c.generic = true;
    }
    const prev = kept[kept.length - 1];
    if (prev) {
      if (c.call && prev.call && c.call.open === prev.call.open) continue; // same request call
      // same request built over a few lines, when neither match sits in a call of its own; two matches that are each
      // in their own call are two requests, however close they are
      const ownCalls = c.anyCall && prev.anyCall && c.anyCall.open !== prev.anyCall.open;
      if (!c.call && !prev.call && !ownCalls && c.index - prev.index < 700) continue;
    }
    if (c.generic && ++generics > MAX_GENERIC_SITES) continue;
    kept.push(c);
  }
  return kept.map((c, i) => {
    if (c.call) return { index: c.index, inline: true, merged: c.merged, lo: c.call.open + 1, hi: c.call.open + 1 + c.call.args.length };
    if (c.generic) return { index: c.index, inline: false, merged: [], lo: 0, hi: text.length };
    const prev = kept[i - 1], next = kept[i + 1];
    // a request built over a few lines belongs to its own function: the body of a neighbouring function that happens to
    // sit between two endpoints is not this request's body
    const fb = c.fb || functionBlock(text, c.index, rel);
    const whole = fb.lo === 0 && fb.hi === text.length;
    return { index: c.index, inline: false, merged: c.merged,
      lo: Math.max(prev ? prev.index + prev.len : 0, c.index - 800, whole ? 0 : fb.lo),
      hi: Math.min(next ? next.index : text.length, c.index + 800, whole ? text.length : fb.hi) };
  });
}

// Offline-token request made through the shopify-api library: judged from the call's own arguments.
function libCallState(text, m) {
  const call = enclosingCall(text, m.index + m[0].length);
  const args = call ? call.args : '';
  const isExchange = /tokenExchange/.test(m[0]);
  const offline = /OfflineAccessToken|token-type:offline-access-token/.test(args);
  const online = /OnlineAccessToken|token-type:online-access-token/.test(args);
  const exp = allExpiring(args);
  return { isExchange, offline, online, exp, args };
}

// ---------------------------------------------------------------- GraphQL context, function blocks

// Admin schema files (SDL, introspection JSON, codegen output) list every mutation: they are not app code.
// Name rule: only names that are generated output for certain (`.d.ts`, `*.generated.*`, `__generated__/`) or a schema /
// introspection file. A file merely named like `regeneratedWidget.server.js` is code. Content rule (`type Mutation`,
// `__schema`): in SDL / introspection files (.graphql, .gql, .json), or in any other file only when it holds no GraphQL
// operation at all (a resolver file with its own `type Mutation` and a real `mutation Name {` is app code).
const GQL_CODEGEN_NAME = /(?:^|\/)__generated__\/|\.d\.ts$|\.generated\.[a-z]+$/i;
const GQL_SCHEMA_NAME = /(?:^|\/)schema\.(?:json|graphql|gql)$|(?:^|\/)[^/]*introspection[^/]*\.(?:json|graphql|gql)$/i;
const GQL_SCHEMA_CONTENT = /^[ \t]*(?:extend[ \t]+)?(?:type|interface)[ \t]+(?:Mutation|QueryRoot)\b|\b__schema\b|\bexport[ \t]+type[ \t]+(?:Mutation|QueryRoot)\b/m;
const GQL_OPERATION_AT = /^(?:mutation|query|subscription)[ \t\r\n]*\w*[ \t\r\n]*(?:\((?:[^()]|\([^()]*\)){0,300}\))?[ \t\r\n]*\{/;
function hasGqlOperation(text) {
  const g = /\b(?:mutation|query|subscription)\b/g;
  let m, n = 0;
  while ((m = g.exec(text)) && n++ < 300) if (GQL_OPERATION_AT.test(text.slice(m.index, m.index + 500))) return true;
  return false;
}
function isGqlSchemaFile(text, rel) {
  if (GQL_CODEGEN_NAME.test(rel) || GQL_SCHEMA_NAME.test(rel)) return true;
  if (!GQL_SCHEMA_CONTENT.test(text)) return false;
  return /\.(?:graphql|gql|json)$/i.test(rel) || !hasGqlOperation(text);
}

// Is idx inside a GraphQL operation? Walks back to the unmatched `{` around it and reads what stands before that brace:
// `mutation Name($x: T) {` (kind 'write'), `query ... {` (kind 'read'), or, for reads, an anonymous `{ ... }` document
// that opens a string / template / gql tag / file. A word that merely appears in an error message, a docstring or a
// type definition has no operation around it.
function gqlContext(text, idx, kind) {
  const lo = Math.max(0, idx - 4000);
  const pre = text.slice(Math.max(lo, idx - 80), idx);
  if (kind === 'write' && /\bmutation[ \t\r\n]+$/.test(pre)) return true; // `mutation scriptTagCreate(...)`: the operation name
  if (kind === 'read' && /\bquery[ \t\r\n]+$/.test(pre)) return true;
  let depth = 0, open = -1;
  for (let i = idx - 1; i >= lo; i--) {
    const c = text[i];
    if (c === '}') depth++;
    else if (c === '{') { if (depth === 0) { open = i; break; } depth--; }
  }
  if (open < 0) return false;
  const head = text.slice(Math.max(0, open - 300), open);
  const op = /\b(mutation|query|subscription)\b[ \t\r\n]*\w*[ \t\r\n]*(?:\((?:[^()]|\([^()]*\))*\))?[ \t\r\n]*$/.exec(head);
  if (op) return kind === 'write' ? op[1] === 'mutation' : true;
  if (kind === 'read') return head.trim() === '' || /(?:[`'"(]|\bgql|\bgraphql)[ \t\r\n]*$/.test(head);
  return false;
}

// First match of a ScriptTag GraphQL word that has an operation around it (never in a schema file).
function gqlMatch(text, rel, re, kind) {
  if (isGqlSchemaFile(text, rel)) return null;
  const g = globalOf(re);
  let m, n = 0;
  while ((m = g.exec(text)) && n++ < 50) if (gqlContext(text, m.index, kind)) return { index: m.index, match: m[0], groups: m };
  return null;
}

// Innermost `{ ... }` around idx (bounded), as { open, close }; null when not found.
function braceBlock(text, idx, back = 20000, fwd = 60000) {
  let depth = 0, open = -1;
  for (let i = idx - 1; i >= Math.max(0, idx - back); i--) {
    const c = text[i];
    if (c === '}') depth++;
    else if (c === '{') { if (depth === 0) { open = i; break; } depth--; }
  }
  if (open < 0) return null;
  depth = 1;
  for (let j = idx; j < Math.min(text.length, idx + fwd); j++) {
    const c = text[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return { open, close: j }; }
  }
  return { open, close: Math.min(text.length, idx + fwd) };
}

// The function (brace languages) or `def` (Ruby / Python / Elixir) around idx, as { lo, hi }; the whole file when
// no function-like block is found.
const FUNCTION_HEAD = /(?:=>|\bfunction\b[^{;]*|\)[ \t]*(?::[^{;=]+)?|\b(?:async|static|get|set)\b[^{;]*)\s*$/;
const CONTROL_HEAD = /\b(?:if|for|while|switch|catch|with)\s*\([^{}]*\)\s*$|\b(?:else|try|finally|do)\s*$/;
function functionBlock(text, idx, rel) {
  if (/\.(?:rb|py|ex|exs)$/.test(rel)) {
    const re = /^[ \t]*(?:def|defp)\s/gm;
    let lo = 0, hi = text.length, m;
    while ((m = re.exec(text))) { if (m.index <= idx) lo = m.index; else { hi = m.index; break; } }
    return { lo, hi };
  }
  let from = idx;
  for (let level = 0; level < 8; level++) {
    const b = braceBlock(text, from);
    if (!b) break;
    const head = text.slice(Math.max(0, b.open - 120), b.open);
    if (!CONTROL_HEAD.test(head) && FUNCTION_HEAD.test(head)) return { lo: b.open, hi: b.close };
    from = b.open;
  }
  return { lo: 0, hi: text.length };
}

// ---------------------------------------------------------------- scan

export function scan(root, { includeTests = false, limits = {} } = {}) {
  const maxFiles = limits.maxFiles ?? MAX_FILES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const absRoot = path.resolve(root);
  if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
    throw new Error(`Not a directory: ${root}`);
  }
  let realRoot = absRoot;
  try { realRoot = fs.realpathSync(absRoot); } catch { /* keep absRoot */ }

  // List first, read later: file contents are loaded one file at a time (twice: facts, then findings), so memory
  // stays flat on large repos. Only small config files are kept for the cross-file rules.
  const entries = [];
  const skippedLarge = [];
  const skippedByLimit = { files: 0, bytes: 0 };
  let totalBytes = 0;
  const skippedKit = [];
  for (const f of walk(absRoot, includeTests, (d) => skippedKit.push(path.relative(absRoot, d).split(path.sep).join('/')))) {
    const rel = path.relative(absRoot, f).split(path.sep).join('/');
    let st;
    try { st = fs.lstatSync(f); } catch { continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_BYTES) { if (skippedLarge.length < MAX_LISTED) skippedLarge.push(rel); continue; }
    if (entries.length >= maxFiles || totalBytes + st.size > maxTotalBytes) {
      skippedByLimit.files++; skippedByLimit.bytes += st.size;
      if (skippedByLimit.files >= MAX_SKIP_COUNT) break;
      continue;
    }
    entries.push({ rel, abs: f });
    totalBytes += st.size;
  }

  const skippedSelf = new Set();
  const load = (e) => {
    let raw;
    try { raw = fs.readFileSync(e.abs, 'utf8'); } catch { return null; }
    if (raw.includes('\u0000')) return null;
    if (raw.charCodeAt(0) === 0xfeff) raw = ' ' + raw.slice(1); // BOM, keep offsets
    // A copy of this scanner inside the scanned repo would report its own rule definitions.
    if (path.posix.basename(e.rel) === SELF_NAME && raw.slice(0, 400).includes(SELF_HEADER)) { skippedSelf.add(e.rel); return null; }
    return { rel: e.rel, raw, text: stripComments(raw, e.rel), lineOf: makeLineOf(raw) };
  };

  // App roots: each directory holding a package.json / Gemfile; flags only count within their own app.
  const roots = entries.filter((e) => /(^|\/)(package\.json|Gemfile\.lock)$/.test(e.rel))
    .map((e) => path.posix.dirname(e.rel)).map((d) => (d === '.' ? '' : d));
  const appRootOf = (rel) => {
    let best = '';
    for (const r of roots) if ((r === '' || rel.startsWith(r + '/')) && r.length >= best.length) best = r;
    return best;
  };

  // PHP projects: each directory holding a composer.json (laravel-shopify is judged per project).
  const composerRoots = entries.filter((e) => /(^|\/)composer\.json$/.test(e.rel))
    .map((e) => path.posix.dirname(e.rel)).map((d) => (d === '.' ? '' : d));
  const composerRootOf = (rel) => {
    let best = '';
    for (const r of composerRoots) if ((r === '' || rel.startsWith(r + '/')) && r.length >= best.length) best = r;
    return best;
  };
  const goDirs = new Set(); // folders with a Go file that imports go-shopify
  const kyonDirs = new Set(); // composer roots that require kyon147/laravel-shopify
  const laravelCfg = new Map(); // composer root -> config/shopify-app.php 'expiring_offline_tokens' value
  const laravelEnv = new Map(); // composer root -> SHOPIFY_EXPIRING_OFFLINE_TOKENS in a .env* file
  const refreshStored = new Map(); // app root -> first Shopify-related file that stores / declares a refresh token

  const findings = [];
  const add = (f) => findings.push(f);

  // Pass 1: cross-file facts. Keeps only the small config files that later rules need, and counters / the first
  // couple of hits per app root (never every match), so memory does not grow with the number of matches.
  const kept = [];
  const expByRoot = new Map(); // app root -> { first, other }: first non-zero `expiring` hit, and the first one in another file
  const libExpByRoot = new Map(); // app root -> first shopify-api library call with expiring: true
  const refreshRoots = new Set(); // app roots with Shopify refresh handling (see RE.refreshContext / refreshGrant)
  const appLibRoots = new Set(); // app roots that use a Shopify template library (shopifyApp())
  const lockCtx = newLockCtx(Math.max(0, maxTotalBytes - totalBytes)); // lockfiles are read once and count against the byte budget
  let filesScanned = 0;
  const flagsByRoot = new Map(); // root -> {value, rel, line}
  const rubyFlagsByRoot = new Map();
  for (const e of entries) {
    const f = load(e);
    if (!f) continue;
    filesScanned++;
    if (CONFIG_FILE.test(f.rel) || APP_TOML.test(f.rel) || EXT_TOML.test(f.rel)) kept.push(f);
    if (path.posix.basename(f.rel) === 'Gemfile.lock') continue;
    const root = appRootOf(f.rel);
    const slot = expByRoot.get(root);
    if ((!slot || !slot.other) && isTokenContext(f.text)) {
      for (const x of allExpiring(f.text)) {
        if (x.kind === 'zero') continue;
        const hit = { rel: f.rel, line: f.lineOf(x.index), kind: x.kind };
        const s2 = expByRoot.get(root) || {};
        if (!s2.first) s2.first = hit; else if (!s2.other && s2.first.rel !== f.rel) s2.other = hit;
        expByRoot.set(root, s2);
        if (s2.other) break;
      }
    }
    // Library calls that ask for expiring tokens (shopify.auth.tokenExchange / callback with expiring: true)
    if (!libExpByRoot.has(root) && (RE.libTokenExchange.test(f.text) || RE.libAuthCallback.test(f.text))) {
      for (const re of [globalOf(RE.libTokenExchange), globalOf(RE.libAuthCallback)]) {
        let m, n = 0;
        while ((m = re.exec(f.text)) && n++ < 20) {
          const st = libCallState(f.text, m);
          if (st.isExchange && st.online && !st.offline) continue;
          if (st.exp.some((x) => x.kind === 'ok' || x.kind === 'bool')) { libExpByRoot.set(root, { rel: f.rel, line: f.lineOf(m.index), kind: 'ok' }); break; }
        }
        if (libExpByRoot.has(root)) break;
      }
    }
    // Shopify refresh handling in this app: a grant_type=refresh_token request to the Shopify endpoint, or the libraries'
    // refresh helpers (auth.refreshToken, ensureOfflineTokenIsNotExpired, go-shopify RefreshAccessToken, the kit's TokenManager).
    // Merely storing or declaring a refresh token (a schema column, `refreshToken: data.refresh_token` in a save, a type) is
    // NOT refresh handling; a request with a refresh_token body key and no code is added in pass 2 (judged per request).
    if (!refreshRoots.has(root) && (RE.refreshContext.test(f.text) || (RE.refreshGrant.test(f.text) && hasTokenEndpoint(f.text)))) refreshRoots.add(root);
    // Where a refresh token is stored / declared (for the "stored but never used" note): first Shopify-related file per app.
    if (!refreshStored.has(root) && RE.refreshToken.test(f.text) && (hasTokenEndpoint(f.text) || /\bexpiring\b/.test(f.text) || /shopify/i.test(f.text))) {
      const rt = RE.refreshToken.exec(f.text);
      refreshStored.set(root, { rel: f.rel, line: f.lineOf(rt.index) });
    }
    // go-shopify v5.0.0 (2026-11-23): GetExpiringAccessToken / ExchangeIDTokenForExpiringAccessToken / MigrateToExpiringAccessToken
    // request expiring tokens (they send expiring=1); RefreshAccessToken is the refresh (in RE.refreshContext).
    // (the Go package = the folder: a file that calls go-shopify through a type declared in a sibling file has no import itself)
    if (f.rel.endsWith('.go') && RE.goImport.test(f.text)) goDirs.add(path.posix.dirname(f.rel));
    // kyon147/laravel-shopify: composer.json requirement, config/shopify-app.php key, SHOPIFY_EXPIRING_OFFLINE_TOKENS in .env files
    const base = path.posix.basename(f.rel);
    if (base === 'composer.json' && /["']kyon147\/laravel-shopify["']/.test(f.text)) kyonDirs.add(composerRootOf(f.rel));
    if (/(^|\/)config\/shopify-app\.php$/.test(f.rel)) {
      const km = /['"]expiring_offline_tokens['"]\s*=>\s*([^\n]*)/.exec(f.text);
      if (km) laravelCfg.set(composerRootOf(f.rel), { rel: f.rel, line: f.lineOf(km.index), value: km[1].replace(/[,\s]+$/, '') });
    }
    if (base === '.env' || base.startsWith('.env.')) {
      const em = /^[ \t]*(?:export[ \t]+)?SHOPIFY_EXPIRING_OFFLINE_TOKENS[ \t]*=[ \t]*["']?([^\s"'#]*)/m.exec(f.text);
      if (em) { const k = composerRootOf(f.rel); if (!laravelEnv.has(k) || /^(?:1|true|on|yes)$/i.test(em[1])) laravelEnv.set(k, { rel: f.rel, line: f.lineOf(em.index), value: em[1] }); }
    }
    if (RE.shopifyAppPkg.test(f.text) && RE.shopifyAppCall.test(f.text)) appLibRoots.add(root);
    const fm = pickFlag(allFlags(f.text, RE.expiringFlag, true));
    if (fm) mergeFlag(flagsByRoot, root, { value: fm.value, rel: f.rel, line: f.lineOf(fm.index) });
    const rm = pickFlag(allFlags(f.text, RE.rubyFlag, false));
    if (rm) mergeFlag(rubyFlagsByRoot, root, { value: rm.value, rel: f.rel, line: f.lineOf(rm.index) });
  }

  // Declared / locked version of a library for an app root, against the first version that has what we need.
  const libState = (root, pkgName, fix) => {
    const pj = kept.find((f) => f.rel === (root ? `${root}/package.json` : 'package.json'));
    if (!pj) return null;
    let deps;
    try { const j = JSON.parse(pj.text); deps = { ...j.dependencies, ...j.devDependencies }; } catch { return null; }
    const v = deps[pkgName];
    if (!v) return null;
    const locked = lockedVersion(path.join(absRoot, root), realRoot, pkgName, absRoot, v, lockCtx);
    if (locked) {
      return { pj, below: cmpVer(locked.version.split('.').map(Number), fix.split('.').map(Number)) < 0,
        shown: `${snip(v)} (locked at ${locked.version} in ${locked.file})` };
    }
    return { pj, below: libBelowFix(v, fix), shown: snip(v) };
  };

  const templateRoots = new Set();
  const apiAuthRoots = new Set(); // app roots that call shopify-api auth directly (tokenExchange / callback / Shopify.Auth.*)
  const rubyRoots = new Set();
  let tokenSignal = false;

  // kyon147/laravel-shopify verdict for one composer.json (see the call site): HIGH when the locked version is below
  // v25.2.0 or the opt-in config is off / absent, INFO when it is on, MEDIUM when it cannot be determined.
  const LARAVEL_FIX = [25, 2, 0];
  const laravelVerdict = (rel, text, loaded) => {
    const dir = composerRootOf(rel);
    const reqM = /["']kyon147\/laravel-shopify["']\s*:\s*["']([^"']*)["']/.exec(text);
    if (!reqM) return null;
    const req = reqM[1];
    const line = loaded.lineOf(reqM.index);
    const lock = composerLockedVersion(path.join(absRoot, dir), realRoot, 'kyon147/laravel-shopify', lockCtx);
    let vstate = 'unknown', shown = `composer.json "${snip(req)}"`;
    const parse = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
    const lv = lock ? parse(lock) : null;
    if (lv) { vstate = cmpVer(lv, LARAVEL_FIX) < 0 ? 'old' : 'ok'; shown = `composer.lock ${snip(lock)}`; }
    else if (!lock) {
      if (libBelowFix(req, '25.2.0')) vstate = 'old';
      else {
        const lo = /^\s*(?:\^|~|>=|=)?\s*v?(\d+)(?:\.(\d+|\*|x))?(?:\.(\d+|\*|x))?\s*(?:\.\*)?\s*$/i.exec(req);
        const low = lo ? [Number(lo[1]), /^\d+$/.test(lo[2] ?? '') ? Number(lo[2]) : 0, /^\d+$/.test(lo[3] ?? '') ? Number(lo[3]) : 0] : null;
        if (low && cmpVer(low, LARAVEL_FIX) >= 0 && !/^\s*[<]/.test(req)) vstate = 'ok';
      }
    }
    if (vstate === 'old') {
      return { id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line,
        message: `kyon147/laravel-shopify is below v25.2.0 (${shown}). Expiring offline tokens exist from v25.2.0 (released 2026-04-28, opt-in config expiring_offline_tokens); older versions request non-expiring offline tokens.`,
        fix: 'Upgrade to kyon147/laravel-shopify 25.2.0 or later, set SHOPIFY_EXPIRING_OFFLINE_TOKENS=true (config expiring_offline_tokens), run the package migration for the expiring columns and migrate stored tokens (see the package README for the migration step of the version you install).',
        deadline: DEADLINES.tokens };
    }
    // the opt-in: literal config value, or env(...) with a default, or the env var in a .env* file of this project
    const cfg = laravelCfg.get(dir), env = laravelEnv.get(dir);
    const truthy = (v) => /^(?:true|1|on|yes)$/i.test(v);
    const falsy = (v) => /^(?:false|0|off|no|null|)$/i.test(v);
    let state = 'off', where = `config/shopify-app.php has no expiring_offline_tokens key and no SHOPIFY_EXPIRING_OFFLINE_TOKENS is set in a .env file here (the package default is off)`;
    if (cfg) {
      const v = cfg.value;
      const envCall = /env\(\s*['"]SHOPIFY_EXPIRING_OFFLINE_TOKENS['"]\s*(?:,\s*([^)]*?))?\s*\)/.exec(v);
      if (/^(?:\(bool\)\s*)?true\b/i.test(v)) { state = 'on'; where = `${cfg.rel}:${cfg.line} sets expiring_offline_tokens to true`; }
      else if (/^(?:\(bool\)\s*)?false\b/i.test(v)) { state = 'off'; where = `${cfg.rel}:${cfg.line} sets expiring_offline_tokens to false`; }
      else if (envCall) {
        if (env) { state = truthy(env.value) ? 'on' : falsy(env.value) ? 'off' : 'unknown'; where = `${env.rel}:${env.line} sets SHOPIFY_EXPIRING_OFFLINE_TOKENS=${snip(env.value, 20)} (config ${cfg.rel}:${cfg.line} reads it)`; }
        else {
          const d = (envCall[1] ?? 'null').trim();
          state = truthy(d) ? 'on' : falsy(d) ? 'off' : 'unknown';
          where = `${cfg.rel}:${cfg.line} reads SHOPIFY_EXPIRING_OFFLINE_TOKENS with default ${snip(d, 20)} and no .env file in this project sets it (production may set it)`;
        }
      } else { state = 'unknown'; where = `${cfg.rel}:${cfg.line} sets expiring_offline_tokens from \`${snip(v)}\``; }
    } else if (env) {
      state = truthy(env.value) ? 'on' : falsy(env.value) ? 'off' : 'unknown';
      where = `${env.rel}:${env.line} sets SHOPIFY_EXPIRING_OFFLINE_TOKENS=${snip(env.value, 20)}`;
    }
    if (state === 'on' && vstate === 'ok') {
      return { id: ID.TOKEN_EXPIRING_OK, severity: 'info', area: 'tokens', file: rel, line,
        message: `kyon147/laravel-shopify ${shown} (v25.2.0 or later) with expiring offline tokens enabled: ${where}. Stored tokens of existing installs still need migrating (see the package README); make sure production has the same value.` };
    }
    if (state === 'off') {
      return { id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line,
        message: `kyon147/laravel-shopify requests non-expiring offline tokens unless expiring_offline_tokens is on (opt-in since v25.2.0, 2026-04-28): ${where}. If production sets SHOPIFY_EXPIRING_OFFLINE_TOKENS=true outside the repo, record it in .env.example and this finding goes away.`,
        fix: 'Set SHOPIFY_EXPIRING_OFFLINE_TOKENS=true (config expiring_offline_tokens => true) on kyon147/laravel-shopify 25.2.0 or later, run the package migrations and migrate stored tokens.',
        deadline: DEADLINES.tokens };
    }
    return { id: ID.TOKEN_AUTH_LIB, severity: 'medium', area: 'tokens', file: rel, line,
      message: `kyon147/laravel-shopify: whether expiring offline tokens are on cannot be determined here (${state === 'on' ? `config is on, but the installed version is not known to be v25.2.0 or later: ${shown}` : where}). Check composer.lock is at v25.2.0 or later and expiring_offline_tokens is true in production.`,
      deadline: DEADLINES.tokens };
  };

  // Pass 2: per-file rules.
  for (const entry of entries) {
    const loaded = load(entry);
    if (!loaded || path.posix.basename(loaded.rel) === 'Gemfile.lock') continue;
    const { rel, text, lineOf } = loaded;
    // ---------- Offline tokens: Shopify app template libraries ----------
    const pkg = firstMatch(text, RE.shopifyAppPkg);
    const call = firstMatch(text, RE.shopifyAppCall);
    if (pkg && call) {
      tokenSignal = true;
      const lib = pkg.groups[1];
      const line = lineOf(call.index);
      const root = appRootOf(rel);
      templateRoots.add(root);
      const st = lib === 'express' ? libState(root, '@shopify/shopify-app-express', '8.0.0') : null;
      if (st && st.below) {
        // below 8.0.0 there is no way to ask for expiring tokens through the library
        add({ id: ID.TOKEN_EXPRESS_LIB_OLD, severity: 'high', area: 'tokens', file: st.pj.rel, line: st.pj.lineOf(st.pj.text.indexOf('@shopify/shopify-app-express')),
          message: `@shopify/shopify-app-express ${st.shown}. future.expiringOfflineAccessTokens exists from 8.0.0; below that the app requests non-expiring offline tokens.`,
          fix: 'Upgrade @shopify/shopify-app-express to 8.0.0 or later, then add `future: { expiringOfflineAccessTokens: true }` to shopifyApp() and `shopify app deploy`.',
          deadline: DEADLINES.tokens });
      } else {
        const flag = flagsByRoot.get(root);
        if (!flag) {
          const viaVar = /\bfuture\s*(?:,|\}|:\s*(?![{\s]))/.exec(text);
          if (viaVar) {
            add({ id: ID.TOKEN_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: rel, line: lineOf(viaVar.index),
              message: `shopifyApp() gets its \`future\` options from a variable and no future.expiringOfflineAccessTokens flag was found in an object named future. Make sure it is true in production.`,
              deadline: DEADLINES.tokens });
          } else {
            add({ id: ID.TOKEN_FLAG_MISSING, severity: 'high', area: 'tokens', file: rel, line,
              message: `shopifyApp() from @shopify/shopify-app-${lib} without future.expiringOfflineAccessTokens: true. The app still requests non-expiring offline tokens.`,
              fix: 'Add `future: { expiringOfflineAccessTokens: true }` to shopifyApp(), then `shopify app deploy`. Existing tokens are not migrated by this alone.',
              deadline: DEADLINES.tokens });
          }
        } else if (flag.value === 'false') {
          add({ id: ID.TOKEN_FLAG_FALSE, severity: 'high', area: 'tokens', file: flag.rel, line: flag.line,
            message: 'future.expiringOfflineAccessTokens is set to false. The app requests non-expiring offline tokens.',
            fix: 'Set it to true, then `shopify app deploy`.', deadline: DEADLINES.tokens });
        } else if (flag.value !== 'true') {
          add({ id: ID.TOKEN_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: flag.rel, line: flag.line,
            message: `future.expiringOfflineAccessTokens is set from \`${snip(flag.value)}\`. Make sure it evaluates to true in production.`,
            deadline: DEADLINES.tokens });
        } else {
          add({ id: ID.TOKEN_FLAG_OK, severity: 'info', area: 'tokens', file: flag.rel, line: flag.line,
            message: 'future.expiringOfflineAccessTokens: true found. New tokens will be expiring; tokens already stored for existing installs may still be non-expiring until they are exchanged or re-acquired.' });
        }
      }
    }

    // ---------- Offline tokens: Ruby shopify_api / shopify_app ----------
    const rc = firstMatch(text, RE.rubyContextSetup);
    if (rc) {
      tokenSignal = true;
      rubyRoots.add(appRootOf(rel));
      const local = pickFlag(allFlags(text, RE.rubyFlag, false));
      const rootFlag = rubyFlagsByRoot.get(appRootOf(rel));
      const rf = rootFlag || (local ? { value: local.value, rel, line: lineOf(local.index) } : null);
      if (!rf || rf.value === 'false') {
        add({ id: rf ? ID.TOKEN_RUBY_FLAG_FALSE : ID.TOKEN_RUBY_FLAG_MISSING, severity: 'high', area: 'tokens',
          file: rf ? rf.rel : rel, line: rf ? rf.line : lineOf(rc.index),
          message: `ShopifyAPI::Context.setup ${rf ? 'sets expiring_offline_access_tokens: false' : 'without expiring_offline_access_tokens'}. The app requests non-expiring offline tokens.`,
          fix: 'Pass `expiring_offline_access_tokens: true` (shopify_api >= 16.0.0, shopify_app >= 23.0.0), add expires_at / refresh_token / refresh_token_expires_at to shops, and migrate stored tokens with ShopifyAPI::Auth::TokenExchange.migrate_to_expiring_token.',
          deadline: DEADLINES.tokens });
      } else if (rf.value !== 'true') {
        add({ id: ID.TOKEN_RUBY_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: rf.rel, line: rf.line,
          message: `expiring_offline_access_tokens is set from \`${snip(rf.value)}\`. Make sure it evaluates to true in production.`,
          deadline: DEADLINES.tokens });
      } else {
        add({ id: ID.TOKEN_RUBY_FLAG_OK, severity: 'info', area: 'tokens', file: rf.rel, line: rf.line,
          message: 'expiring_offline_access_tokens: true found. Stored tokens for existing installs may still need ShopifyAPI::Auth::TokenExchange.migrate_to_expiring_token.' });
      }
    }
    const rst = firstMatch(text, RE.rubyScriptTagsConfig) || (rel.endsWith('.php') ? firstMatch(text, RE.phpScriptTagsConfig) : null);
    if (rst) {
      add({ id: ID.SCRIPTTAG_RUBY_CONFIG, severity: 'high', area: 'scripttags', file: rel, line: lineOf(rst.index),
        message: 'App framework script tags config is set (shopify_app config.script_tags, laravel-shopify \'scripttags\'): the package (re)creates these script tags after each install / auth. Storefront injection stops on 2027-03-01, and creating script tags has been blocked since 2026-10-01.',
        fix: 'Move the script to a theme app extension app embed block, then remove the script tags config.',
        deadline: DEADLINES.scripttags_storefront });
    }

    // ---------- Offline tokens: hand-rolled OAuth / token exchange ----------
    // One verdict per request site, judged from the request's own call / lines; one finding per kind per file.
    let okAt = null, okViaLib = false; // an expiring=1 request in this file (line), for the "refresh token not stored" check
    const sites = tokenRequestSites(text, rel);
    if (sites.length) {
      tokenSignal = true;
      const expAll = allExpiring(text);
      const slot = expByRoot.get(appRootOf(rel));
      const elsewhereHit = slot ? (slot.first.rel !== rel ? slot.first : slot.other) : null;
      const requests = []; // [{ kind, site, exp }]
      for (const site of sites) {
        const region = text.slice(site.lo, site.hi);
        if (RE.clientCredentials.test(region)) continue; // app-only tokens: not offline tokens, not covered by this deadline
        // `expiring` hits of the whole file were collected once; the ones inside this region, with region-relative offsets.
        // An `expiring` inside a conditional block counts as conditional only for a request outside that block.
        const local = expAll.filter((e) => e.index >= site.lo && e.index < site.hi).map((e) => {
          const o = { ...e, index: e.index - site.lo };
          if (!o.cond && o.condBlock && o.kind !== 'zero' && !(site.index >= o.condBlock.lo && site.index < o.condBlock.hi)) { o.cond = true; o.kind = 'dynamic'; }
          return o;
        });
        const zero = local.find((e) => e.kind === 'zero');
        const ok = local.find((e) => e.kind === 'ok');
        const other = local.find((e) => e.cond) || local.find((e) => e.kind === 'dynamic' || e.kind === 'bool');
        let kind, exp = null, merged = false, resolved = false, pkce = false;
        // a body merged from another object (`{**X}`, Object.assign, .merge, array_merge): resolve it to its `expiring`
        const mergedHits = !zero && !ok && !other && site.merged && site.merged.length
          ? site.merged.map((n) => resolveExpiring(text, n)).filter(Boolean) : [];
        const readsAssociatedUser = () => {
          // an online PKCE flow: the request carries a code_verifier AND the same function reads associated_user (only online
          // tokens come with a user). Reading associated_user alone proves nothing (an offline callback can read it too).
          const fb = functionBlock(text, site.index, rel);
          const fn = text.slice(fb.lo, fb.hi);
          return /\bassociated_user\b/.test(fn) && /\bcode_verifier\b/.test(region + fn);
        };
        if (RE.onlineTokenType.test(region) && !RE.offlineTokenType.test(region) && !local.length) kind = 'online';
        else if (zero) { kind = 'zero'; exp = zero; }
        else if (ok) { kind = 'ok'; exp = ok; }
        else if (other) { kind = 'uncertain'; exp = other; }
        else if (RE.refreshKey.test(region) && !RE.codeKey.test(region) && !RE.tokenExchangeGrant.test(region)) kind = 'refresh';
        else if (mergedHits.some((h) => h.kind === 'zero')) { kind = 'zero'; exp = { ...mergedHits.find((h) => h.kind === 'zero'), index: mergedHits.find((h) => h.kind === 'zero').index - site.lo }; }
        else if (mergedHits.some((h) => h.kind === 'ok')) { const h = mergedHits.find((x) => x.kind === 'ok'); kind = 'ok'; exp = { ...h, index: h.index - site.lo }; resolved = true; }
        else if (site.merged && site.merged.length) { kind = 'uncertain'; merged = true; }
        else if (readsAssociatedUser()) { kind = 'online'; pkce = true; }
        else if (elsewhereHit && elsewhereHit.kind !== 'zero' && !site.inline) kind = 'elsewhere';
        else kind = 'none';
        requests.push({ kind, site, exp, merged, resolved, pkce });
      }
      // Safety net: one `expiring=1` can approve only one request. When the regions of two requests overlap and both
      // claim the same value, the later claim is not trusted.
      const claimed = new Set();
      for (const r of requests) {
        if (r.kind !== 'ok' || r.site.inline || r.resolved) continue;
        const at = r.site.lo + r.exp.index;
        if (claimed.has(at)) { r.kind = 'uncertain'; r.exp = null; } else claimed.add(at);
      }
      // a request to the endpoint that sends a refresh_token and no code is a refresh: it counts as refresh handling for the app
      if (requests.some((r) => r.kind === 'refresh')) refreshRoots.add(appRootOf(rel));
      const seen = new Set();
      for (const r of requests) {
        if (seen.has(r.kind)) continue;
        seen.add(r.kind);
        const line = lineOf(r.site.index);
        const expLine = r.exp ? lineOf(r.site.lo + r.exp.index) : line;
        if (r.kind === 'online') {
          add({ id: ID.TOKEN_ONLINE_ONLY, severity: 'info', area: 'tokens', file: rel, line,
            message: r.pkce
              ? 'This token request reads associated_user from the response in the same function: an online-token flow (PKCE), not an offline one; the offline-token deadline does not apply to it.'
              : 'Token exchange for online access tokens only; the offline-token deadline does not apply to this request.' });
        } else if (r.kind === 'zero') {
          add({ id: ID.TOKEN_EXPIRING_ZERO, severity: 'high', area: 'tokens', file: rel, line: expLine,
            message: 'Token request sets expiring to 0/false: this requests a non-expiring offline token.',
            fix: 'Send expiring=1.', deadline: DEADLINES.tokens });
        } else if (r.kind === 'ok') {
          if (!okAt) okAt = expLine;
          add({ id: ID.TOKEN_EXPIRING_OK, severity: 'info', area: 'tokens', file: rel, line: expLine,
            message: 'Token request sends expiring=1.' });
        } else if (r.kind === 'uncertain') {
          const e = r.exp;
          add({ id: ID.TOKEN_EXPIRING_UNCERTAIN, severity: 'medium', area: 'tokens', file: rel, line: e ? expLine : line,
            message: r.merged
              ? 'Token request whose body is merged from another object (a spread, Object.assign, merge or array_merge) that this scanner could not resolve to an `expiring` value in this file. Verify the merged object sends expiring=1.'
              : !e
              ? 'Token request found here, but `expiring=1` is not in this request (it appears elsewhere in the file). Verify it is sent with this request.'
              : e.cond
                ? 'Token request sets expiring only under a condition (an if / ternary / && around it). Make sure the value sent is 1 on every request.'
              : e.kind === 'dynamic'
                ? `Token request sets expiring from \`${snip(e.raw) || 'an expression'}\`. Make sure the value sent is 1.`
                : 'Token request sends expiring as a boolean true. Shopify documents the value 1; check the request actually sends expiring=1.',
            deadline: DEADLINES.tokens });
        } else if (r.kind === 'refresh') {
          add({ id: ID.TOKEN_REFRESH_REQUEST, severity: 'low', area: 'tokens', file: rel, line,
            message: 'Request to /admin/oauth/access_token with a refresh_token and no authorization code: looks like a token refresh or a legacy token rotation. If it renews a non-expiring token, that token still stops working on 2027-04-01.' });
        } else if (r.kind === 'elsewhere') {
          add({ id: ID.TOKEN_EXPIRING_ELSEWHERE, severity: 'medium', area: 'tokens', file: rel, line,
            message: `Offline token request found here, but expiring appears only in ${elsewhereHit.rel}:${elsewhereHit.line}. Verify it is sent with this request.`,
            deadline: DEADLINES.tokens });
        } else {
          add({ id: ID.TOKEN_NO_EXPIRING_PARAM, severity: 'high', area: 'tokens', file: rel, line,
            message: 'Request to /admin/oauth/access_token (or token exchange) with no `expiring` parameter found. Shopify defaults expiring to 0, so this is a non-expiring offline token (unless it is an online-token flow).',
            fix: 'Add expiring=1 to the token request and store refresh_token + expires_in. Migrate stored tokens with a token exchange (subject_token_type=urn:shopify:params:oauth:token-type:offline-access-token, expiring=1).',
            deadline: DEADLINES.tokens });
        }
      }
    }

    // ---------- Offline tokens: library calls (shopify.auth.tokenExchange / auth.callback) ----------
    if (!pkg && !appLibRoots.has(appRootOf(rel))) {
      const g = globalOf(RE.libTokenExchange), g2 = globalOf(RE.libAuthCallback);
      const libSeen = new Set();
      for (const re of [g, g2]) {
        let m, n = 0;
        while ((m = re.exec(text)) && n++ < 20) {
          tokenSignal = true;
          apiAuthRoots.add(appRootOf(rel));
          const st = libCallState(text, m);
          const name = m[0].replace(/\s*\($/, '()');
          const line = lineOf(m.index);
          const zero = st.exp.find((e) => e.kind === 'zero');
          const good = st.exp.find((e) => e.kind === 'ok' || e.kind === 'bool');
          const other = st.exp.find((e) => e.kind === 'dynamic');
          let id, severity, message, fix;
          if (st.isExchange && st.online && !st.offline) continue; // online token only
          if (!st.isExchange && /\bisOnline\s*:\s*true\b/.test(text) && !/\bisOnline\s*:\s*false\b/.test(text)) continue;
          const offlineKnown = st.isExchange ? st.offline : true; // auth.callback hands out an offline token unless the flow is online
          if (zero) {
            id = ID.TOKEN_EXPIRING_ZERO; severity = 'high';
            message = `${name} call passes expiring: false: this requests a non-expiring offline token.`;
            fix = 'Pass `expiring: true`.';
          } else if (good) {
            if (!okAt) { okAt = line; okViaLib = true; }
            id = ID.TOKEN_EXPIRING_OK; severity = 'info';
            message = `${name} call passes expiring: true. The library sends expiring=1 for it.`;
          } else if (other) {
            id = ID.TOKEN_EXPIRING_UNCERTAIN; severity = 'medium';
            message = `${name} call sets expiring from \`${snip(other.raw) || 'an expression'}\`. Make sure it evaluates to true in production.`;
          } else if (!st.isExchange || offlineKnown) {
            id = ID.TOKEN_LIB_CALL; severity = 'high';
            message = st.isExchange
              ? `Direct ${name} call requests an offline token without \`expiring: true\`. The shopify-api library sends expiring=0 unless it is set, so this stores a non-expiring offline token.`
              : `Direct ${name} call without \`expiring: true\`. The shopify-api library sends expiring=0 unless it is set, so an offline token obtained here is non-expiring (an online-token flow is not affected).`;
            fix = 'Pass `expiring: true` (it needs a shopify-api version that supports it) and store the refresh token and expiry from the session.';
          } else {
            id = ID.TOKEN_LIB_CALL; severity = 'medium';
            message = `Direct ${name} call: the requested token type is not visible here (a variable). Check that offline requests pass \`expiring: true\`; this scanner cannot confirm it statically.`;
          }
          if (libSeen.has(id)) continue;
          libSeen.add(id);
          add({ id, severity, area: 'tokens', file: rel, line, message, fix, deadline: severity === 'info' ? undefined : DEADLINES.tokens });
        }
      }
    }
    // expiring=1 is sent, but the response's refresh token is thrown away: this file reads the access token and never the
    // refresh token (hand-rolled), or uses session.accessToken without storing the session / refresh token (library).
    if (okAt && (okViaLib
      ? /\.accessToken\b/.test(text) && !/\b(?:refreshToken|storeSession|sessionStorage|session_storage)\b/.test(text)
      : /(?<!oauth\/)\baccess_token\b/.test(text) && !RE.refreshToken.test(text))) {
      add({ id: ID.TOKEN_REFRESH_NOT_STORED, severity: 'medium', area: 'tokens', file: rel, line: okAt,
        message: 'The token request asks for an expiring token, but this file uses the access token and never reads or stores the refresh token from the response. An expiring access token stops working after about an hour; without the refresh token the app loses API access.',
        fix: 'Store refresh_token, expires_in and refresh_token_expires_in from the response next to the access token, and refresh before expiry.',
        deadline: DEADLINES.tokens });
    }
    // go-shopify (bold-commerce): the label comes from the import, not the method name. v5.0.0 (2026-11-23) added
    // GetExpiringAccessToken / ExchangeIDTokenForExpiringAccessToken / MigrateToExpiringAccessToken / RefreshAccessToken.
    if (rel.endsWith('.go') && (RE.goImport.test(text) || goDirs.has(path.posix.dirname(rel)))) {
      const ge = firstMatch(text, RE.goExpiringCall);
      if (ge) {
        tokenSignal = true;
        if (!libExpByRoot.has(appRootOf(rel))) libExpByRoot.set(appRootOf(rel), { rel, line: lineOf(ge.index), kind: 'ok' });
        add({ id: ID.TOKEN_EXPIRING_OK, severity: 'info', area: 'tokens', file: rel, line: lineOf(ge.index),
          message: `go-shopify ${ge.match.replace(/^\./, '').replace(/\s*\($/, '()')} requests an expiring offline token (added in go-shopify v5.0.0, 2026-11-23). Store the refresh token and refresh with RefreshAccessToken before expiry.` });
      }
      const gg = firstMatch(text, RE.goGetAccessToken);
      if (gg) {
        tokenSignal = true;
        add({ id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line: lineOf(gg.index),
          message: `Offline tokens are issued inside go-shopify GetAccessToken (imported here): this library's current source does not request expiring offline tokens (checked December 2026), so the token it returns is non-expiring. go-shopify v5.0.0 (2026-11-23) added GetExpiringAccessToken.`,
          fix: 'Use GetExpiringAccessToken (go-shopify v5.0.0 or later; ExchangeIDTokenForExpiringAccessToken for embedded apps), store the refresh token, refresh with RefreshAccessToken, and migrate stored tokens with MigrateToExpiringAccessToken.',
          deadline: DEADLINES.tokens });
      }
    }
    // kyon147/laravel-shopify: expiring offline tokens exist from v25.2.0 (2026-04-28) behind the opt-in config key
    // `expiring_offline_tokens` (config/shopify-app.php: `(bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false)`, default off).
    if (path.posix.basename(rel) === 'composer.json' && kyonDirs.has(composerRootOf(rel))) {
      const lv = laravelVerdict(rel, text, loaded);
      if (lv) { tokenSignal = true; add(lv); }
    }
    for (const [re, name, hard, needsShopify] of RE.hiddenAuthLibs) {
      if (name === 'laravel-shopify' && kyonDirs.has(composerRootOf(rel))) continue; // judged by the dedicated rule above
      const m = firstMatch(text, re);
      if (!m) continue;
      if (needsShopify && !/shopify/i.test(text)) continue; // generic method name (request_token, GetAccessToken ...)
      tokenSignal = true;
      if (hard) {
        add({ id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line: lineOf(m.index),
          message: `Offline tokens are issued inside ${name}: this library's current source does not request expiring offline tokens (checked December 2026), so the token it returns is non-expiring.`,
          fix: 'Request the token yourself with expiring=1 (POST /admin/oauth/access_token, or a token exchange with expiring=1), or switch to a library version that supports expiring offline tokens, and store refresh_token and expires_in.',
          deadline: DEADLINES.tokens });
      } else {
        add({ id: ID.TOKEN_AUTH_LIB, severity: 'medium', area: 'tokens', file: rel, line: lineOf(m.index),
          message: `Offline tokens are issued inside ${name}. This scanner cannot see whether it sends expiring=1: check the library's support for expiring offline tokens, or request them yourself.`,
          deadline: DEADLINES.tokens });
      }
      break;
    }
    // shopify-api <= 6 (Shopify.Auth.beginAuth / validateAuthCallback): no expiring support at all
    const oldAuth = firstMatch(text, RE.oldApiAuth);
    if (oldAuth) {
      tokenSignal = true;
      apiAuthRoots.add(appRootOf(rel));
      add({ id: ID.TOKEN_LIB_CALL, severity: 'high', area: 'tokens', file: rel, line: lineOf(oldAuth.index),
        message: `${oldAuth.match.replace(/\s*\($/, '()')} is the @shopify/shopify-api 5/6 style (Shopify.Auth.*). That API cannot request expiring offline tokens (expiring support starts with @shopify/shopify-api 12.2.0), so the token it returns is non-expiring.`,
        fix: 'Upgrade @shopify/shopify-api to 12.2.0 or later and pass `expiring: true` to shopify.auth.callback / tokenExchange, then store the refresh token and expiry from the session.',
        deadline: DEADLINES.tokens });
    }

    // ---------- Raw stored tokens used in app code ----------
    if (RAW_CODE_FILE.test(rel)) {
      // A function that gets its token from a refresh-aware `getAccessToken(` (the kit's TokenManager) is not "raw": the manager
      // refreshes before it hands the token out. Per function, like unauthenticated.admin(...).
      const refreshAware = /\bTokenManager\b/.test(text);
      const awareFn = (b) => refreshAware && /\.getAccessToken\s*\(/.test(text.slice(b.lo, b.hi));
      let hdr = firstMatch(text, RE.rawTokenHeader);
      if (hdr && refreshAware) {
        hdr = null;
        const hg = globalOf(RE.rawTokenHeader);
        let hm, hn = 0;
        while ((hm = hg.exec(text)) && hn++ < 30) if (!awareFn(functionBlock(text, hm.index, rel))) { hdr = { index: hm.index, match: hm[0] }; break; }
      }
      const sessLoad = firstMatch(text, RE.rawSessionLoad);
      // The stored session is used raw when, in a function with no unauthenticated.admin(...) of its own, either a client
      // is built from it (clients.Graphql({ session })) or its .accessToken is read. The exemption is per function, not per file.
      let usesAccessToken = false;
      if (sessLoad) {
        const unauth = (i) => { const b = functionBlock(text, i, rel); return RE.unauthenticatedAdmin.test(text.slice(b.lo, b.hi)) || awareFn(b); };
        const loads = [];
        const lg = globalOf(RE.rawSessionLoad);
        let lm, ln = 0;
        while ((lm = lg.exec(text)) && ln++ < 30) loads.push(lm.index);
        for (const li of loads) {
          const b = functionBlock(text, li, rel);
          const code = text.slice(b.lo, b.hi);
          if (RE.sessionClient.test(code) && !RE.unauthenticatedAdmin.test(code) && !awareFn(b)) { usesAccessToken = true; break; }
        }
        if (!usesAccessToken) {
          const ag = globalOf(RE.rawAccessToken);
          let am, an = 0;
          while ((am = ag.exec(text)) && an++ < 50) if (!unauth(am.index)) { usesAccessToken = true; break; }
        }
      }
      if (hdr || usesAccessToken) {
        const at = hdr && !usesAccessToken ? hdr : sessLoad || hdr;
        add({ id: ID.TOKEN_RAW_SESSION_USE, severity: 'medium', area: 'tokens', file: rel, line: lineOf(at.index),
          message: `${usesAccessToken ? 'A stored session is loaded (loadSession / findSessionsByShop) and used directly (its .accessToken, or a client built from it)' : 'A raw X-Shopify-Access-Token header is built here'}. An expiring offline token works for about one hour and then answers 401, so jobs or webhooks that use a stored token without refreshing it break after the migration.`,
          fix: 'Get the Admin API client through unauthenticated.admin(shop) (the library refreshes the token), or through a token manager that refreshes with the stored refresh_token before expiry.',
          deadline: DEADLINES.tokens });
      }
    }

    // ---------- ScriptTags ----------
    const usages = scriptTagRestUsages(text);
    const rest = usages.find((u) => u.writes) || usages[0] || null;
    if (rest) {
      const writes = rest.writes;
      add({ id: writes ? ID.SCRIPTTAG_REST : ID.SCRIPTTAG_REST_READ, severity: writes ? 'high' : 'low', area: 'scripttags', file: rel, line: lineOf(rest.index),
        message: writes
          ? `ScriptTag REST usage (${snip(rest.match.trim())}). Script tags stop being injected into storefronts on 2027-03-01, and cannot be created or updated since 2026-10-01.`
          : `ScriptTag REST usage (${snip(rest.match.trim())}) with no create/update call next to it: probably a read or a cleanup. Check nothing else still creates script tags.`,
        fix: writes ? 'Move storefront JS to a theme app extension app embed block (analytics: web pixel). Delete script tags only after the replacement is active.' : undefined,
        deadline: writes ? DEADLINES.scripttags_storefront : undefined });
    }
    const gw = gqlMatch(text, rel, RE.gqlWrite, 'write');
    if (gw) {
      add({ id: ID.SCRIPTTAG_GQL_WRITE, severity: 'high', area: 'scripttags', file: rel, line: lineOf(gw.index),
        message: `GraphQL ${gw.match} found. Creating/updating script tags is blocked since 2026-10-01; storefront injection stops on 2027-03-01.`,
        fix: 'Replace with a theme app extension app embed block (analytics: web pixel).',
        deadline: DEADLINES.scripttags_storefront });
    }
    const gq = gqlMatch(text, rel, RE.gqlQuery, 'read');
    if (gq && !gw) {
      add({ id: ID.SCRIPTTAG_GQL_QUERY, severity: 'low', area: 'scripttags', file: rel, line: lineOf(gq.index),
        message: 'GraphQL scriptTags query found. Reading is fine, but it suggests the app still relies on script tags.' });
    }
    const gd = gqlMatch(text, rel, RE.gqlDelete, 'write');
    if (gd) {
      add({ id: ID.SCRIPTTAG_DELETE, severity: 'info', area: 'scripttags', file: rel, line: lineOf(gd.index),
        message: 'scriptTagDelete found (cleanup path). Make sure it runs only after the replacement embed is active.' });
    }
    if (rest || gw || rst) {
      const os = firstMatch(text, RE.orderStatusScope);
      if (os) {
        add({ id: ID.SCRIPTTAG_ORDER_STATUS, severity: 'high', area: 'scripttags', file: rel, line: lineOf(os.index),
          message: `Script tag display scope ${os.match.trim()}: order status page script tags have already stopped running.`,
          fix: 'Use a customer account UI extension (rendering) or a web pixel (analytics).',
          deadline: DEADLINES.scripttags_order_status });
      }
    }
    const sc = scriptTagScope(text, rel);
    if (sc) {
      add({ id: ID.SCRIPTTAG_SCOPE, severity: 'low', area: 'scripttags', file: rel, line: lineOf(sc.index),
        message: `Access scope ${snip(sc.match.trim())} requested. Remove it once script tags are migrated (fewer scopes, less to approve).` });
    }
  }

  // ---------- Template apps: session storage & library version ----------
  for (const { rel, text, lineOf } of kept) {
    if (path.posix.basename(rel) === 'Gemfile.lock') continue;
    if (!templateRoots.has(appRootOf(rel))) continue;
    if (rel.endsWith('.prisma')) {
      const m = /model\s+Session\s*\{([^}]*)\}/i.exec(text);
      if (m && !/\brefreshToken\b/.test(m[1])) {
        add({ id: ID.TOKEN_SESSION_NO_REFRESH_COLUMNS, severity: 'high', area: 'tokens', file: rel, line: lineOf(m.index),
          message: 'Prisma Session model has no refreshToken / refreshTokenExpires columns. Expiring tokens need a stored refresh token, otherwise API access is lost after 1 hour.',
          fix: 'Add `refreshToken String?` and `refreshTokenExpires DateTime?` to model Session and run a migration (Shopify\'s template did this together with @shopify/shopify-app-session-storage-prisma ^8.0.0).',
          deadline: DEADLINES.tokens });
      }
    }
    if (rel === 'package.json' || rel.endsWith('/package.json')) {
      let deps;
      try { const j = JSON.parse(text); deps = { ...j.dependencies, ...j.devDependencies }; } catch { continue; }
      for (const [pkgName, fix, flagMin, findingId] of LIB_MINIMUMS) {
        const v = deps[pkgName];
        if (!v) continue;
        const dirRel = path.posix.dirname(rel);
        const locked = lockedVersion(path.join(absRoot, dirRel === '.' ? '' : dirRel), realRoot, pkgName, absRoot, v, lockCtx);
        let shown;
        if (locked) {
          if (cmpVer(locked.version.split('.').map(Number), fix.split('.').map(Number)) >= 0) continue;
          shown = `${snip(v)} (locked at ${locked.version} in ${locked.file})`;
        } else {
          if (!libBelowFix(v, fix)) continue;
          shown = snip(v);
        }
        add({ id: findingId, severity: 'medium', area: 'tokens', file: rel, line: lineOf(text.indexOf(pkgName)),
          message: `${pkgName} ${shown}. With expiringOfflineAccessTokens on, authenticate.webhook returns 500 for uninstalled shops (the token refresh fails) in versions below ${fix}, so app/uninstalled and compliance webhooks break. ${fix} is necessary, but not proven sufficient for the invalid_grant a retired refresh token returns (react-router 4.0.6 authenticate.webhook only tolerates 401 invalid_request; see the kit's guide 01 and the open Shopify issue). ${flagMin} is the minimum for the flag itself.`,
          fix: `Upgrade ${pkgName} to ${fix} or later.`,
          deadline: DEADLINES.tokens });
      }
    }
  }

  // ---------- Ruby apps: shops table & gem versions ----------
  for (const f of kept) {
    if (!rubyRoots.has(appRootOf(f.rel))) continue;
    if (f.rel === 'db/schema.rb' || f.rel.endsWith('/db/schema.rb')) {
      const m = shopsTable(f.text);
      if (m && !/"refresh_token"/.test(m.body)) {
        add({ id: ID.TOKEN_SHOPS_NO_REFRESH_COLUMNS, severity: 'high', area: 'tokens', file: f.rel, line: f.lineOf(m.index),
          message: 'shops table has no refresh_token column. Expiring tokens need expires_at, refresh_token and refresh_token_expires_at.',
          fix: 'Run `rails generate shopify_app:shop_model --skip` (it offers the migration) and include ShopifyApp::ShopSessionStorage in Shop.',
          deadline: DEADLINES.tokens });
      }
    }
    if (path.posix.basename(f.rel) === 'Gemfile.lock') {
      for (const [gem, min] of [['shopify_api', 16], ['shopify_app', 23]]) {
        const v = new RegExp(`^    ${gem} \\((\\d+)\\.`, 'm').exec(f.raw);
        if (v && Number(v[1]) < min) {
          add({ id: ID.TOKEN_RUBY_GEM_OLD, severity: 'medium', area: 'tokens', file: f.rel, line: f.lineOf(v.index),
            message: `${gem} ${v[1]}.x is locked. Expiring offline token support arrived in ${gem} ${min}.0.0.`,
            deadline: DEADLINES.tokens });
        }
      }
    }
  }

  // ---------- Expiring tokens requested but never refreshed ----------
  // Per app root: expiring tokens requested (hand-rolled `expiring=1`, a shopify-api call with `expiring: true`, go-shopify
  // GetExpiringAccessToken) and no Shopify refresh handling in the app or in the workspace packages it depends on
  // (`workspace:*`, `file:` / `link:` paths, or a dependency named like a package of this repo). Refresh handling is a
  // grant_type=refresh_token request to the Shopify endpoint or the libraries' refresh helpers; a stored / declared refresh token
  // does not count. Refresh handling that exists only in an unrelated part of the repo makes it MEDIUM, not HIGH.
  const pkgDirByName = new Map(), pkgDepsByDir = new Map();
  for (const f of kept) {
    if (path.posix.basename(f.rel) !== 'package.json') continue;
    let j; try { j = JSON.parse(f.text); } catch { continue; }
    const dir = path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel);
    if (j && typeof j.name === 'string') pkgDirByName.set(j.name, dir);
    pkgDepsByDir.set(dir, { ...j?.optionalDependencies, ...j?.peerDependencies, ...j?.devDependencies, ...j?.dependencies });
  }
  const localDepDirs = (root) => {
    const seen = new Set([root]), queue = [[root, 0]];
    while (queue.length) {
      const [dir, depth] = queue.shift();
      if (depth >= 5) continue;
      for (const [name, v] of Object.entries(pkgDepsByDir.get(dir) || {})) {
        let target = null;
        if (typeof v === 'string' && /^(?:file|link):/.test(v)) target = path.posix.normalize(path.posix.join(dir, v.replace(/^(?:file|link):/, '')));
        else if (pkgDirByName.has(name)) target = pkgDirByName.get(name);
        if (target === '.' || target === './') target = '';
        if (target === null || target.startsWith('..') || seen.has(target) || !pkgDepsByDir.has(target)) continue;
        seen.add(target); queue.push([target, depth + 1]);
      }
    }
    return seen;
  };
  for (const root of new Set([...expByRoot.keys(), ...libExpByRoot.keys()])) {
    const hit = expByRoot.get(root)?.first || libExpByRoot.get(root);
    if (!hit || templateRoots.has(root) || rubyRoots.has(root)) continue;
    if ([...localDepDirs(root)].some((d) => refreshRoots.has(d))) continue;
    const elsewhere = [...refreshRoots].find((r) => r !== root);
    const where = root ? `the app in ${root}/` : 'this app';
    if (elsewhere !== undefined) {
      add({ id: ID.TOKEN_NO_REFRESH, severity: 'medium', area: 'tokens', file: hit.rel, line: hit.line,
        message: `Expiring tokens are requested, and no Shopify refresh handling was found in ${where} or in the workspace packages it depends on, but refresh handling exists elsewhere in this repo (${elsewhere ? `${elsewhere}/` : 'the repo root'}). If that code refreshes this app's tokens, ignore this; otherwise expiring access tokens (1 hour) will stop working.`,
        fix: 'Make sure something refreshes the stored refresh_token before expiry for this app (a grant_type=refresh_token request to /admin/oauth/access_token, auth.refreshToken(, ensureOfflineTokenIsNotExpired, go-shopify RefreshAccessToken).', deadline: DEADLINES.tokens });
      continue;
    }
    add({ id: ID.TOKEN_NO_REFRESH, severity: 'high', area: 'tokens', file: hit.rel, line: hit.line,
      message: `Expiring tokens are requested but no Shopify refresh handling was found in ${where} (no grant_type=refresh_token request to /admin/oauth/access_token, no auth.refreshToken( / ensureOfflineTokenIsNotExpired / go-shopify RefreshAccessToken). Storing a refresh token is not refreshing. Expiring access tokens last 1 hour (expires_in=3600); without a refresh the app loses API access.`,
      fix: 'Store refresh_token and expires_in; refresh before expiry.', deadline: DEADLINES.tokens });
    const stored = refreshStored.get(root);
    if (stored) {
      add({ id: ID.TOKEN_REFRESH_UNUSED, severity: 'medium', area: 'tokens', file: stored.rel, line: stored.line,
        message: 'A refresh token is stored or declared here, but nothing in this app sends it back to Shopify (see TOKEN_NO_REFRESH). A stored refresh token only helps once a refresh request uses it before the access token expires (1 hour).',
        fix: 'Add the refresh: POST /admin/oauth/access_token with grant_type=refresh_token and the stored refresh_token, and save the new access and refresh tokens.', deadline: DEADLINES.tokens });
    }
  }

  // shopify-api below 12.2.0 (the first release whose tokenExchange accepts `expiring`; shopify-app-js changelog) in an app
  // that calls its auth directly: the library cannot request an expiring token at all.
  for (const root of apiAuthRoots) {
    if (appLibRoots.has(root)) continue;
    const st = libState(root, '@shopify/shopify-api', '12.2.0');
    if (st && st.below) {
      add({ id: ID.TOKEN_API_LIB_OLD, severity: 'high', area: 'tokens', file: st.pj.rel, line: st.pj.lineOf(st.pj.text.indexOf('@shopify/shopify-api')),
        message: `@shopify/shopify-api ${st.shown}. This app calls the library's auth directly, and \`expiring\` is supported from 12.2.0 (shopify-app-js changelog); below that the app requests non-expiring offline tokens.`,
        fix: 'Upgrade @shopify/shopify-api to 12.2.0 or later and pass `expiring: true` to shopify.auth.callback / tokenExchange.',
        deadline: DEADLINES.tokens });
    }
  }

  // ---------- Network access: [network_access] allowed_sources ----------
  {
    const appTomls = kept.filter((f) => APP_TOML.test(f.rel));
    const appDirs = [...new Set(appTomls.map((f) => { const d = path.posix.dirname(f.rel); return d === '.' ? '' : d; }))];
    const appDirOf = (rel) => {
      let best = null;
      for (const d of appDirs) if ((d === '' || rel.startsWith(d + '/')) && (best === null || d.length >= best.length)) best = d;
      return best;
    };
    // Write / injection signals only: read-only and cleanup code (SCRIPTTAG_REST_READ, queries, deletes) is not a trigger.
    const SCRIPTTAG_IDS = new Set([ID.SCRIPTTAG_REST, ID.SCRIPTTAG_GQL_WRITE, ID.SCRIPTTAG_RUBY_CONFIG]);
    const sharedByDir = new Map(); // dir -> { theme: [rel], pixel: [rel], scripttag: [rel:line], extNa: [{ f, arr }] }
    const bucket = (d) => { if (!sharedByDir.has(d)) sharedByDir.set(d, { theme: [], pixel: [], scripttag: [], extNa: [] }); return sharedByDir.get(d); };
    // Extension-level declaration ([extensions.capabilities.network_access] in shopify.extension.toml)
    const extArrays = new Map(); // rel -> array
    for (const f of kept) {
      if (!EXT_TOML.test(f.rel)) continue;
      const d = appDirOf(f.rel);
      const table = tomlTable(f.text, 'extensions.capabilities.network_access');
      const arr = table ? findNetworkArray(f.text, table, 'allowed_sources') : null;
      if (arr) { extArrays.set(f.rel, arr); if (d !== null) bucket(d).extNa.push({ f, arr }); }
      if (d === null) continue;
      if (/^[ \t]*type[ \t]*=[ \t]*["']theme["']/m.test(f.text)) bucket(d).theme.push(f.rel);
      if (/^[ \t]*type[ \t]*=[ \t]*["']web_pixel_extension["']/m.test(f.text)) bucket(d).pixel.push(f.rel);
    }
    for (const fd of findings) {
      if (!SCRIPTTAG_IDS.has(fd.id)) continue;
      const d = appDirOf(fd.file);
      if (d !== null) bucket(d).scripttag.push(`${fd.file}:${fd.line}`);
    }
    // At most MAX_ENTRY_FINDINGS entry findings are listed per file; the rest are counted in one "and K more" finding
    // (as severe as the worst of them), so a huge list cannot flood the output.
    const entryState = new Map(); // rel -> { listed, more, high, first }
    const addEntry = (f, line, severity, message) => {
      const st = entryState.get(f.rel) || { listed: 0, more: 0, high: false, line };
      entryState.set(f.rel, st);
      if (st.listed < MAX_ENTRY_FINDINGS) { st.listed++; add({ id: ID.NETWORK_ACCESS_ENTRY, severity, area: 'network', file: f.rel, line, message }); return; }
      st.more++; if (severity === 'high') st.high = true;
    };
    const checkArray = (f, key, arr, check, limit) => {
      if (arr.items.length > 30) {
        addEntry(f, f.lineOf(arr.index), 'high', `${key} has ${arr.items.length} entries; the documented maximum is 30.`);
      }
      for (const it of arr.items) {
        const probs = check(it.value);
        if (probs.length) {
          addEntry(f, f.lineOf(it.index), 'high', `${key} entry "${snip(it.value)}" breaks the documented rules for ${limit}: ${probs.join('; ')}.`);
        } else if (check === sourceProblems) {
          const warn = sourceWarnings(it.value);
          if (warn.length) addEntry(f, f.lineOf(it.index), 'medium', `${key} entry "${snip(it.value)}" is too broad: ${warn.join('; ')}.`);
        }
      }
    };
    for (const tf of appTomls) {
      const d = path.posix.dirname(tf.rel) === '.' ? '' : path.posix.dirname(tf.rel);
      const sh = sharedByDir.get(d) || { theme: [], pixel: [], scripttag: [], extNa: [] };
      const triggers = [];
      if (sh.theme.length) triggers.push(`theme app extension (${sh.theme.join(', ')})`);
      if (sh.scripttag.length) triggers.push(`ScriptTag usage (${sh.scripttag.slice(0, 3).join(', ')}${sh.scripttag.length > 3 ? ', …' : ''})`);
      if (tomlTable(tf.text, 'app_proxy')) triggers.push('[app_proxy]');
      if (/\bwrite_themes\b/.test(tf.text)) triggers.push('write_themes scope');
      if (sh.pixel.length && /\bwrite_open_pixels\b/.test(tf.text)) triggers.push(`web pixel (${sh.pixel.join(', ')}) with write_open_pixels`);
      const na = tomlTable(tf.text, 'network_access');
      const src = findNetworkArray(tf.text, na, 'allowed_sources');
      const nav = findNetworkArray(tf.text, na, 'allowed_navigation_hosts');
      if (triggers.length) {
        if (!src && sh.extNa.length) {
          const x = sh.extNa[0];
          add({ id: ID.NETWORK_ACCESS_EXTENSION_ONLY, severity: 'medium', area: 'network', file: x.f.rel, line: x.f.lineOf(x.arr.index),
            message: `allowed_sources is declared only at extension level in ${x.f.rel}; ${path.posix.basename(tf.rel)} has no [network_access] allowed_sources, and the app uses: ${triggers.join('; ')}. Shopify's documentation puts the declaration in shopify.app.toml. The Shopify CLI 5.0.0 changelog (packages/app/CHANGELOG.md, entry 5d5d91c) says theme app extensions can declare the origins they contact with [extensions.capabilities.network_access] allowed_sources in shopify.extension.toml; whether Shopify's servers accept that in place of the app-level declaration is not verified.`,
            fix: 'Add `[network_access]` with `allowed_sources = [...]` to shopify.app.toml (the documented place), then `shopify app deploy`.',
            deadline: DEADLINES.network_access });
        } else if (!src) {
          add({ id: ID.NETWORK_ACCESS_MISSING, severity: 'high', area: 'network', file: tf.rel, line: na ? tf.lineOf(na.headerIndex) : 1,
            message: `${path.posix.basename(tf.rel)} does not declare allowed_sources under [network_access], but the app uses: ${triggers.join('; ')}. From 2026-12-08 Shopify rejects deploys and App Store submissions of public apps (and custom apps installed outside your organization) without it; from 2027-01-01 such public apps are delisted and blocked from new installs.`,
            fix: 'Add `[network_access]` with `allowed_sources = ["https://api.your-app.example"]` listing every external server your storefront code loads from or sends requests to, or `allowed_sources = []` if there are none, then `shopify app deploy`.',
            deadline: DEADLINES.network_access });
        } else {
          add({ id: ID.NETWORK_ACCESS_OK, severity: 'info', area: 'network', file: tf.rel, line: tf.lineOf(src.index),
            message: `allowed_sources declared (${src.items.length} ${src.items.length === 1 ? 'entry' : 'entries'}) and the app uses: ${triggers.join('; ')}. This scanner cannot see which external servers your code actually calls, so check the list is complete${src.items.length === 0 ? ' (an empty list is only right if the code loads from and sends requests to no external server on the online store)' : ''}.` });
        }
      }
      for (const [key, arr, check, limit] of [['allowed_sources', src, sourceProblems, 'HTTPS or WSS origins'], ['allowed_navigation_hosts', nav, hostProblems, 'hosts']]) {
        if (arr) checkArray(tf, key, arr, check, limit);
      }
    }
    for (const f of kept) {
      const arr = extArrays.get(f.rel);
      if (arr) checkArray(f, 'allowed_sources', arr, sourceProblems, 'HTTPS or WSS origins');
    }
    for (const [rel, st] of entryState) {
      if (!st.more) continue;
      add({ id: ID.NETWORK_ACCESS_ENTRY, severity: st.high ? 'high' : 'medium', area: 'network', file: rel, line: st.line,
        message: `and ${st.more} more network_access entry problem(s) in this file, not listed (at most ${MAX_ENTRY_FINDINGS} are listed per file).` });
    }
  }

  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const warnings = [];
  if (filesScanned === 0) warnings.push('No files were scanned: the folder holds no source or config files this scanner reads (wrong folder?). Nothing was checked, so this is not an all-clear.');
  return { tool: 'kinetiq-cutover-scan', version: VERSION, root: absRoot, filesScanned,
    skippedLarge, skippedByLimit, skippedLockfiles: lockCtx.skipped, skippedSelf: [...skippedSelf], skippedKit, tokenCodeFound: tokenSignal, warnings, counts, findings };
}

// Text output goes to a terminal: values quoted from scanned files (and file names) may contain escape sequences
// (ESC/OSC, C1 controls, bidi overrides). Show them as visible \xNN / \u{...} escapes instead.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
export function printable(s) {
  return String(s).replace(UNSAFE_CHARS, (c) => {
    const n = c.charCodeAt(0);
    return n < 256 ? `\\x${n.toString(16).padStart(2, '0')}` : `\\u{${n.toString(16)}}`;
  });
}

// JSON.stringify leaves C1 controls, bidi overrides, zero-width characters and U+2028/2029 raw; write them as \uXXXX.
// Control characters below 0x20 are already escaped by JSON.stringify (so are the pretty-print newlines it adds).
const JSON_RAW_UNSAFE = /[\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
export function toJson(r) {
  return JSON.stringify(r, null, 2).replace(JSON_RAW_UNSAFE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function formatText(r) {
  const p = printable;
  const out = [];
  out.push(`kinetiq-cutover-scan ${p(r.version)} — ${r.filesScanned} files scanned in ${p(r.root)}`);
  out.push('');
  for (const w of r.warnings || []) { out.push(`WARNING: ${p(w)}`); out.push(''); }
  for (const area of ['tokens', 'scripttags', 'network']) {
    const fs_ = r.findings.filter((f) => f.area === area);
    if (!fs_.length) continue;
    out.push(area === 'tokens' ? '== Offline access tokens ==' : area === 'scripttags' ? '== ScriptTags ==' : '== Network access (allowed_sources) ==');
    for (const f of fs_) {
      out.push(`[${f.severity.toUpperCase()}] ${p(f.file)}:${f.line}  ${f.id}`);
      out.push(`    ${p(f.message)}`);
      if (f.fix) out.push(`    Fix: ${p(f.fix)}`);
      if (f.deadline) out.push(`    Deadline: ${p(f.deadline)}`);
    }
    out.push('');
  }
  if (!r.findings.length) out.push('No offline-token, ScriptTag or network-access signals found.');
  if (!r.tokenCodeFound) {
    out.push('NOTE: no code that requests Shopify access tokens was recognised. If your OAuth lives in a library or another repo, this scan says nothing about your tokens: check it by hand.');
  }
  if (r.skippedLarge.length) out.push(`NOTE: ${r.skippedLarge.length} file(s) over 1 MB were not scanned: ${r.skippedLarge.slice(0, 5).map(p).join(', ')}${r.skippedLarge.length > 5 ? ', …' : ''}`);
  if (r.skippedByLimit && r.skippedByLimit.files) {
    out.push(`NOTE: ${r.skippedByLimit.files} file(s) (${Math.round(r.skippedByLimit.bytes / 1_000_000)} MB) were not scanned because the repo exceeds the scan limits (${MAX_FILES} files / ${MAX_TOTAL_BYTES / 1_000_000} MB). Scan the app folders separately.`);
  }
  if (r.skippedLockfiles) out.push(`NOTE: ${r.skippedLockfiles} lockfile(s) were not read because they would exceed the scan's byte budget; library versions fall back to the declared ranges.`);
  if (r.skippedSelf && r.skippedSelf.length) out.push(`NOTE: ${r.skippedSelf.length} copy/copies of this scanner were skipped: ${r.skippedSelf.slice(0, 5).map(p).join(', ')}`);
  if (r.skippedKit && r.skippedKit.length) out.push(`INFO: ${r.skippedKit.length} folder(s) holding a copy of the Kinetiq Cutover Kit were skipped (its sample files are not your app's code): ${r.skippedKit.slice(0, 5).map(p).join(', ')}`);
  out.push(`Summary: ${r.counts.high} high, ${r.counts.medium} medium, ${r.counts.low} low, ${r.counts.info} info`);
  out.push('Static heuristics only. Tokens already stored in your database are not visible here: the Dev Dashboard shows how many remain to migrate.');
  return out.join('\n');
}

export const EXIT = { OK: 0, HIGH: 1, ERROR: 2, USAGE: 64 };
const USAGE = 'Usage: kinetiq-cutover-scan [path] [--json] [--include-tests]\n'
  + '       kinetiq-cutover-scan --help | --version\n'
  + 'Test folders/files are skipped unless --include-tests.\n'
  + 'Exit code: 0 no HIGH finding, 1 at least one HIGH finding, 2 runtime error or no files to scan, 64 usage error.';
const KNOWN_FLAGS = new Set(['--json', '--include-tests', '--help', '-h', '--version']);

function main(argv) {
  const args = argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return EXIT.OK; }
  const paths = [];
  let json = false, includeTests = false, version = false, endOfOptions = false;
  for (const a of args) {
    if (!endOfOptions && a === '--') { endOfOptions = true; continue; }
    if (!endOfOptions && a.startsWith('-') && a !== '-') {
      if (!KNOWN_FLAGS.has(a)) { console.error(`Unknown option: ${printable(a)}\n${USAGE}`); return EXIT.USAGE; }
      if (a === '--json') json = true; else if (a === '--include-tests') includeTests = true; else if (a === '--version') version = true;
      continue;
    }
    paths.push(a);
  }
  if (paths.length > 1) { console.error(`Expected one path, got ${paths.length}.\n${USAGE}`); return EXIT.USAGE; }
  if (version) { console.log(VERSION); return EXIT.OK; }
  if (paths.length && paths[0] === '') { console.error(`Empty path argument.
${USAGE}`); return EXIT.USAGE; }
  const target = paths.length ? paths[0] : '.';
  let r;
  try { r = scan(target, { includeTests }); } catch (e) { console.error(`Error: ${printable(e.message)}`); return EXIT.ERROR; }
  console.log(json ? toJson(r) : formatText(r));
  if (r.filesScanned === 0) { console.error('WARNING: no files were scanned (wrong folder?). Exit 2: nothing to scan.'); return EXIT.ERROR; }
  return r.counts.high > 0 ? EXIT.HIGH : EXIT.OK;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(new URL(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isMain()) process.exitCode = main(process.argv);
