#!/usr/bin/env node
// kinetiq-cutover-scan — static scan of a local Shopify app repo for the 2027 cutoffs:
//   * non-expiring offline access tokens (delisting 2027-01-01, Admin API 403 on 2027-04-01)
//   * ScriptTag usage (storefront injection stops 2027-03-01)
//   * missing / malformed [network_access] allowed_sources in shopify.app*.toml (deploys rejected 2026-12-08)
//   * Shopify libraries without the December 2026 ID token validation patch, and hand-written ID token checks without the admin issuer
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

export const VERSION = '0.12.0';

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
// Dependency manifests (read to see which library an app declares): the file name, or a .txt inside a `requirements/` folder.
const MANIFEST_NAME = /^(?:package\.json|composer\.json|Gemfile|Gemfile\.lock|go\.mod|pyproject\.toml|Pipfile|setup\.py|setup\.cfg|requirements[\w.-]{0,40}\.txt|[\w.-]{1,80}\.gemspec)$/;
const isManifestFile = (name, parentName) => MANIFEST_NAME.test(name) || (name.endsWith('.txt') && parentName === 'requirements');
const MANIFEST_KINDS = {
  js: /(^|\/)package\.json$/,
  php: /(^|\/)composer\.json$/,
  ruby: /(^|\/)(?:Gemfile|Gemfile\.lock|[^/]+\.gemspec)$/,
  go: /(^|\/)go\.mod$/,
  py: /(^|\/)(?:requirements[^/]*\.txt|requirements\/[^/]+\.txt|pyproject\.toml|Pipfile|setup\.py|setup\.cfg)$/,
};

// The part of a manifest that declares dependencies: a library named in a keyword, a description, a package name or an optional / extras
// section is not a dependency of the app. Falls back to the whole text when the manifest cannot be split.
// `key = [ ... ]` with the closing bracket found by counting brackets and skipping strings and `#` comments: an extra such as "uvicorn[standard]"
// holds a `]` of its own. An array that is never closed runs to the end of the text.
function bracketArray(text, re) {
  const m = re.exec(text);
  if (!m) return '';
  let i = m.index + m[0].length - 1; // the opening `[`
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") { i++; while (i < text.length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1; }
    else if (c === '#') { while (i < text.length && text[i] !== '\n') i++; }
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) { i++; break; }
  }
  return text.slice(m.index, i);
}
function dependencyText(kind, rel, text) {
  const base = path.posix.basename(rel);
  const section = (re) => { const m = re.exec(text); return m ? m[0] : ''; };
  if (kind === 'js' || kind === 'php') {
    try {
      const j = JSON.parse(text);
      const keys = kind === 'js' ? ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] : ['require', 'require-dev'];
      // the package's own name counts too (the scanned folder can be the library itself); keywords and descriptions do not
      const own = j && typeof j.name === 'string' ? [j.name] : [];
      return [...own, ...keys.flatMap((k) => (j && typeof j[k] === 'object' && j[k] ? Object.keys(j[k]) : []))].map((n) => `"${n}"`).join('\n');
    } catch { return text; }
  }
  if (kind === 'ruby') {
    if (base === 'Gemfile') return text.split('\n').filter((l) => /^\s*gem[\s(]/.test(l)).join('\n');
    if (base.endsWith('.gemspec')) return text.split('\n').filter((l) => /dependency/.test(l)).join('\n');
    return text;
  }
  if (kind === 'py') {
    if (base === 'pyproject.toml') {
      // [project] dependencies = [...] and the poetry dependency tables; [project.optional-dependencies] (extras) is another table
      const out = [];
      for (const part of text.split(/^(?=\[)/m)) {
        const head = /^\[\s*([^\]\n]+?)\s*\]/.exec(part);
        if (!head) continue;
        if (head[1] === 'project') out.push(bracketArray(part, /^dependencies\s*=\s*\[/m));
        else if (/^tool\.poetry\.(?:group\.[\w-]+\.)?(?:dev-)?dependencies$/.test(head[1]) || head[1] === 'dependency-groups') out.push(part);
      }
      return out.join('\n');
    }
    if (base === 'Pipfile') return text.split(/^(?=\[)/m).filter((p) => /^\[(?:dev-)?packages\]/.test(p)).join('\n');
    if (base === 'setup.py') return bracketArray(text, /install_requires\s*=\s*\[/);
    if (base === 'setup.cfg') return section(/install_requires\s*=[^\n]*(?:\n[ \t]+[^\n]*)*/);
    return text;
  }
  return text;
}

// Finding codes in one place: rules that depend on other rules (network access reads the ScriptTag findings)
// refer to these constants, not to string literals.
export const ID = Object.freeze({
  IDTOKEN_ISSUER_UNCHECKED: 'IDTOKEN_ISSUER_UNCHECKED',
  IDTOKEN_LIB_UNPATCHED: 'IDTOKEN_LIB_UNPATCHED',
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
  TOKEN_CLIENT_CREDENTIALS: 'TOKEN_CLIENT_CREDENTIALS',
  TOKEN_ENDPOINT_UNRESOLVED: 'TOKEN_ENDPOINT_UNRESOLVED',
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
  TOKEN_PRISMA_STORAGE_OLD: 'TOKEN_PRISMA_STORAGE_OLD',
  TOKEN_SESSION_STORAGE_OLD: 'TOKEN_SESSION_STORAGE_OLD',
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

// said by every token finding of a custom app (distribution: SingleMerchant / ShopifyAdmin)
const CUSTOM_TOKEN_RULE = 'this applies to public apps and to custom apps created on or after 2026-12-01; custom apps created before then can keep non-expiring tokens';
// appended to a token finding of a custom app, whose severity is MEDIUM (a structural verdict needs the public-app rule)
const CUSTOM_APP_WORDS = 'the app is configured as a custom app (shopifyApp() / shopifyApi() sets distribution to SingleMerchant or ShopifyAdmin, or isCustomStoreApp: true)';
const CUSTOM_NOTE = ` MEDIUM, not HIGH, because ${CUSTOM_APP_WORDS}: ${CUSTOM_TOKEN_RULE}.`;
// for a finding that is MEDIUM for every app (no public-app deadline line either)
// @shopify/shopify-app-express 8.x: shopify.ensureValidOfflineSession(shop) loads the stored offline session and refreshes an expired token (it needs the flag)
const EXPRESS_RAW_FIX = 'Load the session through `shopify.ensureValidOfflineSession(shop)` (@shopify/shopify-app-express 8.0.0 or later with `future: { expiringOfflineAccessTokens: true }`): it returns the stored offline session with a refreshed token. Do not add a second token refresher next to it.';
const ADMIN_CUSTOM_SCRIPT_FIX = 'This app is a custom app created in the Shopify admin (isCustomStoreApp / ShopifyAdmin), and such an app cannot use theme app extensions: move the script into your theme itself (kit decision guide, section 6). Delete script tags only after the replacement is active.';
const CUSTOM_APP_NOTE = ` Note: ${CUSTOM_APP_WORDS}, and ${CUSTOM_TOKEN_RULE}.`;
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
  // loadSession / findSessionsByShop (a call, not the definition of a storage method: `async loadSession(id) {`), or a Prisma query on the template's Session table (`prisma.session.findFirst(`)
  rawSessionLoad: /(?<!\b(?:async|function)[ \t]+)\b(?:loadSession|findSessionsByShop)\s*\((?![^()\n]{0,200}\)[ \t]*(?::[^{;\n]{0,60})?\{)|\.session\.find(?:First|Unique|Many)\w*\s*\(/,
  rawAccessToken: /\.accessToken\b/,
  unauthenticatedAdmin: /\bunauthenticated\.admin\s*\(/,
  onlineTokenType: /urn:shopify:params:oauth:token-type:online-access-token/,
  offlineTokenType: /urn:shopify:params:oauth:token-type:offline-access-token/,
  // expiring=<v>, expiring: <v>, "expiring" => <v>, 'expiring', '1', "expiring": {"1"}, Expiring: 1
  expiringParam: /\bexpiring['"]?\]?\s*(?:=>|[:=,])\s*\{?\s*(['"]?)([^\s,;)}\]'"&]{0,200})\1?/gi,
  refreshToken: /\brefresh_token\b|\brefreshToken\b/,
  refreshGrant: /\bgrant_type['"]?\s*(?:=>|[:=,])\s*\{?\s*['"]?refresh_token\b/,
  // a client built from a loaded session: new shopify.api.clients.Graphql({ session }) / clients.Rest({ session })
  sessionClient: /\bclients\.(?:Graphql|Rest|Storefront)\s*\(\s*\{[^}]{0,400}\bsession\b|\bnew\s+\w{0,40}(?:Graphql|Rest)(?:Client)?\s*\(\s*\{[^}]{0,400}\bsession\b/,
  // a refresh_token that is sent: a quoted key / field name (`'refresh_token': rt`, `form.Set("refresh_token", rt)`) or `refresh_token:` / `=>`; a bare `refresh_token`
  // in a destructuring of the response or a `refresh_token=` keyword of a save call is not a request key
  refreshKey: /['"]refresh_token['"]\s*(?:=>|[:=,])|\brefresh_token\s*(?:=>|:)/,
  // an authorization code that is sent: `code:` / `'code' =>` / `code=` / shorthand `{ code }`, or an appended / set field (`params.append('code', c)`, `form.Set("code", c)`, `data["code"] = c`)
  // a struct field of a typed language (`Code: code`), and the client secret under any spelling (client_secret, clientSecret, ClientSecret)
  codeFieldPascal: /\bCode\s*(?::|=)(?![=>])/,
  clientSecretWord: /\bclient[-_]?secret\b/i,
  codeKey: /['"]?\bcode['"]?\s*(?:=>|[:=])(?![=>])|[{,]\s*code\s*[,}]|\.(?:append|set|Set|add|Add|put)\s*\(\s*['"]code['"]|\[\s*['"]code['"]\s*\]\s*=(?!=)/,
  shopifyAppPkg: /['"]@shopify\/shopify-app-(remix|react-router|express)(?:\/[\w-]+)?['"]/,
  shopifyAppCall: /\bshopifyApp\s*\(/,
  // `distribution: AppDistribution.SingleMerchant` / `.ShopifyAdmin` (the enum values are 'single_merchant' / 'shopify_admin')
  customDistribution: /(?<![\w$])["']?distribution["']?[ \t\r\n]*:[ \t\r\n]*(?:AppDistribution[ \t\r\n]*\.[ \t\r\n]*(?:SingleMerchant|ShopifyAdmin)\b|["'](?:single_merchant|shopify_admin)["'])/,
  // `isCustomStoreApp: true`: shopifyApi({ isCustomStoreApp: true }), and shopifyApp({ api: { isCustomStoreApp: true } }) of @shopify/shopify-app-express (which has no `distribution` option)
  customStoreApp: /(?<![\w$])["']?isCustomStoreApp["']?[ \t\r\n]*:[ \t\r\n]*true\b/,
  expiringFlag: /\bexpiringOfflineAccessTokens\s*:\s*([\w.$]+)/,
  libTokenExchange: /\.auth\.tokenExchange\s*\(/,
  libAuthCallback: /\.auth\.callback\s*\(/,
  rubyContextSetup: /ShopifyAPI::Context\.setup\s*\(/,
  rubyFlag: /\bexpiring_offline_access_tokens\s*(?::|=>)\s*([\w.:\[\]'"]+)/,
  rubyScriptTagsConfig: /\bconfig\.script_?tags\s*=(?!\s*(?:\[\s*\]|nil\b))/,
  // laravel-shopify config: 'scripttags' => [ [ 'src' => ... ] ] (non-empty; the package creates them on every auth)
  phpScriptTagsConfig: /['"]script_?tags['"]\s*=>\s*\[(?!\s*\])/,
  // Token issued inside a dependency: we can only point at it.
  // [regex, name, hard, needsShopify, manifest, gate]: hard = the library's current source never sends `expiring` (checked December
  // 2026), so the call is a non-expiring token request. It is HIGH only when the library is also declared in a dependency manifest
  // (manifest = [kind, regex], read from package.json / composer.json / requirements ...: the declaration plus the call); a call
  // without the declaration, and the entries that only point at a library we cannot judge, are MEDIUM. Generic method names
  // (request_token, GetAccessToken, OAuth::callback) count only in a file that mentions Shopify. gate: a plain substring the file
  // must contain before the regex runs (keeps the regex off files that cannot match).
  hiddenAuthLibs: [
    [/['"]@shopify\/koa-shopify-auth['"]/, '@shopify/koa-shopify-auth (archived)', true, false, ['js', /["']@shopify\/koa-shopify-auth["']/], 'koa-shopify-auth'],
    [/\bprovider\s+:shopify\b/, 'omniauth-shopify-oauth2 (provider :shopify)', false, false, null, 'provider'],
    // the `use Shopify\Auth\OAuth;` import alone is not a call (Utils.php imports it for getOfflineSessionId); only OAuth::callback( is
    [/(?<![\w$])OAuth::callback\s*\(/, 'shopify/shopify-api (PHP) OAuth::callback', true, true, ['php', /["']shopify\/shopify-api["']/], 'OAuth::callback'],
    [/\.request_token\s*\(/, 'ShopifyAPI Python Session.request_token', true, true, ['py', /\bshopifyapi\b/i], '.request_token'],
    // Laravel Socialite provider (SocialiteProviders/Shopify): only getTokenUrl() names the endpoint; Socialite's AbstractProvider builds the
    // token request (client_id, client_secret, code, redirect_uri, grant_type) and sends no `expiring` (checked December 2026, commit
    // 10d87b8); a provider that overrides getTokenFields / sends `expiring` is not judged by this rule. Every quantifier is bounded and
    // the regex only runs on a file that contains getTokenUrl (an unbounded [^{]* here took 71 s on a 990 KB file).
    [/\bfunction[ \t]{1,20}getTokenUrl[ \t]{0,20}\([ \t]{0,20}\)[^{]{0,200}\{[^}]{0,300}admin\/oauth\/access_token/, 'SocialiteProviders Shopify provider (getTokenUrl)', true, true, ['php', /socialiteproviders\/shopify/i], 'getTokenUrl'],
    // go-shopify (a `.GetAccessToken(` call in a file that imports go-shopify) is handled by the Go rules in scan(): the label
    // comes from the import, not from the method name, which any repo can define itself.
    [/['"]osiset\/laravel-shopify['"]|['"]kyon147\/laravel-shopify['"]|(?<![\w.\/\-])shopify-app\.php\b/, 'laravel-shopify', false, false, null, null],
  ],
  // the gopkg.in/dommmel/go-shopify fork (App.AccessToken(ctx, shop, code); its source, branches master and v2, posts to
  // /admin/oauth/access_token.json without `expiring`; checked December 2026)
  goForkImport: /["'`][^"'`\n]{0,200}dommmel\/go-shopify[^"'`\n]{0,200}["'`]/,
  goForkAccessToken: /\.AccessToken\s*\(/,
  // shopify_app / ShopifyAPI Oauth / TokenExchange: the app obtains tokens through the Ruby libraries (not just a GraphQL client)
  // a constant used as code (`ShopifyApp::`, `ShopifyApp.configure`), not the same word in a string literal (`APP_NAME = "ShopifyApp"`)
  rubyAuthUse: /(?<!['"\w:])ShopifyAPI::Auth::(?:Oauth|TokenExchange)\b|(?<!['"\w:])ShopifyApp(?:::|\.)/,
  // go-shopify (bold-commerce, v5.0.0 of 2026-11-23): an import of a go-shopify path, expiring calls, the plain call
  goImport: /["'`][^"'`\n]{0,200}go-shopify[^"'`\n]{0,200}["'`]/,
  goExpiringCall: /\.(?:GetExpiringAccessToken|ExchangeIDTokenForExpiringAccessToken|MigrateToExpiringAccessToken)\s*\(/,
  goGetAccessToken: /\.GetAccessToken\s*\(/,
  // shopify-api <= 6 style (no expiring support at all): Shopify.Auth.beginAuth / validateAuthCallback
  oldApiAuth: /\bAuth\.(?:validateAuthCallback|beginAuth)\s*\(/,
  // The path tail is bounded ({1,200}) so a long line of repeated "script_tags/x" stays linear.
  restScriptTagPath: /script_tags(?:\/[^\s'"`]{1,200})?\.json|\bpath\s*:\s*['"`]script_tags\b|\/script_tags\b|\(\s*['"`]script_tags['"`]\s*[,)]/,
  restScriptTagClass: /\bnew\s+[\w.\\]{0,80}ScriptTag\s*\(|\.scriptTag\s*\.\s*(?:create|update)\s*\(|\[\s*['"]scriptTag['"]\s*\]\s*\.\s*(?:create|update)\s*\(|(?<![\w$.])scriptTag\s*\.\s*(?:create|update)\s*\(|\bresources\.ScriptTag\b|\brest(?:Resources)?\.ScriptTag\b|ShopifyAPI::ScriptTag\b|\bScriptTag::\w+|\bshopify\.ScriptTag\b|\bScriptTag\.(?:all|find|create|delete|count|save)\b|\.ScriptTag\s*\.\s*(?:Create|Update|Delete|List|Count|Get)\s*\(/,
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

// A folder that holds an unpacked copy of a Kinetiq kit: a README.md whose first line is exactly `# Kinetiq Cutover Kit <x.y.z>` next to the kit's
// own layout (a tokens/ folder with src/migrate.mjs and a scripttags/ folder). A README line alone, without that layout, does not make a
// folder a kit. Its sample extensions and tools are not the app's own code, so the folder is skipped and reported.
function isKitDir(dir, entries) {
  const has = (name, dirOnly) => entries.some((e) => e.name === name && (dirOnly ? e.isDirectory() : e.isFile()));
  if (!has('README.md') || !has('tokens', true) || !has('scripttags', true)) return false;
  try {
    const fd = fs.openSync(path.join(dir, 'README.md'), 'r');
    try {
      const buf = Buffer.alloc(200);
      const n = fs.readSync(fd, buf, 0, 200, 0);
      const first = buf.toString('utf8', 0, n).replace(/^\ufeff/, '').split(/\r?\n/, 1)[0].trim();
      return /^# Kinetiq Cutover Kit \d+\.\d+\.\d+$/.test(first) && fs.existsSync(path.join(dir, 'tokens', 'src', 'migrate.mjs'));
    } finally { fs.closeSync(fd); }
  } catch { return false; /* unreadable: not a kit */ }
}

// Folders are visited in name order (the stack gets them reversed), so the order of the file list does not depend on the file system.
function* walk(root, includeTests, onKit) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    if (dir !== root && isKitDir(dir, entries)) { onKit?.(dir); continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const parentName = path.basename(dir);
    const subdirs = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.toLowerCase().includes('node_modules') && (includeTests || !TEST_DIRS.has(e.name))) subdirs.push(full);
        continue;
      }
      if (!e.isFile() || SKIP_FILES.has(e.name)) continue;
      if (e.name === 'Gemfile.lock' || isManifestFile(e.name, parentName)) { yield full; continue; }
      if (!includeTests && TEST_FILE.test(e.name)) continue;
      if (e.name.endsWith('.d.ts')) continue; // generated type declarations
      const ext = path.extname(e.name).toLowerCase();
      const isEnv = e.name === '.env' || e.name.startsWith('.env.');
      if (!EXTS.has(ext) && !isEnv) continue;
      yield full;
    }
    for (let i = subdirs.length - 1; i >= 0; i--) stack.push(subdirs[i]);
  }
}

// Which files the byte / file budget is spent on first: 0 manifests and config (small, needed by the cross-file rules), 1 code, 2 data
// (json / yaml / csv / sql and migration folders: a repo whose data files fill the budget must not push the app code out of the scan).
const DATA_FILE = /\.(?:json|ya?ml|csv|sql)$/i;
const MIGRATION_PATH = /(^|\/)(?:migrations?|migrate)\//i;
function sizeLabel(bytes) { return bytes >= 1_000_000 ? `${Math.round(bytes / 1_000_000)} MB` : bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`; }
function readPriority(rel) {
  const base = path.posix.basename(rel);
  if (isManifestFile(base, path.posix.basename(path.posix.dirname(rel))) || base === 'Gemfile.lock' || base === 'schema.rb' || /\.prisma$/.test(base)
    || /^shopify\.(?:app(?:\.[^/]+)?|extension)\.toml$/.test(base)) return 0;
  if (DATA_FILE.test(base) || MIGRATION_PATH.test(rel)) return 2;
  return 1;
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

// Blank the given [start, end) spans, keeping newlines (offsets and line numbers stay exact).
function blankRanges(text, ranges) {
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

// TOML: a "#" starts a comment only outside strings. A string is "...", '...', """...""" or '''...''' (multi-line strings
// may contain "#" and quotes); the comment pass must therefore read the strings first, never the other way round.
function tomlCommentRanges(text) {
  const ranges = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '#') { const e = text.indexOf('\n', i); const end = e < 0 ? text.length : e; ranges.push([i, end]); i = end; continue; }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const q = text.slice(i, i + 3);
      let k = i + 3;
      while (k < text.length && !text.startsWith(q, k)) k += (q[0] === '"' && text[k] === '\\') ? 2 : 1;
      i = Math.min(text.length, k + 3);
      while (i < text.length && text[i] === q[0]) i++; // a closing run of 4-5 quotes keeps the extra quotes in the string
      continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== '\n') k += (c === '"' && text[k] === '\\') ? 2 : 1;
      i = k + 1; continue;
    }
    i++;
  }
  return ranges;
}

export function stripComments(text, rel) {
  const base = path.posix.basename(rel);
  const ext = base.startsWith('.env') ? '.env' : path.posix.extname(base).toLowerCase();
  if (ext === '.toml') return blankRanges(text, tomlCommentRanges(text));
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
  return blankRanges(text, ranges);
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
// A file in which an `expiring` word can be the Shopify token parameter: it names the token endpoint, the token-exchange URN or the
// offline token type, or it holds a client_secret (a request body whose URL comes from a helper). Whether one `expiring` is a
// request parameter is decided per hit (expiringInBody): `expiring: true` in a Stripe coupon is not.
const expiringContext = (t) => hasTokenEndpoint(t) || RE.tokenExchangeGrant.test(t) || RE.offlineTokenType.test(t)
  || /\bclient_secret\b/.test(t);
// keys that mark an OAuth request body (a bare `code` key is too common: coupons, promo codes)
const BODY_CONTEXT = /\b(?:client_id|client_secret|grant_type|subject_token)\b/;
// Does the `expiring` at idx sit in a request body (its literal / call holds other body keys, or it is a query parameter or an
// appended form field)?
function expiringInBody(text, idx) {
  if (/[?&]$/.test(text.slice(Math.max(0, idx - 1), idx))) return true;
  if (/\b(?:append|set|Set|add|Add|put)\s*\(\s*['"]$/.test(text.slice(Math.max(0, idx - 24), idx))) return true;
  // an assignment to a body key: `params[:expiring] = '1'`, `body['expiring'] = 1`, `body.expiring = 1`
  if (/^expiring['"]?\]?\s*=(?![=>])/i.test(text.slice(idx, idx + 20))) return true;
  const lit = enclosingCall(text, idx, '{', '}') || enclosingCall(text, idx, '[', ']') || enclosingCall(text, idx, '(', ')');
  return !!lit && BODY_CONTEXT.test(lit.args);
}
// Shopify refresh handling in a file: the libraries' own helpers (auth.refreshToken(, ensureOfflineTokenIsNotExpired,
// unauthenticated.admin(), generic helper names only in a file that mentions Shopify (refreshAccessToken of a Google client is not
// Shopify's), the kit's TokenManager (its import path, or a file that mentions Shopify), or a grant_type=refresh_token request that
// visibly goes to the Shopify endpoint.
const KIT_TOKEN_PATH = /['"][^'"\n]{0,200}(?:kinetiq-cutover-tokens|tokens\/src\/|token-manager)[^'"\n]{0,200}['"]/;
function refreshHandling(t) {
  if (/\bauth\.refreshToken\s*\(|\bensureOfflineTokenIsNotExpired\b|\bunauthenticated\.admin\s*\(/.test(t)) return true;
  const shopify = /shopify/i.test(t);
  if (shopify && /\brefresh_access_token\b|\b[rR]efreshAccessToken\b|::RefreshToken\b/.test(t)) return true;
  if (/\bnew\s+TokenManager\s*\(/.test(t) && (shopify || KIT_TOKEN_PATH.test(t))) return true;
  return RE.refreshGrant.test(t) && hasTokenEndpoint(t);
}

// ---- refresh-aware token managers (the kit's TokenManager) across files
// A TokenManager counts as Shopify's when its file imports it from the kit's path or mentions Shopify (a Google Drive TokenManager does
// not). `const tokens = new TokenManager(...)` (also `export const`, `this.tokens =`) declares a name; a file that imports that name from a
// module that declares it may call `tokens.getAccessToken(` and get a token that is refreshed before it is handed out.
const NEW_TOKEN_MANAGER = /(?:^|[^\w$.])(?:this\.|self\.)?([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n]{0,40})?=[ \t]*new[ \t]+TokenManager[ \t]*\(|export[ \t]+default[ \t]+new[ \t]+TokenManager[ \t]*\(/g;
function tokenManagerNames(text) {
  if (!/\bnew\s+TokenManager\s*\(/.test(text) || !(/shopify/i.test(text) || KIT_TOKEN_PATH.test(text))) return null;
  const names = new Set();
  const g = new RegExp(NEW_TOKEN_MANAGER.source, 'g');
  let m, n = 0;
  while ((m = g.exec(text)) && n++ < 50) names.add(m[1] || 'default');
  return names.size ? names : null;
}
// Relative module specifier -> a scanned file (extension and index inference; `./x.js` may be `x.ts`).
function resolveModule(fromRel, spec, relSet) {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const stem = base.replace(/\.(?:mjs|cjs|js|jsx)$/, '');
  const exts = ['.mjs', '.js', '.ts', '.mts', '.cjs', '.jsx', '.tsx'];
  for (const cand of [base, ...exts.map((e) => base + e), ...exts.map((e) => stem + e), ...exts.map((e) => base + '/index' + e)]) if (relSet.has(cand)) return cand;
  return null;
}
const ESM_IMPORT = /\bimport\s+(?:type\s+)?([^'";]{1,300}?)\s+from\s+['"]([^'"\n]{1,200})['"]/g;
const CJS_IMPORT = /\b(?:const|let|var)\s+(\{[^}]{1,300}\}|[\w$]+)\s*=\s*require\s*\(\s*['"]([^'"\n]{1,200})['"]\s*\)/g;
// Names (and `namespace.name` pairs) in this file that refer to a Shopify TokenManager: declared here or imported from a file that declares it.
function tokenManagerAware(text, rel, managerFiles, relSet) {
  const aware = new Set(managerFiles.get(rel) || []);
  if (!managerFiles.size || !/\bimport\b|\brequire\b/.test(text)) return aware;
  const take = (clause, spec) => {
    const target = resolveModule(rel, spec, relSet);
    const declared = target ? managerFiles.get(target) : null;
    if (!declared) return;
    const named = /\{([^}]*)\}/.exec(clause);
    const ns = /\*\s*as\s+([\w$]+)/.exec(clause);
    const def = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause.replace(/\{[^}]*\}/, '').replace(/\*\s*as\s+[\w$]+/, ''));
    if (named) {
      for (const part of named[1].split(',')) {
        const mm = /^\s*([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(part);
        if (mm && declared.has(mm[1])) aware.add(mm[2] || mm[1]);
      }
    }
    if (ns) for (const d of declared) aware.add(`${ns[1]}.${d}`);
    if (def && declared.has('default')) aware.add(def[1]);
  };
  let m, n = 0;
  const e = new RegExp(ESM_IMPORT.source, 'g');
  while ((m = e.exec(text)) && n++ < 100) take(m[1], m[2]);
  const c = new RegExp(CJS_IMPORT.source, 'g');
  n = 0;
  while ((m = c.exec(text)) && n++ < 100) take(m[1], m[2]);
  return aware;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A function that itself asks the library for a fresh token (or refreshes) does not hand out a stale stored one.
const REFRESHING_CALL = /\bauth\.refreshToken\s*\(|\bauth\.tokenExchange\s*\(|\bensureOfflineTokenIsNotExpired\b|\bunauthenticated\.admin\s*\(/;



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
const PRISMA_STORAGE_PKG = '@shopify/shopify-app-session-storage-prisma';
// Shopify's session-storage packages and the first version of each that stores refreshToken / refreshTokenExpires (checked with `npm pack` of every
// major, December 2026: Prisma 8.0.0; PostgreSQL, MySQL and SQLite 6.0.0, the first with `refreshToken` in dist and in their migrations).
// Fifth value: the storage major that matches each @shopify/shopify-api major (peer dependencies of the published tarballs, December 2026).
const SQL_STORAGE_MAJORS = '6.x for @shopify/shopify-api ^13, 7.x for ^14, 8.x for ^15';
const SESSION_STORAGE_PKGS = [
  [PRISMA_STORAGE_PKG, '8.0.0', ID.TOKEN_PRISMA_STORAGE_OLD, 'Prisma', '8.x for @shopify/shopify-api ^12, 9.x for ^13, 10.x for ^14, 11.x for ^15'],
  ['@shopify/shopify-app-session-storage-postgresql', '6.0.0', ID.TOKEN_SESSION_STORAGE_OLD, 'PostgreSQL', `${SQL_STORAGE_MAJORS}; 9.x also pairs with ^15`],
  ['@shopify/shopify-app-session-storage-mysql', '6.0.0', ID.TOKEN_SESSION_STORAGE_OLD, 'MySQL', SQL_STORAGE_MAJORS],
  ['@shopify/shopify-app-session-storage-sqlite', '6.0.0', ID.TOKEN_SESSION_STORAGE_OLD, 'SQLite', SQL_STORAGE_MAJORS],
];
const LIB_MINIMUMS = [
  ['@shopify/shopify-app-remix', '6.0.5', '4.1.0', ID.TOKEN_REMIX_LIB_OLD],
  ['@shopify/shopify-app-react-router', '4.0.3', '1.1.0', ID.TOKEN_REACT_ROUTER_LIB_OLD],
];

// Shopify's ID token validation patch (community.shopify.dev/t/40510, 2026-12-09, and the npm / RubyGems / PyPI / Packagist releases, checked 2026-12-14):
// the first patched version of each library. No older major got a backport.
const IDTOKEN_NPM = [
  ['@shopify/shopify-app-remix', '6.0.8'],
  ['@shopify/shopify-app-react-router', '4.0.6'],
  ['@shopify/shopify-app-express', '8.0.8'],
  ['@shopify/shopify-api', '15.1.4'],
];
const IDTOKEN_GEM = '16.4.1'; // shopify_api (shopify_app gets it through its dependency)
const IDTOKEN_PY = '1.1.1'; // shopifyapp on PyPI
const IDTOKEN_PHP = '1.1.1'; // shopify/shopify-app-php
const IDTOKEN_WHY = 'Tokens from checkout and customer account extensions are signed with the same secret as Shopify admin ID tokens, and the versions before the patch do not fully check which of them they were given: a shopper could reach admin or POS routes of the app as a merchant or staff member (Shopify, December 2026)';
// A checkout or customer account UI extension in a shopify.extension.toml. Shopify Functions also have `purchase.*` targets (`...run`): not these.
const SHOPPER_EXTENSION = /['"](?:purchase\.[\w.-]{1,100}\.render(?:-before|-after)?|purchase\.address-autocomplete\.[\w.-]{1,40}|customer-account\.[\w.-]{1,120}|Checkout::[\w:]{1,80}|checkout_ui_extension|customer_account_ui_extension)['"]/;

// A hand-written ID token check: a JWT verification (or the decodeSessionToken() of @shopify/shopify-api, which checks signature, time and audience but
// not the issuer, also in 15.1.4) in a file that never compares the issuer with the shop's `/admin`.
const JWT_VERIFY_JS = /\bjwt\s*\.\s*verify\s*\(|\bjwtVerify\s*(?:<[^>\n]{0,80}>\s*)?\(/;
const DECODE_SESSION_TOKEN = /\.\s*decodeSessionToken\s*\(/;
const JWT_VERIFY_BY_EXT = [[/\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/, JWT_VERIFY_JS], [/\.rb$/, /\bJWT\s*\.\s*decode\b/], [/\.py$/, /\bjwt\s*\.\s*decode\s*\(/], [/\.php$/, /\bJWT\s*::\s*decode\s*\(/]];
const DEST_CLAIM = /(?:\.|->)\s*dest\b(?!\s*\()|\[\s*:?['"]?dest['"]?\s*\]|\.(?:get|fetch|dig)\s*\(\s*['"]dest['"]|\{[^{}\n]{0,200}\bdest\b[^{}\n]{0,200}\}\s*=/;
const ISS_CLAIM = /(?<![A-Za-z])iss(?:uer)?(?![A-Za-z])/i;
const ADMIN_ISSUER = /\/admin(?![\w/.-])/; // `${dest}/admin`, "/admin"; not a path such as /admin/oauth
function idTokenIssuerGap(text, rel) {
  const decode = DECODE_SESSION_TOKEN.exec(text);
  let m = decode && JWT_VERIFY_BY_EXT[0][0].test(rel) ? decode : null;
  if (!m) {
    const rule = JWT_VERIFY_BY_EXT.find(([ext]) => ext.test(rel));
    m = rule ? rule[1].exec(text) : null;
    if (!m || !DEST_CLAIM.test(text) || !/shopify/i.test(text)) return null; // `dest` is the shop claim of Shopify's ID token
  }
  if (/\badminShopFromClaims\s*\(/.test(text)) return null; // the Kinetiq kit's issuer check
  const iss = ISS_CLAIM.test(text);
  if (iss && ADMIN_ISSUER.test(text)) return null;
  return { index: m.index, viaLibrary: m === decode, iss };
}

// Does this composer.json require the package (`require` / `require-dev`)? The package's own `"name"` is not a requirement. Text that is not valid JSON
// falls back to the quoted name followed by a colon (a key).
function composerRequires(text, name) {
  try {
    const j = JSON.parse(text);
    return !!j && typeof j === 'object' && (Object.hasOwn(j.require ?? {}, name) || Object.hasOwn(j['require-dev'] ?? {}, name));
  } catch { return new RegExp('["\']' + name.replace(/[/.]/g, '\\$&') + '["\']\\s*:').test(text); }
}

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

// Text of a lockfile in the project folder: a regular file inside the scanned root, size-capped, counted against the byte budget, read once. null when unusable.
function readProjectLock(absDir, realRoot, name, ctx) {
  const f = path.join(absDir, name);
  if (ctx.files.has(f)) return ctx.files.get(f);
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
  return text;
}

// Locked version of a Python package from the uv.lock or poetry.lock in the project folder (`[[package]]` tables), or null.
function pythonLockedVersion(absDir, realRoot, pkgName, ctx) {
  for (const file of ['uv.lock', 'poetry.lock']) {
    const text = readProjectLock(absDir, realRoot, file, ctx);
    const m = text ? new RegExp(`^name = "${pkgName}"\\r?\\nversion = "(\\d+\\.\\d+\\.\\d+)`, 'm').exec(text) : null;
    if (m) return { version: m[1], file };
  }
  return null;
}

// Locked version of a Composer package from the composer.lock in the project folder (parsed once). null when there is no usable lock or no such package.
function composerLockedVersion(absDir, realRoot, pkgName, ctx) {
  const f = path.join(absDir, 'composer.lock');
  const text = readProjectLock(absDir, realRoot, 'composer.lock', ctx);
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
  const t = String(v).slice(0, max * 4).replace(/[ \t\r\n\f\v]+/g, ' '); // white space collapsed: a quoted match never carries a raw line break
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// The matched text of a usage in a message: a match that stops inside a quoted string (`path: 'script_tags`) gets an ellipsis, so the quote is not left open.
function snipMatch(m) {
  const t = snip(String(m).trim());
  if (t.endsWith('…')) return t;
  return ["'", '"', '`'].some((q) => t.split(q).length % 2 === 0) ? t + '…' : t;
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
// A static write call (`ScriptTag.create(`, `.scriptTag.update(`) is a write by itself. A constructor (`new X.ScriptTag(`, `ScriptTag.new`, `ScriptTag(`)
// only builds an object: it is a write when that object is saved or filled in (see ctorIsWrite), not when it is only deleted or reloaded.
const WRITE_STATIC = /ScriptTag(?:\.|::)(?:create|save|update)\b|\.scriptTag\s*\.\s*(?:create|update)\s*\(|\[\s*['"]scriptTag['"]\s*\]\s*\.\s*(?:create|update)\s*\(/i;
const WRITE_CTOR = /ScriptTag(?:\.|::)new\b|\bnew\s+[\w.\\]{0,80}ScriptTag\s*\(|\bScriptTag\s*\(/i;
const WRITE_RECEIVER = new RegExp(WRITE_STATIC.source + '|' + WRITE_CTOR.source, 'i');
const WRITE_METHOD_KEY = /\bmethod\s*:\s*['"`](?:post|put|patch)['"`]/i;
const WRITE_METHOD_VALUE = /['"`](?:POST|PUT|PATCH)['"`]/;
const WRITE_CALLEE = /(?:\.|->|::)(?:post|put|patch)\s*$/i;
const WRITE_PAYLOAD = /\bbody\s*:|['"]?script_tag['"]?\s*(?:=>|:)/;

// End of a Prisma model body that starts at `from`: the first `}` that is not inside a string (`@default("{}")`); -1 when never closed.
function prismaModelEnd(text, from) {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { i++; while (i < text.length && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1; }
    else if (c === '}') return i;
  }
  return -1;
}
// The text after the first top-level comma of an argument list ('' when there is only one argument).
function secondArgument(args) {
  const stack = [];
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < args.length && args[i] !== c && (c === '`' || args[i] !== '\n')) i += args[i] === '\\' ? 2 : 1;
    } else if (c === '{' || c === '[' || c === '(') stack.push(c);
    else if (c === '}' || c === ']' || c === ')') stack.pop();
    else if (c === ',' && stack.length === 0) return args.slice(i + 1).trim();
  }
  return '';
}

// A name spread (`...config`, `...getConfig()`) that can add the flag to an options object: one directly in the object (depth 1) or directly in
// its `future: { ... }`. A spread deeper down (`scopes: [...BASE, "x"]`, `webhooks: { ...handlers }`, a hook body, `billing: { ...PLANS }`)
// cannot hold a top-level `future`, so it does not make the missing flag uncertain.
const NAME_SPREAD = /\.\.\.[ \t]*[A-Za-z_$][\w$.]{0,80}(?:\[[^\[\]\n]{0,60}\])*(?:\([^()\n]{0,80}\))?[ \t]*(?=[,}\r\n])/y;
// A "/" starts a regex literal (not a division) when the previous non-blank character is an operator or an opening bracket (bounded look-back).
function regexAllowedAfter(text, i) {
  let k = i - 1;
  for (let n = 0; n < 40 && k >= 0 && /\s/.test(text[k]); n++) k--;
  return k < 0 || REGEX_PREV.has(text[k]);
}
function hasOptionsSpread(argText) {
  const stack = []; // open brackets: { ch, future }
  let topSpread = -1, futSpread = false, futAt = -1; // last name spread directly in the options; a spread inside `future`; the literal `future: { ... }`
  for (let i = 0; i < argText.length; i++) {
    const c = argText[i];
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < argText.length && argText[i] !== c && (c === '`' || argText[i] !== '\n')) i += argText[i] === '\\' ? 2 : 1;
    } else if (c === '/' && regexAllowedAfter(argText, i)) {
      // a regex literal (`customShopDomains: [/^[^'"]+[.]example[.]com$/]`): its quotes do not start a string
      const r = regexLiteralEnd(argText, i);
      if (r.end >= 0) i = r.end;
    } else if (c === '{' || c === '[' || c === '(') {
      const isFuture = c === '{' && /(?:\bfuture|["']future["'])\s*:\s*$/.test(argText.slice(Math.max(0, i - 40), i));
      if (isFuture && stack.length === 1 && stack[0].ch === '{') futAt = i;
      stack.push({ ch: c, future: isFuture });
    } else if (c === '}' || c === ']' || c === ')') {
      stack.pop();
    } else if (c === '.' && argText.startsWith('...', i)) {
      const top = stack[stack.length - 1];
      const direct = stack.length === 1 && top.ch === '{' || stack.length === 2 && top.ch === '{' && top.future && stack[0].ch === '{';
      if (direct) {
        NAME_SPREAD.lastIndex = i;
        if (NAME_SPREAD.test(argText)) { if (stack.length === 1) topSpread = i; else futSpread = true; }
      }
      i += 2;
    }
  }
  if (topSpread < 0 && !futSpread) return false;
  // `{ ...base, future: { x: true } }`: a literal `future` after the last spread replaces whatever `base.future` holds (a shallow merge), so the
  // missing flag is certain unless something is spread into that `future` itself
  if (!futSpread && futAt > topSpread) return false;
  return true;
}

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
// Is this shopifyApp() / shopifyApi() call configured as a custom app? The answer is keyed on the library, because each one reads different options
// (checked with `npm pack`, December 2026): @shopify/shopify-app-remix and -react-router read only the top-level `distribution` (they set
// isCustomStoreApp from `distribution === ShopifyAdmin` themselves and ignore a given one); @shopify/shopify-app-express reads only
// `api: { isCustomStoreApp: true }` (it passes `api` to shopifyApi()); shopifyApi() reads only a top-level `isCustomStoreApp: true`.
// Counting `distribution: SingleMerchant` as custom is this scanner's own rule. `mode` is 'remix' (also react-router), 'express' or 'api'.
// Only the top-level keys of the options object count, not the same words inside a hook body, a nested option or a comment. `args` is the
// call's argument text; the first `{` opens the options object. Bounded to the text it is given.
// Returns 0 (public), 1 (custom: single merchant) or 2 (custom app created in the Shopify admin: ShopifyAdmin / isCustomStoreApp).
function callIsCustom(args, mode = 'remix') {
  const open = args.indexOf('{');
  if (open < 0 || /\S/.test(args.slice(0, open))) return 0; // not an object literal (`shopifyApp(config)`)
  let top = '', api = '';
  const stack = []; // open brackets; stack[0] is the options object
  let apiLevel = -1;
  let prev = ''; // the last character that is not white space (tells a regex literal from a division)
  for (let i = open; i < args.length; i++) {
    const c = args[i];
    if (c === '/' && args[i + 1] === '/') { const nl = args.indexOf('\n', i); if (nl < 0) break; i = nl - 1; continue; }
    if (c === '/' && args[i + 1] === '*') { const e = args.indexOf('*/', i + 2); if (e < 0) break; i = e + 1; continue; }
    let piece = c;
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < args.length && args[j] !== c) j += args[j] === '\\' ? 2 : 1;
      piece = args.slice(i, j + 1); i = j;
    } else if (c === '/' && (prev === '' || '(,=:[!&|?{};'.includes(prev))) {
      // a regex literal (`.replace(/'/g, "")`): its quotes do not open a string. Read to the closing `/` on the same line, else `/` is a plain character.
      let j = i + 1, inClass = false;
      while (j < args.length && args[j] !== '\n' && (inClass || args[j] !== '/')) {
        if (args[j] === '\\') j++; else if (args[j] === '[') inClass = true; else if (args[j] === ']') inClass = false;
        j++;
      }
      if (j < args.length && args[j] === '/') { piece = args.slice(i, j + 1); i = j; }
    } else if (c === '{' || c === '[' || c === '(') {
      // a `{` opened by the top-level `api:` key: its own keys are read as the api options
      if (c === '{' && stack.length === 1 && /(?<![\w$])["']?api["']?[ \t\r\n]*:[ \t\r\n]*$/.test(top)) apiLevel = stack.length;
      stack.push(c);
      prev = c;
      continue;
    } else if (c === '}' || c === ']' || c === ')') {
      stack.pop();
      prev = c;
      if (stack.length <= apiLevel) apiLevel = -1;
      if (!stack.length) break;
      continue;
    }
    if (!/\s/.test(c)) prev = piece[piece.length - 1];
    if (stack.length === 1) top += piece;
    else if (apiLevel >= 0 && stack.length === apiLevel + 1) api += piece;
  }
  if (mode === 'api') return RE.customStoreApp.test(top) ? 2 : 0;
  if (mode === 'express') return RE.customStoreApp.test(api) ? 2 : 0;
  const dm = RE.customDistribution.exec(top);
  return !dm ? 0 : /ShopifyAdmin|shopify_admin/.test(dm[0]) ? 2 : 1;
}
const callWrites = (call) => WRITE_METHOD_KEY.test(call.args) || WRITE_METHOD_VALUE.test(call.args)
  || WRITE_CALLEE.test(call.callee) || WRITE_PAYLOAD.test(call.args);

// Returns null when the usage is not a write, else { at, regions }: `at` is where the write happens (the call that sends it: the
// reported line is that call's line, not the line that merely names a URL), `regions` are the text ranges that hold the payload.
const callRegion = (call) => [call.open + 1, call.open + 1 + call.args.length];
// the call's own arguments, plus the object literal of a body variable passed to it (`api("POST", "/script_tags.json", tag_body)`)
function payloadRegions(text, call) {
  const out = [callRegion(call)];
  let looked = 0;
  // an argument that is a plain name (`tag_body`, `json=body`, `data: payload`, `**params`)
  for (const m of call.args.matchAll(/(?:^|[,({])[ \t\r\n]*(?:[A-Za-z_]\w{0,30}[ \t]*[=:][ \t]*)?(?:\*\*)?\$?([A-Za-z_]\w{0,40})[ \t\r\n]*(?=[,)}]|$)/g)) {
    if (looked++ >= 6) break; // bounded work per call
    const re = new RegExp('(?<![\\w$.])\\$?' + m[1] + '[ \\t]*(?::[^=\\n]{0,40})?=(?![=>])[ \\t]*', 'g');
    const before = text.slice(Math.max(0, call.open - 3000), call.open);
    let a, last = null, n = 0;
    while ((a = re.exec(before)) && n++ < 10) last = a;
    if (!last) continue;
    const at = call.open - Math.min(3000, call.open) + last.index + last[0].length;
    const open = /^[^{\[(]{0,30}([{\[(])/.exec(text.slice(at, at + 40));
    if (!open) continue;
    const lit = enclosingCall(text, at + open[0].length, open[1], open[1] === '{' ? '}' : open[1] === '[' ? ']' : ')');
    if (lit) out.push(callRegion(lit));
  }
  return out;
}
// End of the statement that continues from `from`: the end of its line, and of the next lines while a line ends with a comma or a backslash (bounded).
function statementEnd(text, from) {
  const limit = Math.min(text.length, from + 600);
  let i = from;
  for (;;) {
    let nl = text.indexOf('\n', i);
    if (nl < 0 || nl >= limit) return limit;
    if (!/[,\\(]\s*$/.test(text.slice(i, nl))) return nl;
    i = nl + 1;
  }
}
// The lines after `name = <write>` that use the assigned variable (`name.display_scope = ...`, `name->src = ...`, `name["x"] = ...`) in the same function:
// a ScriptTag object is filled in after it is created, so those lines hold its payload. Bounded.
function assignedAttrRegions(text, idx, rel) {
  const before = text.slice(lineStartNear(text, idx, 300), idx);
  // the object may be kept on the instance: `self.tag = ...` / `this.tag = ...`
  const selfAttr = /(?:^|[^\w$.])(?:self|this)\.([A-Za-z_]\w*)[ \t]*=(?![=>])[^\n]*$/.exec(before);
  const a = selfAttr || ASSIGN_BEFORE.exec(before);
  if (!a) return [];
  const name = a[1].replace(/\$/g, '\\$');
  const fb = functionBlock(text, idx, rel);
  const stop = Math.min(fb.hi, idx + 3000, text.length);
  // (`tag\n  .save()`: a method chain that Prettier moved to the next line belongs to the variable too)
  const re = new RegExp((selfAttr ? '(?<![\\w$.>])(?:self|this)\\.' : '(?<![\\w$.>])\\$?') + name + '(?:[ \\t]*|[ \\t]*\\r?\\n[ \\t]*(?=\\.))(?:\\.|->|\\[)[^\\n]*(?:\\r?\\n[ \\t]*[?:][^\\n]*){0,10}', 'g');
  const out = [];
  const body = text.slice(idx, stop);
  let m;
  while ((m = re.exec(body)) && out.length < 30) out.push([idx + m.index, idx + m.index + m[0].length]);
  return out;
}
const CTOR_SAVE_CHAIN = /^[ \t\r\n]*\)*[ \t\r\n]*(?:\?\.|\.|->|&\.)[ \t\r\n]*(?:save!?|create!?)\b/;
const CTOR_PAYLOAD = /['"]?\b(?:src|event|display_scope|displayScope)['"]?[ \t\r\n]*(?::(?!:)|=>|=)|[{,][ \t\r\n]*(?:src|event)[ \t\r\n]*[,}]/;
const CTOR_LATER_USE = /^(?:(?:self|this)\.)?[$\w]+(?:[ \t]*\r?\n[ \t]*|[ \t]*)(?:\.|->|\[['"]?)[ \t]*(?:save!?|create!?|src|event|display_scope|displayScope)\b/;
// Is a scope word the member of a list of allowed scopes rather than a payload value: inside `Literal[...]` (a type), or on the line of a constant
// collection (`VALID_SCOPES = {"ONLINE_STORE", "ORDER_STATUS"}`, `ALLOWED = ['order_status', ...]`) that names no display_scope key before it.
function isScopeConstant(text, idx) {
  const ls = lineStartNear(text, idx, 300);
  const before = text.slice(ls, idx);
  if (/\bLiteral\[[^\]\n]*$/.test(before)) return true;
  return /^[ \t]*[A-Z_][A-Z0-9_]*[ \t]*(?::[^=\n]{0,120})?=[ \t]*(?:frozenset|set|tuple|list)?[ \t]*[\[{(]/.test(before) && !/display_?scope['"]?[ \t]*(?:=>|:|=)/i.test(before);
}
function usageIsWrite(text, idx, match, rel = '') {
  // a match that starts at the call's own "(" (a path string as first argument) belongs to that call
  if (match.startsWith('(')) { idx++; match = match.slice(1); }
  const end = idx + match.length;
  const win = text.slice(Math.max(0, idx - 40), end + 30);
  if (WRITE_RECEIVER.test(win)) {
    // class style: the payload is the call's arguments (`ScriptTag.create({ ... })`), or, without parentheses (Ruby), the rest of that statement;
    // plus the attributes set later on the variable the object is assigned to (`tag = ScriptTag.new(...); tag.display_scope = ...`)
    // (the call's "(" is the last character of the match when the match is `new X.ScriptTag(` / `.scriptTag.create(`, else it follows the name)
    let open = -1;
    if (match.endsWith('(')) open = end - 1;
    else { const nx = /^[\w.!?]{0,40}[ \t]*\(/.exec(text.slice(end, end + 60)); if (nx) open = end + nx[0].length - 1; }
    const callAt = open >= 0 ? enclosingCall(text, open + 1) : null;
    const call = callAt && callAt.open === open ? callAt : null;
    const attrs = assignedAttrRegions(text, idx, rel);
    // A constructor only builds an object (`const tag = new admin.rest.resources.ScriptTag({ session }); tag.id = id; await tag.delete()`):
    // it is a write when the object is saved right away (`new X.ScriptTag({...}).save()`), built from a payload (src / event / display_scope), or
    // saved / filled in later through the variable it is assigned to. Deleting or reloading an instance is not a write.
    if (!WRITE_STATIC.test(win) && WRITE_CTOR.test(win)) {
      const after = call ? call.open + 1 + call.args.length + 1 : end;
      const tail = call ? text.slice(after, after + 100) : text.slice(after, after + 100).replace(/^(?:\.|::)new\b/, '');
      const chained = CTOR_SAVE_CHAIN.test(tail);
      const built = !!call && CTOR_PAYLOAD.test(call.args);
      const later = attrs.some(([a, b]) => CTOR_LATER_USE.test(text.slice(a, Math.min(b, a + 120))));
      if (!chained && !built && !later) return null;
    }
    const regions = call ? payloadRegions(text, call) : [[idx, statementEnd(text, end)]];
    regions.push(...attrs);
    return { at: idx, regions };
  }
  const call = enclosingCall(text, idx);
  // a string builder (`fmt.Sprintf("https://%s/.../script_tags.json", shop)`, `"...".format(shop)`, `path.join(...)`) only builds the
  // URL: the request that uses the variable it is assigned to is judged below
  // When the innermost call is not itself a write, the call around it may be: the path sits inside a URL helper that is an argument of the
  // request (`fetch(adminUrl(shop, 'script_tags.json'), { method: 'POST' })`, `axios.post(admin_url(...), ...)`, `fetch(new URL('script_tags.json', base), {...})`).
  // Up to three levels are judged.
  let outer = call;
  if (call && !callWrites(call)) {
    for (let lvl = 0; lvl < 3 && outer; lvl++) {
      const parent = enclosingCall(text, outer.open);
      if (!parent) break;
      if (callWrites(parent)) return { at: parent.open, regions: payloadRegions(text, parent) };
      outer = parent;
    }
  }
  if (call && callWrites(call)) return { at: call.open, regions: payloadRegions(text, call) };
  // A URL helper assigned to a name (`const url = adminUrl(shop, 'script_tags.json'); fetch(url, { method: 'POST' })`) is followed like a string builder.
  const helperAssigned = !!call && /(?:url|uri|path|endpoint|href)\s*$/i.test(call.callee);
  if (call && !URL_BUILDER_CALLEE.test(call.callee) && !helperAssigned) return null;
  // Not inside a call: "const url = '.../script_tags.json'" (judge the calls that use the variable later) or a
  // request object ({ path: 'script_tags', method: 'post' }).
  if (/^path\b/.test(match)) {
    const obj = enclosingCall(text, idx, '{', '}');
    if (obj && WRITE_METHOD_KEY.test(obj.args)) return { at: obj.open, regions: [callRegion(obj)] };
  }
  // The URL is assigned to a variable (`url = f"https://{shop}/.../script_tags.json"`, `$url = "..."`, `url := fmt.Sprintf("...", shop)`,
  // `const url = \`...\``): the calls that later take that variable are judged, up to the next assignment of the same name (a later
  // `url = ...` is another URL). Anchored to the assignment on this line.
  const ls = lineStartNear(text, idx, 300);
  const before = text.slice(ls, idx);
  const assigned = ASSIGN_BEFORE.exec(before);
  if (assigned) {
    const name = assigned[1].replace(/\$/g, '\\$');
    const use = new RegExp('(?<![\\w$])\\$?' + name + '(?![\\w$])', 'g');
    let after = text.slice(idx + match.length, idx + match.length + 1500);
    const reassigned = new RegExp('(?<![\\w$.])\\$?' + name + '[ \\t]*(?::=|=)(?![=>])').exec(after.slice(Math.max(0, after.indexOf('\n'))));
    if (reassigned) after = after.slice(0, Math.max(0, after.indexOf('\n')) + reassigned.index);
    let m, n = 0;
    while ((m = use.exec(after)) && n++ < 10) {
      const c = enclosingCall(text, idx + match.length + m.index);
      if (c && callWrites(c)) return { at: c.open, regions: payloadRegions(text, c) };
    }
  }
  return null;
}
// the last assignment on the line before the usage: `name =`, `$name =`, `name :=` (not `==`, `=>`)
const URL_BUILDER_CALLEE = /(?:^|[^\w$])(?:\w+\.)?(?:Sprintf|sprintf|format|Format|join|Join|concat|urljoin|urlunparse|URL|Parse|replace|String|str)\s*$/;
// (an optional `: Type` after the name is skipped: `const tag: ScriptTag = new ...`, `tag: Optional[ScriptTag] = ...`)
const ASSIGN_BEFORE =/(?:^|[^\w$.])\$?([A-Za-z_][\w$]*)(?:[ \t]*:(?!=)[ \t]*[\w$.<>\[\]| \t]{1,80})?[ \t]*(?::=|=)(?![=>])[^\n]*$/;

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

// Spans [start, end) of string literals that hold text, not code: Python / Java / Kotlin / C# / Elixir triple-quoted strings
// (docstrings, prompts), JS / Go backtick strings that span lines (minus their `${ ... }` interpolations, which are code),
// Ruby / PHP heredocs. A ScriptTag word inside one is prose. Linear: one pass, no backtracking.
const TRIPLE_QUOTE_EXTS = new Set(['.py', '.java', '.kt', '.cs', '.ex', '.exs']);
const BACKTICK_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.go']);
function multilineStringSpans(text, rel) {
  const ext = path.posix.extname(rel).toLowerCase();
  const spans = [];
  if (TRIPLE_QUOTE_EXTS.has(ext)) {
    const both = ext === '.py';
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '"' || (both && c === "'")) {
        if (text.startsWith(c.repeat(3), i)) {
          const q = c.repeat(3);
          let k = i + 3;
          while (k < text.length && !text.startsWith(q, k)) k += text[k] === '\\' ? 2 : 1;
          spans.push([i + 3, Math.min(k, text.length)]);
          i = k + 3; continue;
        }
        let k = i + 1;
        while (k < text.length && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
        i = k + 1; continue;
      }
      i++;
    }
  } else if (BACKTICK_EXTS.has(ext)) {
    const jsTemplates = ext !== '.go';
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '"' || c === "'") {
        let k = i + 1;
        while (k < text.length && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
        i = k + 1; continue;
      }
      if (c === '`') {
        const segs = [];
        let segStart = i + 1, k = i + 1, newline = false;
        while (k < text.length && text[k] !== '`') {
          if (text[k] === '\\' && jsTemplates) { k += 2; continue; }
          if (text[k] === '\n') newline = true;
          if (jsTemplates && text[k] === '$' && text[k + 1] === '{') {
            segs.push([segStart, k]);
            let depth = 1; k += 2;
            while (k < text.length && depth > 0) { if (text[k] === '{') depth++; else if (text[k] === '}') depth--; k++; }
            segStart = k; continue;
          }
          k++;
        }
        segs.push([segStart, Math.min(k, text.length)]);
        if (newline) spans.push(...segs);
        i = k + 1; continue;
      }
      i++;
    }
  } else if (ext === '.rb' || ext === '.php') {
    const head = ext === '.rb' ? /<<[~-]?(['"]?)([A-Z][A-Z0-9_]*)\1/ : /<<<[ \t]*(['"]?)([A-Za-z_]\w*)\1/;
    let pos = 0;
    while (pos < text.length) {
      let nl = text.indexOf('\n', pos);
      if (nl < 0) nl = text.length;
      const line = text.slice(pos, Math.min(nl, pos + 400));
      const m = head.exec(line);
      let next = nl + 1;
      if (m) {
        const bodyStart = nl + 1;
        let p = bodyStart;
        while (p < text.length) {
          let e = text.indexOf('\n', p);
          if (e < 0) e = text.length;
          const l = text.slice(p, Math.min(e, p + 200)).trim().replace(/[;,)]+$/, '');
          if (l === m[2]) break;
          p = e + 1;
        }
        spans.push([bodyStart, Math.min(p, text.length)]);
        next = p;
        let e2 = text.indexOf('\n', p); if (e2 < 0) e2 = text.length;
        next = e2 + 1;
      }
      pos = next;
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  return spans;
}
function inSpanList(spans, idx) {
  let lo = 0, hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (idx < spans[mid][0]) hi = mid - 1; else if (idx >= spans[mid][1]) lo = mid + 1; else return true;
  }
  return false;
}

// ScriptTag REST usages in a file (capped), each judged as write or read by its own surroundings, in file order.
// The library a class-style write goes through (decides whether it can be HIGH: only a write API of a library that the project
// declares as a dependency is unambiguous): 'node' (shopify-api-node `.scriptTag.create(`), 'ruby' (ShopifyAPI::ScriptTag), 'go' (go-shopify
// `.ScriptTag.Create(`), 'js' (@shopify/shopify-api `shopify.rest.ScriptTag` / `resources.ScriptTag`), 'py' (`shopify.ScriptTag`), 'php'
// (`Shopify\Rest\...\ScriptTag`); null when unknown. The receiver has to be qualified by the library (or the class imported from it):
// a bare `ScriptTag.create(` / `new ScriptTag(` is usually the app's own ORM model (Mongoose, ActiveRecord, Eloquent) and is judged MEDIUM.
const QUALIFIED_JS = /\b(?:rest|restResources|resources)\.ScriptTag\b/;
// File-level facts that decide the library family of a usage, computed once per file (not once per usage: a file can hold 500 of them).
// An import that renames the class (`ScriptTag as X`) does not make a bare `ScriptTag.create(` the library's.
function scriptTagFileFacts(text) {
  const facts = {};
  const lazy = (name, fn) => Object.defineProperty(facts, name, { get() { const v = fn(); Object.defineProperty(facts, name, { value: v }); return v; }, configurable: true });
  lazy('js', () => text.includes('@shopify/shopify-api/') && (
    /\{[^{}'"`;]{0,200}?\bScriptTag\b(?!\s+as\b)[^{}'"`;]{0,200}\}\s*from\s*['"]@shopify\/shopify-api\//.test(text)
    || /\bScriptTag\b(?!\s*:)[^;'"`]{0,200}=\s*require\s*\(\s*['"]@shopify\/shopify-api\//.test(text)));
  // (a parenthesised import list spans lines: `from shopify import (\n    ScriptTag,\n)`; a PHP group use: `use Shopify\Rest\Admin2024_01\{ScriptTag, Shop};`)
  lazy('py', () => /\bfrom\s+shopify(?:\.resources)?\s+import\b(?:[^\n(]{0,400}|[ \t]*\([^)]{0,300}?)\bScriptTag\b(?!\s+as\b)/.test(text));
  lazy('php', () => /\buse\s+Shopify\\Rest\\[\w\\]*\\ScriptTag\b(?!\s+as\b)|\buse\s+Shopify\\Rest\\[\w\\]*\\\{[^}]{0,200}?\bScriptTag\b(?!\s+as\b)/.test(text));
  // shopify-api-node: the file imports it, or builds the client itself (`const shopify = new Shopify({...})`)
  // `const { scriptTag } = shopify;` (a bare `scriptTag.create(` counts only with this destructuring from a Shopify client)
  lazy('scriptTagDestructured', () => { const m = /\{[^{}'"`;]{0,200}?\bscriptTag\b[^{}'"`;]{0,200}\}\s*=\s*(?:await\s+)?([\w$.]{1,80})/.exec(text); return !!m && /shopify|client|api/i.test(m[1]) && !ORM_DESTRUCTURE_SOURCE.test(m[1]); });
  lazy('prisma', () => /@prisma\/client|\bPrismaClient\b/.test(text));
  lazy('nodeImport', () => /(?:from|require\s*\(|import\s*\()\s*['"]shopify-api-node['"]/.test(text));
  lazy('nodeClients', () => { const s = new Set(); for (const m of text.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*=\s*new\s+Shopify\s*\(/g)) s.add(m[1]); return s; });
  return facts;
}
const JS_FILE = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/;
// objects whose `.accessToken` is not a stored row: the environment, a config, a request / response, a token endpoint's answer
const RAW_VALUE_ROOTS = /^(?:process|env|config|cfg|settings|options|opts|params|args|req|request|res|response|body|data|payload|json|tokenResponse|resp)$/;
// a source that is clearly an ORM / database handle is not a Shopify client even when its name holds `client` (`prismaClient`, `dbClient`, `this.knexClient`)
const ORM_DESTRUCTURE_SOURCE = /prisma|(?<![a-z])db|db(?![a-z])|database|knex|sequelize|mongo|drizzle|typeorm|(?<![A-Za-z])orm|[a-z]Orm(?![a-z])/;
const ORM_RECEIVER =/db|database|model|prisma|orm|sequelize|repo|knex|mongo|dao|entit|drizzle|^trx?$/i;
function scriptTagLibFamily(window, rel, facts) {
  if (/ShopifyAPI::ScriptTag/.test(window)) return 'ruby';
  // go-shopify takes the object (`client.ScriptTag.Create(ctx, tag)`); an Ent entity builder is `client.ScriptTag.Create().SetX(...)`
  if (/\.ScriptTag\s*\.\s*(?:Create|Update)\s*\(/.test(window)) return /\.ScriptTag\s*\.\s*(?:Create|Update)\s*\(\s*[^\s)]/.test(window) ? 'go' : null;
  const node = /(?:(?:^|[^\w$])([A-Za-z_$][\w$]*)\s*)?(?:\.\s*scriptTag|\[\s*['"]scriptTag['"]\s*\]|(?<![\w$.])scriptTag)\s*\.\s*(?:create|update)\s*\(([^)]{0,200})/.exec(window);
  if (node) {
    // `const shopify = new Shopify({...})` in this file is shopify-api-node
    if (node[1] && facts.nodeClients.has(node[1])) return 'node';
    // an ORM model named ScriptTag (`prisma.scriptTag.create({ data })`, `db.scriptTag.update({ where })`) is the app's own table: Prisma's
    // `data` / `where` arguments, or a receiver that reads like a database handle (`db`, `models`, `prisma`, `sequelize`, `repo`, `knex`)
    if (/^\s*\{[^}]*\b(?:data|where)\s*:/.test(node[2])) return null;
    if (node[1] && ORM_RECEIVER.test(node[1])) return null;
    // a receiver named like the library's client (`shopify`, `client`, `api`) is shopify-api-node, also in a file that uses Prisma
    if (node[1] && /shopify|client|api/i.test(node[1])) return 'node';
    // another or no receiver: shopify-api-node when the file imports it, the app's own model when the file uses Prisma
    return facts.prisma && !facts.nodeImport ? null : 'node';
  }
  const ext = path.posix.extname(rel).toLowerCase();
  if (/^\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|vue|svelte)$/.test(ext)) return QUALIFIED_JS.test(window) || facts.js ? 'js' : null;
  if (ext === '.py') return /\bshopify\.ScriptTag\b/.test(window) || facts.py ? 'py' : null;
  if (ext === '.php') return /new\s+Shopify\\Rest\\[\w\\]*ScriptTag\s*\(|Shopify\\Rest\\[\w\\]*ScriptTag\s*::/.test(window) || facts.php ? 'php' : null;
  return null;
}
function scriptTagRestUsages(text, rel = '', libOk = () => false) {
  const out = [];
  let proseSpans = null; // computed on the first usage only (most files have none)
  const facts = scriptTagFileFacts(text);
  for (const re of REST_REGEXES) {
    re.lastIndex = 0;
    let m, n = 0;
    while ((m = re.exec(text)) && n < 500) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      if (RE.scope.test(m[0])) continue;
      if (!proseSpans) proseSpans = multilineStringSpans(text, rel);
      if (inSpanList(proseSpans, m.index)) continue; // named in a docstring / prompt / heredoc / multi-line template: prose
      if (re === REST_REGEXES[0] && !m[0].startsWith('(') && endpointIsProse(text, m.index)) continue; // a path named in a log / error message
      if (re === REST_REGEXES[1] && m[0].startsWith('scriptTag') && !facts.scriptTagDestructured) continue; // a bare `scriptTag.create(` is not shopify-api-node's
      if (re === REST_REGEXES[1] && classUsageIsProse(text, m.index)) continue; // `ScriptTag.create` in an error message / prompt / markdown string
      const w = usageIsWrite(text, m.index, m[0], rel);
      const classStyle = !!w && WRITE_RECEIVER.test(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 30));
      const family = classStyle ? scriptTagLibFamily(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 30), rel, facts) : null;
      out.push({ index: m.index, match: m[0], writes: !!w, at: w ? w.at : m.index, regions: w ? w.regions : [],
        // HIGH only through a library write API whose library is declared (README: "ScriptTags"); an HTTP call to script_tags.json is MEDIUM
        lib: classStyle && !!family && libOk(family), classStyle });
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
// The file being judged (set by the loader: files are handled one at a time), so a helper that only gets the text can ask whether an
// offset sits in a docstring / @moduledoc / heredoc / multi-line template (spans computed once per file, on first use).
let CURRENT_FILE = { text: null, rel: '', spans: null };
function setCurrentFile(text, rel) { CURRENT_FILE = { text, rel, spans: null }; }
function inMultilineString(text, idx) {
  if (CURRENT_FILE.text !== text) return false;
  if (!CURRENT_FILE.spans) CURRENT_FILE.spans = multilineStringSpans(text, CURRENT_FILE.rel);
  return CURRENT_FILE.spans.length > 0 && inSpanList(CURRENT_FILE.spans, idx);
}
function inMultilineStringProse(text, rel, idx) {
  const spans = CURRENT_FILE.text === text ? (CURRENT_FILE.spans ??= multilineStringSpans(text, rel)) : multilineStringSpans(text, rel);
  const sp = spans.length ? spanAt(spans, idx) : null;
  return !!sp && spanIsDocumentation(text, sp, rel);
}
function endpointIsProse(text, idx) {
  if (inMultilineString(text, idx)) return true; // named in a docstring / @moduledoc / heredoc: documentation, not a request target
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
// Work is bounded per file: identifiers are indexed once (name -> positions, no indexOf over the whole file per use), every
// position that is looked at counts against one budget shared by all constants of the file, and results are memoized per name.
const CONST_USE_BUDGET = 400;
const STRING_TRANSFORMS = new Set(['replace', 'replaceAll', 'sub', 'gsub', 'format', 'concat', 'toString', 'trim', 'strip', 'rstrip',
  'lstrip', 'lower', 'upper', 'freeze', 'dup', 'to_s', 'toLowerCase', 'toUpperCase', 'slice', 'substring']);
function newUseCtx() { return { ident: null, budget: CONST_USE_BUDGET, memo: new Map(), exhausted: false }; }
function identPositions(text, ctx, name) {
  if (!ctx.ident) {
    const map = new Map();
    const re = /[A-Za-z_$][\w$]*/g;
    let m, total = 0;
    while ((m = re.exec(text)) && total++ < 300_000) {
      const arr = map.get(m[0]);
      if (!arr) map.set(m[0], [m.index]); else if (arr.length < 400) arr.push(m.index);
    }
    ctx.ident = map;
  }
  return ctx.ident.get(name) || [];
}
function constRequestUses(text, name, declIdx, depth = 0, ctx = newUseCtx()) {
  const key = `${name}\n${depth}\n${declIdx}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key);
  const out = [];
  ctx.memo.set(key, out);
  const declLine = lineStartNear(text, declIdx, 200);
  let n = 0, operands = 0;
  for (const i of identPositions(text, ctx, name)) {
    if (n >= 40) break;
    if (ctx.budget-- <= 0) { ctx.exhausted = true; break; }
    if (lineStartNear(text, i, 200) === declLine && Math.abs(i - declIdx) < 200) continue;
    if (/^[ \t]*private_constant\b/.test(text.slice(lineStartNear(text, i, 200), i))) continue; // Ruby: `private_constant :NAME` is neither a use nor a request
    n++;
    const after = /^[ \t]*\.(\w+)/.exec(text.slice(i + name.length, i + name.length + 40));
    if (isOperandUse(text, i, name.length) || (after && !STRING_TRANSFORMS.has(after[1]))) { operands++; continue; }
    const call = enclosingCall(text, i);
    if (call) { if (!LOG_CALLEE.test(call.callee)) out.push(i); else operands++; continue; }
    if (depth < 2) {
      const as = /([A-Za-z_$][\w$]*)\s*=\s*[^=\n;]*$/.exec(text.slice(Math.max(0, i - 200), i));
      if (as && as[1] !== name) out.push(...constRequestUses(text, as[1], i, depth + 1, ctx));
    }
  }
  out.operandOnly = n > 0 && operands === n; // every use only tests / compares / logs the constant: it is never sent anywhere
  return out;
}

// Can another file use this constant? JS / TS: an `export` on the declaration, `export { NAME }`, `module.exports` / `exports.NAME`; Go: a
// capitalised name; Python: a module-level name without a leading underscore; Ruby / PHP / Java / C# / Kotlin: a class or module constant
// (public unless it says private); Elixir module attributes are private.
function isExportedConst(text, rel, name, declIdx) {
  const ext = path.posix.extname(rel).toLowerCase();
  const ls = lineStartNear(text, declIdx, 200);
  const line = text.slice(ls, declIdx);
  if (/^(?:\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|vue|svelte))$/.test(ext)) {
    if (/^[ \t]*export\b/.test(line)) return true;
    const n = escapeRe(name);
    return new RegExp('\\bexport[ \\t]{0,5}\\{[^}]{0,500}\\b' + n + '\\b|\\bmodule\\.exports\\b[^\\n]{0,200}\\b' + n + '\\b|\\bexports\\.' + n + '\\b').test(text);
  }
  if (ext === '.go') return /^[A-Z]/.test(name);
  if (ext === '.py') return !name.startsWith('_') && indentLen(line) === 0;
  if (ext === '.ex' || ext === '.exs') return false;
  if (/^(?:\.(?:rb|php|java|kt|cs|rs))$/.test(ext)) return !/\bprivate\b/.test(line) && !new RegExp('private_constant[^\\n]{0,200}[:\'"]' + escapeRe(name) + '\\b').test(text);
  return false;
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
    while ((m = re.exec(args)) && n++ < 5) {
      for (const part of m[1].split(',')) {
        if (/^\s*\$?[\w$.:>-]{1,80}\s*$/.test(part)) add(part);
        // `array_merge($this->defaults(), [...])`: a call whose result is merged in cannot be read here
        else if (/^\s*\$?[\w$.:>-]{1,80}\s*\(/.test(part)) names.add(UNRESOLVED_MERGE);
      }
    }
  }
  const mg = /([\w$.:>]{1,80})\.merge!?\s*\(/g;
  n = 0;
  while ((m = mg.exec(args)) && n++ < 5) if (!/^(?:URI|Pathname|File|Path|Uri)$/.test(m[1])) add(m[1]); // `URI.merge(` joins URLs: not a body merge
  return [...names];
}
// The literal assigned to NAME that a request at siteIdx can see, read for its `expiring`:
// { kind: ok | zero | dynamic | none, index, text } (kind none: the literal is visible and has no `expiring`), or null when the
// name cannot be resolved. The assignment must be in the request's own function (the nearest one before the request) or at
// module level; a same-named literal in another function is not this request's body.
const UNRESOLVED_MERGE = '(expression)';
function resolveExpiring(text, name, siteIdx = -1, rel = '') {
  if (name === UNRESOLVED_MERGE) return null;
  const re = new RegExp('(?:^|[^\\w$.])\\$?' + name.replace(/\$/g, '\\$') + '[ \\t]*(?::[^=\\n]{0,40})?=(?![=>])[ \\t]*', 'gm');
  const indentLang = /\.(?:rb|py|ex|exs)$/.test(rel);
  const siteFn = siteIdx >= 0 ? functionBlock(text, siteIdx, rel) : null;
  let m, n = 0, best = null;
  while ((m = re.exec(text)) && n++ < 20) {
    const at = m.index + m[0].length;
    const open = /^[^{\[(]{0,30}([{\[(])/.exec(text.slice(at, at + 40));
    if (!open) continue;
    const o = at + open[0].length - 1;
    const lit = enclosingCall(text, o + 1, open[1], open[1] === '{' ? '}' : open[1] === '[' ? ']' : ')');
    if (!lit) continue;
    let rank = 0; // 2: in the request's own function and before it, 1: module level
    if (siteFn) {
      const ls = lineStartNear(text, m.index + (m[0][0] === '\n' ? 1 : 0), 300);
      const own = functionBlock(text, o, rel);
      const sameFn = own.lo === siteFn.lo && own.hi === siteFn.hi && !(own.lo === 0 && own.hi === text.length && !indentLang);
      // module level: indent 0 (Python / Ruby / Elixir), or no `def` before it (a class-level constant), or outside any function (brace languages)
      const moduleLevel = indentLang ? indentLen(text.slice(ls, ls + 80)) === 0 || own.lo === 0 : own.lo === 0 && own.hi === text.length;
      if (sameFn && m.index < siteIdx && !moduleLevel) rank = 2;
      else if (moduleLevel) rank = 1;
      else if (sameFn && m.index < siteIdx) rank = 2;
      else continue;
    } else rank = 1;
    if (best && rank < best.rank) continue;
    const hits = allExpiring(lit.args);
    const pick = hits.find((h) => h.kind === 'zero') || hits.find((h) => h.kind === 'ok') || hits[0];
    const res = pick ? { kind: pick.kind === 'bool' ? 'dynamic' : pick.kind, index: o + 1 + pick.index, text: lit.args, scope: rank === 2 ? 'function' : 'module' }
      : { kind: 'none', index: o + 1, text: lit.args, scope: rank === 2 ? 'function' : 'module' };
    best = { rank, res };
  }
  return best ? best.res : null;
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

// Is NAME assigned in the function (fb) before idx (a local variable of the request, not a parameter)?
function localVarDefined(text, fb, name, idx) {
  const seg = text.slice(fb.lo, idx);
  return new RegExp('(?:^|[^\\w$.])\\$?' + name + '[ \\t]*(?::[^=\\n]{0,40})?(?::=|=)(?![=>])').test(seg)
    || new RegExp('(?:const|let|var)[ \\t]+\\{?[^=\\n]{0,40}\\b' + name + '\\b').test(seg);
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
const MAX_CROSS_CONSTS = 30; // endpoint constants of other files followed by name per scan
// Names that read like an endpoint constant (a constant from another file is only followed by name when the name says so).
const ENDPOINT_CONST_NAME = /^(?=.{6,80}$)(?=.*(?:token|oauth|access))[A-Za-z_$][\w$]*$/i;

// What is the base of a `<base>/oauth/access_token` endpoint? Read from the file: 'shopify' (the base is defined with an /admin path or a
// myshopify host), 'foreign' (an absolute URL of another host: Facebook Graph, Google ...) or 'unknown'. The base is the identifier in
// `${BASE}/oauth/...`, `BASE + "/oauth/..."` or `"%s/oauth/..." % BASE` (`.format(BASE)`).
function baseKind(text, idx) {
  const pre = text.slice(Math.max(0, idx - 120), idx);
  let name = null;
  const before = /\$\{([A-Za-z_][\w$.]*)\}\/$|#\{([A-Za-z_][\w.@]*)\}\/$|\{([A-Za-z_][\w.]*)\}\/$|\b([A-Za-z_][\w.]*)[ \t]*\+[ \t]*['"`]\/$/.exec(pre);
  if (before) name = before[1] || before[2] || before[3] || before[4];
  if (!name) {
    const after = /^oauth\/access_token['"`]?[ \t]*(?:%[ \t]*\(?[ \t]*|\.format\([ \t]*)([A-Za-z_@][\w.@]*)/.exec(text.slice(idx, idx + 100));
    if (after) name = after[1];
  }
  if (!name) return 'unknown';
  const last = name.replace(/^@/, '').split('.').pop();
  const decl = new RegExp('(?:^|[^\\w$])(?:self\\.|this\\.|@)?' + last.replace(/\$/g, '\\$') + '[ \\t]*(?::[^=\\n]{0,40})?=(?![=>])[ \\t]*([^\\n]{0,200})', 'gm');
  let m, n = 0, kind = 'unknown';
  while ((m = decl.exec(text)) && n++ < 8) {
    const v = m[1];
    if (/\/admin\b|myshopify/i.test(v)) return 'shopify';
    const host = /^[ \t]*[rfb]?['"`]https?:\/\/([^'"`\/\s$%{#]+)/i.exec(v);
    if (host && !/shopify/i.test(host[1])) kind = 'foreign';
  }
  return kind;
}

// Endpoint constants declared in a file (`const TOKEN_PATH = '/admin/oauth/access_token'`): [{ name, index, len }].
function endpointConstDecls(text) {
  const out = [];
  if (!/oauth\/access_token/.test(text)) return out;
  for (const re of endpointRegexes(text)) {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(text)) && n++ < 50 && out.length < MAX_CONST_RESOLVE) {
      if (endpointIsProse(text, m.index)) continue;
      const d = constDeclFor(text, m.index, m[0].length);
      if (d) out.push({ name: d.name, index: m.index, len: m[0].length });
    }
  }
  return out;
}

// Token request sites of a file, as { sites, unresolved }.
//  sites: one per request (endpoint literal, same-file endpoint constant use, token-exchange URN), each with the text region
//    that belongs to it (its own call, or its own function) so one request's `expiring` never covers another request.
//  unresolved: endpoint constants declared in this file that no request in this file uses (the request is elsewhere).
// xctx.crossConsts: endpoint constants declared in other files of the app (name -> file), followed by name only.
function tokenRequestSites(text, rel = '', xctx = {}) {
  const cands = [];
  const unresolved = [];
  const useCtx = newUseCtx();
  // A URN inside a constant declaration (const X = '...', X = '...') is a name for the value, not a request.
  // Only the last ~200 characters before the match are looked at (a minified one-line file must stay linear).
  const isConstDecl = (idx) => {
    const ls = lineStartNear(text, idx, 200);
    const from = ls;
    const pre = text.slice(from, idx);
    if (/^[ \t]*@[A-Za-z_]\w*[ \t]+['"`]?$/.test(pre)) return true; // Elixir module attribute: `@token_exchange_grant "urn:..."`
    const declHead = (head, lineStart) => /\b(?:const|let|var|final|static|define)\b[^=\n]*$/.test(head) || (lineStart && /^\s*[A-Z][A-Z0-9_]*\s*[:]?$/.test(head));
    // the URN alone on its line (Prettier moved it below `const X =`): the previous non-empty line has to end with `=` / `:=` after a declaration
    if (/^[ \t]*['"`]?$/.test(pre)) {
      let e = ls - 1;
      while (e >= 0 && /\s/.test(text[e])) e--;
      if (e >= 0) {
        const pl = text.slice(lineStartNear(text, e, 200), e + 1);
        const pm = /^([^\n]*?)(?::=|=)$/.exec(pl);
        if (pm && !/[=!<>]$/.test(pm[1]) && declHead(pm[1], /^\s*[A-Z]/.test(pl))) return true;
      }
      return false;
    }
    const eq = pre.lastIndexOf('=');
    if (eq < 0 || !/^\s*['"`]?$/.test(pre.slice(eq + 1))) return false;
    const head = pre.slice(0, eq);
    return declHead(head, ls === 0 || text[ls - 1] === '\n');
  };
  // The endpoint as a JWT `aud` / *_AUDIENCE value is a name for the URL, not a request to it.
  const isAudience = (idx) => {
    const ls = lineStartNear(text, idx, 300);
    return endsWithAudience(text.slice(Math.max(ls, idx - 300), idx));
  };
  let resolved = 0;
  const collectEndpoint = (re, weak) => {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(text)) && n++ < 200) {
      const i = m.index;
      if (isAudience(i) || endpointIsProse(text, i)) continue;
      // `url.includes(TOKEN_PATH)`, `path === '/admin/oauth/access_token'`: the endpoint is tested, not requested
      if (isOperandUse(text, i, m[0].length)) continue;
      // `${GRAPH}/oauth/access_token` with GRAPH = 'https://graph.facebook.com/...' is not Shopify's; a base defined with /admin is
      const bk = weak ? baseKind(text, i) : 'shopify';
      if (bk === 'foreign') continue;
      const isWeak = weak && bk !== 'shopify';
      // `const TOKEN_PATH = '/admin/oauth/access_token'`: judged by the requests that use the constant
      const decl = resolved < MAX_CONST_RESOLVE ? constDeclFor(text, i, m[0].length) : null;
      if (decl) {
        resolved++;
        const uses = constRequestUses(text, decl.name, decl.declIdx, 0, useCtx);
        for (const u of uses) cands.push({ index: u, len: decl.name.length, weak: isWeak });
        // a constant that this file only compares or logs is not sent from here: but when it is exported, another file can send it
        // (a request in a module that imports it), so it is never "operand only": it is reported at its declaration
        if (!uses.length && (!uses.operandOnly || isExportedConst(text, rel, decl.name, i))) unresolved.push({ name: decl.name, index: i });
        continue;
      }
      cands.push({ index: i, len: m[0].length, weak: isWeak });
    }
  };
  for (const re of endpointRegexes(text)) collectEndpoint(re, re === RE.tokenEndpointRel);
  // endpoint constants of other files, used here by name (cross-file: judged at most MEDIUM, never HIGH without an explicit expiring 0)
  if (xctx.crossConsts && xctx.crossConsts.size) {
    const local = new Set(endpointConstDecls(text).map((d) => d.name));
    for (const [name, from] of xctx.crossConsts) {
      if (local.has(name) || !text.includes(name)) continue;
      for (const u of constRequestUses(text, name, -1e9, 0, useCtx)) {
        cands.push({ index: u, len: name.length, cross: { name, rel: from } });
        if (xctx.crossUsed) xctx.crossUsed.add(name);
      }
    }
  }
  const endpointCount = cands.length;
  const collectUrn = (re, skip) => {
    const g = globalOf(re);
    let m, n = 0;
    while ((m = g.exec(text)) && n++ < 200) if (!skip(m.index)) cands.push({ index: m.index, len: m[0].length, urn: true });
  };
  if (cands.length || RE.shopifyTokenType.test(text)) collectUrn(RE.tokenExchangeGrant, isConstDecl);
  // A token-exchange URN inside the body of a request call whose endpoint is already a site (`fetch(url, { body: JSON.stringify({ ...P,
  // grant_type: URN }) })`) is the same request, not a second one: it is judged with that call.
  let candList = cands;
  if (endpointCount && cands.length > endpointCount) {
    const opens = new Set();
    for (const c of cands) { if (c.urn) continue; const k = enclosingCall(text, c.index); if (k) opens.add(k.open); }
    candList = cands.filter((c) => {
      if (!c.urn) return true;
      let pos = c.index;
      for (let hop = 0; hop < 5; hop++) {
        const k = enclosingCall(text, pos);
        if (!k) return true;
        if (opens.has(k.open)) return false;
        pos = k.open;
      }
      return true;
    });
  }
  candList.sort((a, b) => a.index - b.index);
  const kept = [];
  let generics = 0;
  for (const c of candList) {
    const call = enclosingCall(text, c.index);
    // a request whose body is a params variable is a generic poster: its body keys live in the callers
    // (only when `params` is a parameter of the enclosing function, or the function is not known: a `params` variable that this
    // function builds itself is a body that can be read)
    c.generic = false;
    if (call && /(?<![:\w.])params(?![\w:])/.test(call.args)) {
      c.fb = functionBlock(text, c.index, rel);
      const ps = c.fb.lo === 0 && c.fb.hi === text.length ? null : fnParams(c.fb, text, rel);
      c.generic = !ps || ps.has('params') || !localVarDefined(text, c.fb, 'params', c.index);
    }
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
      if (!c.call && !prev.call && !ownCalls && c.index - prev.index < 700) {
        // the merged request is as weak as its weakest evidence and keeps a cross-file mark
        if (c.cross && !prev.cross) prev.cross = c.cross;
        continue;
      }
    }
    if (c.generic && ++generics > MAX_GENERIC_SITES) continue;
    kept.push(c);
  }
  const sites = kept.map((c, i) => {
    const base = { index: c.index, weak: !!c.weak, cross: c.cross || null, generic: !!c.generic };
    if (c.call) return { ...base, inline: true, merged: c.merged, lo: c.call.open + 1, hi: c.call.open + 1 + c.call.args.length };
    if (c.generic) return { ...base, inline: false, merged: [], lo: 0, hi: text.length };
    const prev = kept[i - 1], next = kept[i + 1];
    // a request built over a few lines belongs to its own function: the body of a neighbouring function that happens to
    // sit between two endpoints is not this request's body
    const fb = c.fb || functionBlock(text, c.index, rel);
    const whole = fb.lo === 0 && fb.hi === text.length;
    return { ...base, inline: false, merged: c.merged,
      // (a known function bounds the region itself, with a wide cap: comments are blanked, a long commented block must not push the
      // request body out of the region; an unknown function gets +-800 characters)
      lo: Math.max(prev ? prev.index + prev.len : 0, c.index - (whole ? 800 : 4000), whole ? 0 : fb.lo),
      hi: Math.min(next ? next.index : text.length, c.index + (whole ? 800 : 4000), whole ? text.length : fb.hi) };
  });
  return { sites, unresolved };
}

// Does the file use an access_token value (a key read / written, a variable), as opposed to naming it in a type declaration
// (`@type shop :: %{access_token: String.t()}`, `interface Tokens { access_token: string }`) or in the endpoint path?
const TYPE_LINE = /^[ \t]*(?:@(?:type|typep|opaque|spec|callback)\b|(?:export[ \t]+)?(?:declare[ \t]+)?(?:type|interface)[ \t])/;
function usesAccessTokenValue(text) {
  const g = /(?<!oauth\/)\baccess_token\b/g;
  let m, n = 0;
  while ((m = g.exec(text)) && n++ < 200) {
    const ls = lineStartNear(text, m.index, 300);
    if (!TYPE_LINE.test(text.slice(ls, ls + 80))) return true;
  }
  return false;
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
  // `mutation scriptTagCreate(...)` / `mutation scriptTagCreate {`: the operation name (the word must open the argument list or the body:
  // "mutation scriptTagCreate is blocked" in an error message is prose)
  if (kind === 'write' && /\bmutation[ \t\r\n]+$/.test(pre) && /^\w+[ \t\r\n]*[({]/.test(text.slice(idx, idx + 80))) return true;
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
  let m, n = 0, spans = null;
  while ((m = g.exec(text)) && n++ < 50) {
    if (!gqlContext(text, m.index, kind)) continue;
    // a multi-line string that is documentation (a docstring, an Elixir @moduledoc / @doc, a heredoc named like text) is prose, not an
    // operation; a string that is assigned, passed to a call or tagged (gql`...`) is a query string
    if (!spans) spans = multilineStringSpans(text, rel);
    const sp = spans.length ? spanAt(spans, m.index) : null;
    if (sp && spanIsDocumentation(text, sp, rel)) continue;
    if (sp && BACKTICK_EXTS.has(path.posix.extname(rel).toLowerCase()) && proseBefore(text.slice(Math.max(sp[0], m.index - 2000), m.index))) continue;
    return { index: m.index, match: m[0], groups: m };
  }
  return null;
}
// A GraphQL document starts with its operation. A template that has a sentence in front of the operation (`You are a migration assistant. Old
// apps ran` ...) is a prompt or a message that quotes it: a line of four or more plain words, with no braces, colons or `$`.
function proseBefore(prefix) {
  // only the text in front of the document's first GraphQL keyword or `{`: a field line inside the document (`id name email currencyCode`) is not prose
  const first = /\b(?:mutation|query|subscription)\b|\{/.exec(prefix);
  if (first) prefix = prefix.slice(0, first.index);
  for (const line of prefix.split('\n')) {
    const t = line.trim();
    if (t.startsWith('#') || /[{}():$@=]/.test(t)) continue;
    if (/^(?:[A-Za-z][A-Za-z'’-]*[,.;!?]?\s+){3,}[A-Za-z][A-Za-z'’-]*[,.;!?]?$/.test(t)) return true;
  }
  return false;
}
function spanAt(spans, idx) {
  let lo = 0, hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (idx < spans[mid][0]) hi = mid - 1; else if (idx >= spans[mid][1]) lo = mid + 1; else return spans[mid];
  }
  return null;
}
// Does the code before offset `at` (the start of a line) end where a value is expected: an open `(` `[` `{`, a `,`, an `=`, or a dict key
// (`"query":`)? A string alone on the next line is then an argument or an element, not a docstring (`def f():` and `class X:` end in a colon too,
// but not after a quote).
function opensArgument(text, at) {
  const before = text.slice(Math.max(0, at - 200), at).trimEnd();
  if (/[(\[{,=]$/.test(before)) return true;
  if (!/["']\s*:$/.test(before)) return false;
  // a dict key (`"query":`), not the end of a block header whose last word is a quoted annotation (`def f(self) -> "Response":`, `if x == "y":`)
  const last = before.slice(before.lastIndexOf('\n') + 1);
  return !/->|^\s*(?:async\s+def|def|class|if|elif|else|while|for|with|try|except|finally|match|case)\b/.test(last);
}
// Is the multi-line string span documentation? Looks at what stands before the string on its line: nothing (a bare string statement:
// a Python docstring), `@moduledoc` / `@doc` (Elixir), or, for a heredoc (the span starts on the line after its `<<~NAME` head), a
// head that is not an assignment / call argument or whose name reads like text (DOC, README, HELP, TEXT, PROMPT, USAGE, MESSAGE).
function spanIsDocumentation(text, span, rel) {
  const ext = path.posix.extname(rel).toLowerCase();
  const start = span[0];
  if (ext === '.rb' || ext === '.php') {
    const headEnd = start - 1; // the newline that ends the `<<~NAME` line
    const head = text.slice(text.lastIndexOf('\n', headEnd - 1) + 1, Math.max(0, headEnd));
    const name = /<<[~-]?<?[ \t]{0,5}['"]?([A-Za-z_]\w{0,40})/.exec(head);
    if (name && /doc|readme|help|text|prompt|usage|message|desc|example|sample/i.test(name[1])) return true;
    const lead = head.slice(0, Math.max(0, head.indexOf('<<')));
    if (/^[ \t]*$/.test(lead)) return !opensArgument(text, text.lastIndexOf('\n', headEnd - 1) + 1); // on its own line: an argument of the call above?
    if (/[=(,:\[{]|\breturn\b/.test(lead)) return false;
    // a call without parentheses (`client.query <<~GQL`) takes the heredoc as its argument; printing it or raising with it is prose
    return /(?:^|[^\w$.])(?:puts|print|p|pp|warn|raise|fail|echo|printf|logger\.\w+|log)[ \t]+$/.test(lead) || !/[\w)\]][ \t]+$/.test(lead);
  }
  const quoteStart = ext === '.py' || ext === '.java' || ext === '.kt' || ext === '.cs' || ext === '.ex' || ext === '.exs' ? start - 3 : start - 1;
  const ls = text.lastIndexOf('\n', quoteStart - 1) + 1;
  const pre = text.slice(Math.max(ls, quoteStart - 200), Math.max(ls, quoteStart));
  if (/^[ \t]*$/.test(pre)) {
    // a string alone on its line is a docstring only where the language has bare string statements (Python, Elixir) and the text
    // before it does not open an argument list or an assignment; a JS/TS template (Prettier puts the argument of `admin.graphql(` on
    // its own line) or any other string on its own line is a query string
    if (ext !== '.py' && ext !== '.ex' && ext !== '.exs') return false;
    // something follows the closing quotes on their line (`|> graphql(shop)`, `.format(x)`, `, ...`): the string is a value, not a docstring
    const closeAt = span[1] + 3;
    const eol = text.indexOf('\n', closeAt);
    const restOfLine = text.slice(closeAt, eol < 0 ? text.length : eol).trim();
    if (restOfLine !== '' || /^\s*\|>/.test(text.slice(closeAt, closeAt + 200))) return false; // (Elixir pipes the string into a call on the next line)
    return !opensArgument(text, ls);
  }
  return /@(?:module|type|)doc[ \t]*(?:~[sS])?[ \t]*$/.test(pre);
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

// The nearest folder at or above a file's folder that is in the set ('' when none): walks up the parents and remembers each folder's answer,
// so a monorepo with thousands of apps costs one step per folder, not one pass over every root per call. A loop, not recursion: a folder chain
// thousands deep must not overflow the stack. (Exported for the tests only.)
export function nearestRootIn(set) {
  const memo = new Map();
  const up = (start) => {
    const seen = [];
    let dir = start, r = '';
    while (dir !== '' && dir !== '.') {
      if (memo.has(dir)) { r = memo.get(dir); break; }
      seen.push(dir);
      if (set.has(dir)) { r = dir; break; }
      dir = path.posix.dirname(dir);
    }
    for (const d of seen) memo.set(d, r);
    return r;
  };
  return (rel) => up(path.posix.dirname(rel));
}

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
  const skippedByLimit = { files: 0, bytes: 0, capped: false, manifests: 0, code: 0, data: 0 }; // manifests / code / data: the skipped files by read priority 0 / 1 / 2
  let totalBytes = 0;
  const skippedKit = [];
  // Every candidate is listed first, then the file / byte budget is spent in priority order: manifests and config, then code, then data
  // files (json / yaml / csv / sql, migration folders). A repo with a lot of data must not push the app code out of the scan.
  const candidates = [];
  for (const f of walk(absRoot, includeTests, (d) => skippedKit.push(path.relative(absRoot, d).split(path.sep).join('/')))) {
    const rel = path.relative(absRoot, f).split(path.sep).join('/');
    let st;
    try { st = fs.lstatSync(f); } catch { continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_BYTES) { if (skippedLarge.length < MAX_LISTED) skippedLarge.push(rel); continue; }
    candidates.push({ rel, abs: f, size: st.size, prio: readPriority(rel) });
    if (candidates.length >= maxFiles + MAX_SKIP_COUNT) { skippedByLimit.capped = true; break; }
  }
  candidates.sort((a, b) => a.prio - b.prio || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const c of candidates) {
    if (entries.length >= maxFiles || totalBytes + c.size > maxTotalBytes) { skippedByLimit.files++; skippedByLimit.bytes += c.size; skippedByLimit[['manifests', 'code', 'data'][c.prio]]++; continue; }
    entries.push({ rel: c.rel, abs: c.abs });
    totalBytes += c.size;
  }

  const skippedSelf = new Set();
  const load = (e) => {
    let raw;
    try { raw = fs.readFileSync(e.abs, 'utf8'); } catch { return null; }
    if (raw.includes('\u0000')) return null;
    if (raw.charCodeAt(0) === 0xfeff) raw = ' ' + raw.slice(1); // BOM, keep offsets
    // A copy of this scanner inside the scanned repo would report its own rule definitions.
    if (path.posix.basename(e.rel) === SELF_NAME && raw.slice(0, 400).includes(SELF_HEADER)) { skippedSelf.add(e.rel); return null; }
    const text = stripComments(raw, e.rel);
    setCurrentFile(text, e.rel);
    return { rel: e.rel, raw, text, lineOf: makeLineOf(raw) };
  };

  // App roots: each directory holding a package.json / Gemfile; flags only count within their own app (see nearestRootIn).
  const roots = new Set(entries.filter((e) => /(^|\/)(package\.json|Gemfile\.lock)$/.test(e.rel))
    .map((e) => path.posix.dirname(e.rel)).map((d) => (d === '.' ? '' : d)));
  const appRootOf = nearestRootIn(roots);

  // PHP projects: each directory holding a composer.json (laravel-shopify is judged per project).
  const composerRoots = new Set(entries.filter((e) => /(^|\/)composer\.json$/.test(e.rel))
    .map((e) => path.posix.dirname(e.rel)).map((d) => (d === '.' ? '' : d)));
  const composerRootOf = nearestRootIn(composerRoots);
  const goDirs = new Set(); // folders with a Go file that imports go-shopify
  const kyonDirs = new Set(); // composer roots that require kyon147/laravel-shopify
  const installOverrideDirs = new Set(); // composer roots with a PHP class extending (or a binding over) the laravel-shopify InstallShop action
  const laravelOldFindings = new Map(); // HIGH 'below v25.2.0' finding -> its composer root (a hand-written expiring exchange may downgrade it, see after pass 2)
  const abandonedLaravelDirs = new Set(); // composer roots that require osiset/laravel-shopify (abandoned, cannot request expiring tokens)
  const laravelCfg = new Map(); // composer root -> config/shopify-app.php 'expiring_offline_tokens' value
  const laravelEnv = new Map(); // composer root -> SHOPIFY_EXPIRING_OFFLINE_TOKENS in a .env* file
  const refreshStored = new Map(); // app root -> first Shopify-related file that stores / declares a refresh token

  const findings = [];
  const add = (f) => findings.push(f);
  const extraWarnings = []; // checks that could not run (listed in the result's warnings)

  // Pass 1: cross-file facts. Keeps only the small config files that later rules need, and counters / the first
  // couple of hits per app root (never every match), so memory does not grow with the number of matches.
  const kept = [];
  const expByRoot = new Map(); // app root -> { first, other }: first non-zero `expiring` hit, and the first one in another file
  const libExpByRoot = new Map(); // app root -> first shopify-api library call with expiring: true
  const refreshRoots = new Set(); // app roots with Shopify refresh handling (see refreshHandling)
  const refreshHints = new Map(); // app root -> first refresh_token grant request whose URL is not visible (a hint, not proof)
  const crossConstsByRoot = new Map(); // app root -> Map(endpoint constant name -> declaring file)
  const crossUsed = new Set(); // endpoint constant names that a request in another file uses
  const managerFiles = new Map(); // file -> names declared as `new TokenManager(...)` (Shopify's TokenManager only)
  const relSet = new Set(entries.map((e) => e.rel));
  const declUnresolved = []; // [{ rel, line, name }] endpoint constants no request in their own file uses
  const appLibRoots = new Set(); // app roots that use a Shopify template library (shopifyApp())
  const customRoots = new Set(); // app roots whose shopifyApp() / shopifyApi() calls are ALL configured as a custom app (single merchant / created in the Shopify admin)
  const optionCalls = new Map(); // app root -> { n, custom }: the shopifyApp() calls seen in it (at most 5 per file) and how many are custom
  const apiOptionCalls = new Map(); // the same for shopifyApi() calls (an app without shopifyApp(); in an app that has one, shopifyApi() is a helper of it)
  const expressRoots = new Set(); // app roots whose shopifyApp() comes from @shopify/shopify-app-express
  const adminRoots = new Set(); // the same, and every call is a custom app created in the Shopify admin (ShopifyAdmin / isCustomStoreApp): it cannot use theme app extensions
  const noteOptionCall = (root, kind, map = optionCalls) => {
    const s = map.get(root) || { n: 0, custom: 0, admin: 0 };
    map.set(root, s);
    s.n++; if (kind) s.custom++; if (kind === 2) s.admin++;
  };
  const prismaStorageRoots = new Set(); // app roots whose code mentions PrismaSessionStorage (the declared Prisma storage package is used)
  const prismaTablesByRoot = new Map(); // app root -> Set of Prisma model names (first letter lower case) used by PrismaSessionStorage
  const lockCtx = newLockCtx(Math.max(0, maxTotalBytes - totalBytes)); // lockfiles are read once and count against the byte budget
  let filesScanned = 0;
  const flagsByRoot = new Map(); // root -> {value, rel, line}
  const rubyFlagsByRoot = new Map();
  const rubyAuthRoots = new Set(); // app roots whose Ruby code uses ShopifyAPI::Auth::Oauth / TokenExchange / ShopifyApp
  const goForkDirs = new Set(); // folders with a Go file that imports the dommmel/go-shopify fork
  // Dependency manifests (package.json, composer.json, Gemfile(.lock), go.mod, requirements*.txt, pyproject.toml ...): a library counts as
  // a dependency of a file when a manifest of that kind in the file's folder or a folder above it names it.
  const manifests = []; // { kind, dir, text }
  const declCache = new Map();
  const declared = (rel, kind, re) => {
    const dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const key = `${dir}\n${kind}\n${re.source}`;
    if (declCache.has(key)) return declCache.get(key);
    const ok = manifests.some((m) => m.kind === kind && (m.dir === '' || dir === m.dir || dir.startsWith(m.dir + '/')) && re.test(m.text));
    declCache.set(key, ok);
    return ok;
  };
  const pyIdTokenManifests = []; // Python manifests that name shopifyapp: { rel, dir, line, spec }
  for (const e of entries) {
    const f = load(e);
    if (!f) continue;
    filesScanned++;
    const gap = RAW_CODE_FILE.test(f.rel) ? idTokenIssuerGap(f.text, f.rel) : null;
    if (gap) {
      add({ id: ID.IDTOKEN_ISSUER_UNCHECKED, severity: 'medium', area: 'idtoken', file: f.rel, line: f.lineOf(gap.index),
        message: `${gap.viaLibrary ? 'decodeSessionToken() of @shopify/shopify-api checks the signature, the time claims and the audience, not the issuer (also in the patched 15.1.4)' : 'This file verifies a Shopify ID token (session token) by hand'}, and ${gap.iss ? "the file reads the issuer but no comparison with the shop's `/admin` was found (a hostname match alone is not enough)" : 'no check of the `iss` claim was found in the file'}. Tokens from checkout and customer account extensions carry a valid signature and audience too, so a shopper's token could pass on an admin route. MEDIUM: the check may live in another file, and a route that serves a checkout or customer account extension is meant to accept those tokens.`,
        fix: 'On admin-only routes accept the token only when `dest` is exactly `https://<shop>.myshopify.com` and `iss` is exactly that value followed by `/admin`; answer 401 otherwise.' });
    }
    if (MANIFEST_KINDS.py.test(f.rel)) {
      const m = /(?:^|[\s"'])shopifyapp\b[ \t]*(?:\[[^\]\n]{0,80}\])?[ \t]*["']?[ \t]*(?:=[ \t]*["'])?([^"'\n;#]{0,80})/im.exec(f.text.replace(/#[^\n]*/g, (c) => ' '.repeat(c.length)));
      const d = path.posix.dirname(f.rel);
      if (m) pyIdTokenManifests.push({ rel: f.rel, dir: d === '.' ? '' : d, line: f.lineOf(m.index + m[0].toLowerCase().indexOf('shopifyapp')), spec: m[1].trim() });
    }
    for (const [kind, mre] of Object.entries(MANIFEST_KINDS)) {
      if (!mre.test(f.rel)) continue;
      let d = path.posix.dirname(f.rel);
      if (path.posix.basename(d) === 'requirements') d = path.posix.dirname(d); // requirements/base.txt belongs to the project that holds the folder
      // comment lines of Gemfile / requirements / go.mod do not declare anything
      const t = kind === 'ruby' || kind === 'py' ? f.text.replace(/^[ \t]*#[^\n]*/gm, '') : kind === 'go' ? f.text.replace(/^[ \t]*\/\/[^\n]*/gm, '') : f.text;
      manifests.push({ kind, dir: d === '.' ? '' : d, text: dependencyText(kind, f.rel, t) });
      break;
    }
    if (CONFIG_FILE.test(f.rel) || APP_TOML.test(f.rel) || EXT_TOML.test(f.rel)) kept.push(f);
    if (path.posix.basename(f.rel) === 'Gemfile.lock') continue;
    const root = appRootOf(f.rel);
    if (/\.(?:rb|erb)$/.test(f.rel) && RE.rubyAuthUse.test(f.text)) rubyAuthRoots.add(root);
    if (f.rel.endsWith('.go') && RE.goForkImport.test(f.text)) goForkDirs.add(path.posix.dirname(f.rel));
    const slot = expByRoot.get(root);
    if ((!slot || !slot.other) && expiringContext(f.text)) {
      for (const x of allExpiring(f.text)) {
        if (x.kind === 'zero' || !expiringInBody(f.text, x.index)) continue;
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
    if (!refreshRoots.has(root) && refreshHandling(f.text)) refreshRoots.add(root);
    // a grant_type=refresh_token request whose target URL is not visible here (a helper, a config value): a hint only, never proof
    if (!refreshHints.has(root) && RE.refreshGrant.test(f.text) && !hasTokenEndpoint(f.text)) refreshHints.set(root, { rel: f.rel, line: f.lineOf(RE.refreshGrant.exec(f.text).index) });
    if (RAW_CODE_FILE.test(f.rel)) { const tm = tokenManagerNames(f.text); if (tm) managerFiles.set(f.rel, tm); }
    // endpoint constants declared here (`const TOKEN_PATH = '/admin/oauth/access_token'`), for requests in other files that use them by name
    if (RAW_CODE_FILE.test(f.rel)) {
      for (const d of endpointConstDecls(f.text)) {
        if (!ENDPOINT_CONST_NAME.test(d.name)) continue;
        const m = crossConstsByRoot.get(root) || new Map();
        if (m.size < MAX_CROSS_CONSTS && !m.has(d.name)) m.set(d.name, f.rel);
        crossConstsByRoot.set(root, m);
      }
    }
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
    if (base === 'composer.json' && composerRequires(f.text, 'osiset/laravel-shopify')) abandonedLaravelDirs.add(composerRootOf(f.rel));
    if (/(^|\/)config\/shopify-app\.php$/.test(f.rel)) {
      const km = /['"]expiring_offline_tokens['"]\s*=>\s*([^\n]*)/.exec(f.text);
      if (km) laravelCfg.set(composerRootOf(f.rel), { rel: f.rel, line: f.lineOf(km.index), value: km[1].replace(/[,\s]+$/, '') });
    }
    // a PHP class that extends the package's InstallShop action, or a container binding over it: the app replaces the package's install step
    if (f.rel.endsWith('.php') && /ShopifyApp\\{1,2}Actions\\{1,2}InstallShop/.test(f.text)) {
      const php = f.text.replace(/\\\\/g, '\\');
      const fq = String.raw`\\?[\w\\]*ShopifyApp\\Actions\\InstallShop`;
      const am = /\buse\s+[\w\\]*ShopifyApp\\Actions\\InstallShop(?:\s+as\s+(\w+))?\s*;/.exec(php);
      const names = am ? `(?:${fq}|${am[1] || 'InstallShop'})` : `(?:${fq})`;
      if (new RegExp(String.raw`\bclass\s+\w+\s+extends\s+${names}(?![\w\\])`).test(php)
        || new RegExp(String.raw`\b(?:bind|singleton|scopedIf|bindIf|extend)\s*\(\s*${names}::class`).test(php)) installOverrideDirs.add(composerRootOf(f.rel));
    }
    // .env.testing / .env.ci / .env.dusk* configure test runs, not production: they say nothing about the production setting
    if ((base === '.env' || base.startsWith('.env.')) && !/^\.env\.(?:testing|ci|dusk(?:\.[\w-]+)?|test)(?:\.|$)/i.test(base)) {
      const em = /^[ \t]*(?:export[ \t]+)?SHOPIFY_EXPIRING_OFFLINE_TOKENS[ \t]*=[ \t]*["']?([^\s"'#]*)/m.exec(f.text);
      if (em) { const k = composerRootOf(f.rel); if (!laravelEnv.has(k) || /^(?:1|true|on|yes)$/i.test(em[1])) laravelEnv.set(k, { rel: f.rel, line: f.lineOf(em.index), value: em[1] }); }
    }
    const appPkgHit = RE.shopifyAppPkg.exec(f.text);
    if (appPkgHit && RE.shopifyAppCall.test(f.text)) {
      appLibRoots.add(root);
      if (appPkgHit[1] === 'express') expressRoots.add(root);
      // a custom app (Remix / React Router: `distribution: AppDistribution.SingleMerchant` / `ShopifyAdmin`; Express: `api: { isCustomStoreApp: true }`): the
      // token deadline applies to public apps and to custom apps created on or after 2026-12-01 only, so the token findings of this app are MEDIUM.
      // Only the top-level options count, and every shopifyApp() / shopifyApi() call of the app root has to be custom (see the check after this loop).
      const dg = globalOf(RE.shopifyAppCall);
      let dm, dn = 0;
      while (RAW_CODE_FILE.test(f.rel) && (dm = dg.exec(f.text)) && dn++ < 5) {
        const dc = enclosingCall(f.text, dm.index + dm[0].length);
        noteOptionCall(root, dc ? callIsCustom(dc.args, appPkgHit[1] === 'express' ? 'express' : 'remix') : 0);
      }
    }
    if (f.text.includes('@shopify/shopify-api') && RAW_CODE_FILE.test(f.rel)) {
      const ag = /(?<![\w$.])shopifyApi\s*\(/g;
      let am, an = 0;
      while ((am = ag.exec(f.text)) && an++ < 5) {
        const ac = enclosingCall(f.text, am.index + am[0].length);
        noteOptionCall(root, ac ? callIsCustom(ac.args, 'api') : 0, apiOptionCalls);
      }
    }
    // The Prisma table that Shopify's session storage uses: `new PrismaSessionStorage(prisma, { tableName: "x" })` (default `session`); '*' when
    // the name is not a string literal
    if (f.text.includes('PrismaSessionStorage') && RAW_CODE_FILE.test(f.rel)) {
      prismaStorageRoots.add(root);
      const pg = /\bnew\s+PrismaSessionStorage\s*(?:<[^>\n]{0,80}>)?\s*\(/g;
      let pm, pn = 0;
      while ((pm = pg.exec(f.text)) && pn++ < 5) {
        const c = enclosingCall(f.text, pm.index + pm[0].length);
        // the options are the second argument: absent -> `session`; an object literal -> its tableName (a string literal names the table, anything
        // else is not known); a variable, a call or a spread -> not known
        const second = c ? secondArgument(c.args) : '';
        const tn = /\btableName\s*:\s*(?:(['"`])([\w$]{1,80})\1|[^\s,}][^,}]*)/.exec(second);
        let table;
        if (second === '') table = 'session';
        else if (!second.startsWith('{')) table = '*';
        else if (tn) table = tn[2] ? tn[2].charAt(0).toLowerCase() + tn[2].slice(1) : '*';
        else table = /(?:^|[,{])\s*(?:\.\.\.|tableName\s*[,}])/.test(second) ? '*' : 'session'; // a spread or the shorthand `{ tableName }`: not known
        const set = prismaTablesByRoot.get(root) || new Set();
        set.add(table);
        prismaTablesByRoot.set(root, set);
      }
    }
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
      return { pj, locked: true, below: cmpVer(locked.version.split('.').map(Number), fix.split('.').map(Number)) < 0,
        shown: `${snip(v)} (locked at ${locked.version} in ${locked.file})` };
    }
    return { pj, locked: false, below: libBelowFix(v, fix), shown: snip(v) };
  };

  const templateRoots = new Set();
  const flagIgnoredLibs = new Set(); // `id|package.json` already reported as HIGH (flag set, library older than the flag's first version)
  const apiAuthRoots = new Set(); // app roots that call shopify-api auth directly (tokenExchange / callback / Shopify.Auth.*)
  const rubyRoots = new Set();
  let tokenSignal = false;

  // kyon147/laravel-shopify verdict for one composer.json (see the call site): HIGH when the locked version is below
  // v25.2.0 or the opt-in config is off / absent, INFO when it is on, MEDIUM when it cannot be determined.
  const LARAVEL_FIX = [25, 2, 0];
  // Checked on GitHub, December 2026: the flag exists from v25.2.0; GHSA-vj26-42vf-4x4v (cross-store authorization bypass) is fixed in 25.2.1, 26.1.1 and 27.1.3, and the follow-up "Fix the billing return failing after the security release" is 25.2.2, 26.1.2 and 27.2.1;
  // the library's own migrator `php artisan shopify-app:migrate-expiring-offline-tokens` exists from v27.0.0 (PHP ^8.2, Laravel ^12 or ^13; it needs the flag on).
  const LARAVEL_MIGRATE = 'Stored tokens of existing installs are migrated with the command the library ships, `php artisan shopify-app:migrate-expiring-offline-tokens` (v27.0.0 and later; PHP ^8.2, Laravel ^12 or ^13, flag on). Do not run another migrator alongside it, and do not use the Kinetiq token tool for a Laravel app: the library stores the refresh token encrypted.';
  const LARAVEL_ADVISORY = 'Recommended: 25.2.2 or later on 25.x, 26.1.2 or later on 26.x, 27.2.1 or later on 27.x: 25.2.1, 26.1.1 and 27.1.3 fix security advisory GHSA-vj26-42vf-4x4v, and 25.2.2, 26.1.2 and 27.2.1 fix the billing return that failed after that security release.';
  // Below v25.2.0 the package cannot ask for expiring tokens, but an app that replaces its install step (a class extending InstallShop, a binding over it,
  // or its own code exchange that sends expiring=1) may do it itself: that is a guess about code flow, so MEDIUM, not HIGH.
  const laravelReplacesInstall = (f) => {
    f.severity = 'medium';
    f.message = f.message.replace(/^(kyon147\/laravel-shopify is below v25\.2\.0 \([^)]*\))\./, "$1, but the app seems to replace the package's install step (a class extending InstallShop, a binding over it, or its own token exchange that sends expiring=1). Check every install path requests expiring tokens; the package itself does not before v25.2.0.");
  };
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
      const fnd = { id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line,
        message: `kyon147/laravel-shopify is below v25.2.0 (${shown}). Expiring offline tokens exist from v25.2.0 (released 2026-04-28, opt-in config expiring_offline_tokens); older versions request non-expiring offline tokens.`,
        fix: `The flag expiring_offline_tokens needs kyon147/laravel-shopify 25.2.0 or later. ${LARAVEL_ADVISORY} Set SHOPIFY_EXPIRING_OFFLINE_TOKENS=true (config expiring_offline_tokens) and run the package migrations for the expiring columns. ${LARAVEL_MIGRATE}`,
        deadline: DEADLINES.tokens };
      if (installOverrideDirs.has(dir)) laravelReplacesInstall(fnd);
      else laravelOldFindings.set(fnd, dir);
      return fnd;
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
        message: `kyon147/laravel-shopify ${shown} (v25.2.0 or later) with expiring offline tokens enabled: ${where}. Stored tokens of existing installs still need migrating${lv && lv[0] < 27 ? ': the migrate command of the library (`php artisan shopify-app:migrate-expiring-offline-tokens`) exists from v27.0.0, so this version leaves them as they are' : ' (the library ships `php artisan shopify-app:migrate-expiring-offline-tokens`, v27.0.0 and later; do not run another migrator alongside it)'}${lv && cmpVer(lv, [25, 2, 1]) < 0 ? '. 25.2.0 is also below 25.2.1, which fixes security advisory GHSA-vj26-42vf-4x4v' : ''}. Make sure production has the same value.` };
    }
    if (state === 'off') {
      return { id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line,
        message: `kyon147/laravel-shopify requests non-expiring offline tokens unless expiring_offline_tokens is on (opt-in since v25.2.0, 2026-04-28): ${where}. If production sets SHOPIFY_EXPIRING_OFFLINE_TOKENS=true outside the repo, record it in .env.example and this finding goes away.`,
        fix: `Set SHOPIFY_EXPIRING_OFFLINE_TOKENS=true (config expiring_offline_tokens => true); the flag needs kyon147/laravel-shopify 25.2.0 or later. ${LARAVEL_ADVISORY} Run the package migrations. ${LARAVEL_MIGRATE}`,
        deadline: DEADLINES.tokens };
    }
    return { id: ID.TOKEN_AUTH_LIB, severity: 'medium', area: 'tokens', file: rel, line,
      message: `kyon147/laravel-shopify: whether expiring offline tokens are on cannot be determined here (${state === 'on' ? `config is on, but the installed version is not known to be v25.2.0 or later: ${shown}` : where}). Check composer.lock is at v25.2.0 or later and expiring_offline_tokens is true in production.`,
      deadline: DEADLINES.tokens };
  };

  // A root is a custom app only when EVERY shopifyApp() call in it is configured as one: a public app that also holds a custom-configured call
  // (a script, a test helper) is still a public app. An app root without shopifyApp() is judged by its shopifyApi() calls the same way; with a
  // shopifyApp() call, a shopifyApi() call is a helper of that app (a session-storage helper) and does not decide.
  for (const [root, s] of optionCalls) if (s.n > 0 && s.custom === s.n) { customRoots.add(root); if (s.admin === s.n) adminRoots.add(root); }
  for (const [root, s] of apiOptionCalls) if (!optionCalls.has(root) && s.n > 0 && s.custom === s.n) { customRoots.add(root); if (s.admin === s.n) adminRoots.add(root); }

  // Pass 2: per-file rules.
  const addOnceSeen = new Set();
  for (const entry of entries) {
    const loaded = load(entry);
    if (!loaded || path.posix.basename(loaded.rel) === 'Gemfile.lock') continue;
    const { rel, text, lineOf } = loaded;
    // ---------- Offline tokens: Shopify app template libraries ----------
    // Each shopifyApp() call site is judged with the flag of its own file when it has one, else with the app's flag from another
    // file (a shared config); a finding sits at the flag's own location only when the flag is in this file, otherwise at the call
    // site, so two calls never print the same finding at one location. (A finding is added once per id / file / line.)
    // (code files only: a shopifyApp({...}) example in a JSON / YAML data file is not the app's configuration)
    const pkg = RAW_CODE_FILE.test(rel) ? firstMatch(text, RE.shopifyAppPkg) : null;
    const calls = [];
    if (pkg) {
      const cg = globalOf(RE.shopifyAppCall);
      let cm, cn = 0;
      while ((cm = cg.exec(text)) && cn++ < 5) calls.push(cm);
    }
    const addOnce = (f) => { const k = `${f.id}|${f.file}|${f.line}`; if (!addOnceSeen.has(k)) { addOnceSeen.add(k); add(f); } }; // once per id / file / line across all files
    for (const call of calls) {
      tokenSignal = true;
      const lib = pkg.groups[1];
      const line = lineOf(call.index);
      const root = appRootOf(rel);
      templateRoots.add(root);
      // a custom app (single merchant / created in the Shopify admin): the token findings are MEDIUM with the custom-app rule, and no public-app deadline
      const custom = customRoots.has(root);
      const sev = custom ? 'medium' : 'high';
      const customNote = custom ? CUSTOM_NOTE : '';
      const dl = custom ? undefined : DEADLINES.tokens;
      const st = lib === 'express' ? libState(root, '@shopify/shopify-app-express', '8.0.0') : null;
      if (st && st.below) {
        // below 8.0.0 there is no way to ask for expiring tokens through the library
        addOnce({ id: ID.TOKEN_EXPRESS_LIB_OLD, severity: sev, area: 'tokens', file: st.pj.rel, line: st.pj.lineOf(st.pj.text.indexOf('@shopify/shopify-app-express')),
          message: `@shopify/shopify-app-express ${st.shown}. future.expiringOfflineAccessTokens exists from 8.0.0; below that the app requests non-expiring offline tokens.${customNote}`,
          fix: 'Upgrade @shopify/shopify-app-express to 8.0.8 or later (the first with Shopify\'s ID token validation patch; 8.0.0 added the `future.expiringOfflineAccessTokens` flag; from 7.0.0 the package needs Express 5 as a peer dependency, `express ^5.0.0`, so Express 4 route syntax such as "/api/*" has to change), then add `future: { expiringOfflineAccessTokens: true }` to shopifyApp() and `shopify app deploy`.',
          deadline: dl });
      } else {
        const lmin = LIB_MINIMUMS.find((x) => x[0] === `@shopify/shopify-app-${lib}`);
        let fmState = null;
        const localFlag = pickFlag(allFlags(text, RE.expiringFlag, true));
        const flag = localFlag ? { value: localFlag.value, rel, line: lineOf(localFlag.index) } : flagsByRoot.get(root);
        const shared = !!flag && flag.rel !== rel; // the flag lives in another file: report at this call site
        const at = shared ? { file: rel, line } : flag ? { file: flag.rel, line: flag.line } : null;
        const note = shared ? ` (the flag is set in ${flag.rel}:${flag.line}, not in this file; make sure this call receives it)` : '';
        if (!flag) {
          // The options may reach the call through a variable (`shopifyApp(config)`, an imported config), a spread (`{ ...config }`,
          // `future: { ...FLAGS }`) or a `future` variable: following those is code flow, so the verdict is MEDIUM, not HIGH. A conditional spread
          // (`...(cond ? { a } : {})`, the template's customShopDomains) is not a name that can hold the flag.
          const argCall = enclosingCall(text, call.index + call[0].length);
          const argText = argCall ? argCall.args : '';
          const viaVar = /\bfuture\s*(?:,|\}|:\s*(?![{\s]))/.exec(text)
            || (argCall && argText.trim() !== '' && !/^\s*\{/.test(argText) ?{ index: call.index } : null)
            || (argCall && hasOptionsSpread(argText) ? { index: call.index } : null);
          if (viaVar) {
            addOnce({ id: ID.TOKEN_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: rel, line: lineOf(viaVar.index),
              message: `shopifyApp() gets its options from a variable, an imported config or a spread, and no future.expiringOfflineAccessTokens flag was found in an object named future. Make sure it is true in production.`,
              deadline: DEADLINES.tokens });
          } else {
            addOnce({ id: ID.TOKEN_FLAG_MISSING, severity: sev, area: 'tokens', file: rel, line,
              message: `shopifyApp() from @shopify/shopify-app-${lib} without future.expiringOfflineAccessTokens: true. The app still requests non-expiring offline tokens.${customNote}`,
              fix: 'Add `future: { expiringOfflineAccessTokens: true }` to shopifyApp(), then `shopify app deploy`. Existing tokens are not migrated by this alone.',
              deadline: dl });
          }
        } else if (flag.value === 'false') {
          addOnce({ id: ID.TOKEN_FLAG_FALSE, severity: sev, area: 'tokens', file: at.file, line: at.line,
            message: `future.expiringOfflineAccessTokens is set to false${note}. The app requests non-expiring offline tokens.${customNote}`,
            fix: 'Set it to true, then `shopify app deploy`.', deadline: dl });
        } else if (flag.value !== 'true') {
          addOnce({ id: ID.TOKEN_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: at.file, line: at.line,
            message: `future.expiringOfflineAccessTokens is set from \`${snip(flag.value)}\`${note}. Make sure it evaluates to true in production.`,
            deadline: DEADLINES.tokens });
        } else if (lmin && (fmState = libState(root, lmin[0], lmin[2])) && fmState.below) {
          // the flag is set, but the library declared or locked here is older than the first version that has it: it is ignored, the tokens stay non-expiring
          flagIgnoredLibs.add(`${lmin[3]}|${fmState.pj.rel}`);
          addOnce({ id: lmin[3], severity: sev, area: 'tokens', file: fmState.pj.rel, line: fmState.pj.lineOf(fmState.pj.text.indexOf(lmin[0])),
            message: `${lmin[0]} ${fmState.shown} is older than ${lmin[2]}, the first version with future.expiringOfflineAccessTokens. The flag set in ${flag.rel}:${flag.line} is ignored there, so the app still requests non-expiring offline tokens.${customNote}`,
            fix: `Upgrade ${lmin[0]} to ${lmin[1]} or later (${lmin[2]} is the first version with the flag, ${lmin[1]} the minimum the kit uses).`,
            deadline: dl });
        } else {
          addOnce({ id: ID.TOKEN_FLAG_OK, severity: 'info', area: 'tokens', file: at.file, line: at.line,
            message: `future.expiringOfflineAccessTokens: true found${note}. New tokens will be expiring; tokens already stored for existing installs may still be non-expiring until they are exchanged or re-acquired.` });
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
      // the options may come through a double splat (`Context.setup(**OPTS)`) or a variable (`Context.setup(opts)`): following those is code flow
      const setupCall = !rf ? enclosingCall(text, rc.index + rc.match.length) : null;
      const setupArgs = setupCall ? setupCall.args.trim() : '';
      const viaVariable = setupArgs !== '' && (/(?:^|,)\s*\*\*/.test(setupArgs) || !/^(?:\{|\w+\s*:(?!:)|["']\w+["']\s*(?:=>|:(?!:))|:\w+\s*=>)/.test(setupArgs));
      if (viaVariable) {
        add({ id: ID.TOKEN_RUBY_FLAG_DYNAMIC, severity: 'medium', area: 'tokens', file: rel, line: lineOf(rc.index),
          message: 'ShopifyAPI::Context.setup gets its options through a double splat or a variable, and no expiring_offline_access_tokens was found in this app. Make sure it is true in production.',
          deadline: DEADLINES.tokens });
      } else if (!rf || rf.value === 'false') {
        // HIGH only when the same app obtains tokens through the Ruby libraries (ShopifyAPI::Auth::Oauth / TokenExchange, shopify_app).
        // Context.setup alone also configures a plain GraphQL / REST client (an app with its own OAuth, chatwoot): then it says nothing about tokens.
        const viaLib = rubyAuthRoots.has(appRootOf(rel)) || declared(rel, 'ruby', /\bshopify_app\b/);
        add({ id: rf ? ID.TOKEN_RUBY_FLAG_FALSE : ID.TOKEN_RUBY_FLAG_MISSING, severity: viaLib ? 'high' : 'medium', area: 'tokens',
          file: rf ? rf.rel : rel, line: rf ? rf.line : lineOf(rc.index),
          message: viaLib
            ? `ShopifyAPI::Context.setup ${rf ? 'sets expiring_offline_access_tokens: false' : 'without expiring_offline_access_tokens'}. The app requests non-expiring offline tokens.`
            : `ShopifyAPI::Context.setup ${rf ? 'sets expiring_offline_access_tokens: false' : 'without expiring_offline_access_tokens'}, but this app does not obtain tokens through ShopifyAPI::Auth::Oauth, ShopifyAPI::Auth::TokenExchange or shopify_app (Context.setup also configures a plain API client), so the flag may not matter here. If the app requests offline tokens through the library, add it; if it requests them itself, check that request by hand.`,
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
    // the framework config only counts in the file the framework reads: config/*.rb (shopify_app's initializer), config/shopify-app.php (laravel-shopify);
    // a 'script_tags' => [...] array in a controller or a view is just data
    const rst = (rel.endsWith('.rb') ? firstMatch(text, RE.rubyScriptTagsConfig) : null)
      || (/(^|\/)config\/shopify-app\.php$/.test(rel) ? firstMatch(text, RE.phpScriptTagsConfig) : null);
    if (rst) {
      // HIGH only when the framework that acts on this config is declared as a dependency (shopify_app in the Gemfile; laravel-shopify in composer.json)
      const rubyCfg = rel.endsWith('.php') ? false : true;
      const declaredFw = rubyCfg ? declared(rel, 'ruby', /\bshopify_app\b/) : declared(rel, 'php', /laravel-shopify/);
      add({ id: ID.SCRIPTTAG_RUBY_CONFIG, severity: declaredFw ? 'high' : 'medium', area: 'scripttags', file: rel, line: lineOf(rst.index),
        message: `App framework script tags config is set (shopify_app config.script_tags, laravel-shopify 'scripttags'): the package (re)creates these script tags after each install / auth. Storefront injection stops on 2027-03-01, and creating script tags has been blocked since 2026-10-01.${declaredFw ? '' : ` ${rubyCfg ? 'shopify_app' : 'laravel-shopify'} is not declared in a dependency manifest (${rubyCfg ? 'Gemfile / Gemfile.lock' : 'composer.json'}) of this folder or above, so the scanner cannot tell that a package acts on this config: check it by hand.`}`,
        fix: 'Move the script to a theme app extension app embed block, then remove the script tags config.',
        deadline: DEADLINES.scripttags_storefront });
    }

    // ---------- Offline tokens: hand-rolled OAuth / token exchange ----------
    // One verdict per request site, judged from the request's own call / lines; one finding per kind per file.
    // HIGH only when the scanner is certain from what it can see: an explicit expiring of 0/false, or a request whose body is
    // visible (its own call, or one same-function variable / merge that resolves fully) and holds an authorization code /
    // subject_token with the client_secret (or the token-exchange grant) and no `expiring`. Everything else that touches the
    // endpoint (a URL builder, a constant of another file, a generic poster, an unresolved merge) is MEDIUM and says what could not
    // be determined.
    let okAt = null, okViaLib = false; // an expiring=1 request in this file (line), for the "refresh token not stored" check
    const siteInfo = tokenRequestSites(text, rel, { crossConsts: crossConstsByRoot.get(appRootOf(rel)), crossUsed });
    const sites = siteInfo.sites;
    for (const u of siteInfo.unresolved) declUnresolved.push({ rel, line: lineOf(u.index), name: u.name });
    if (sites.length) {
      tokenSignal = true;
      const expAll = allExpiring(text);
      const slot = expByRoot.get(appRootOf(rel));
      const elsewhereHit = slot ? (slot.first.rel !== rel ? slot.first : slot.other) : null;
      const requests = []; // [{ kind, site, exp, ... }]
      let clientCredentialsAt = 0;
      for (const site of sites) {
        const region = text.slice(site.lo, site.hi);
        if (RE.clientCredentials.test(region)) { clientCredentialsAt = clientCredentialsAt || lineOf(site.index); continue; } // app-only tokens: not offline tokens (reported as INFO)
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
        let kind, exp = null, merged = false, resolved = false, pkce = false, why = null, certain = false;
        // a body merged from another object (`{**X}`, Object.assign, .merge, array_merge) or a body variable (`const body = { ...X, code }`):
        // each merged name is resolved to its literal in this request's own function (or at module level)
        const mergedNames_ = zero || ok || other ? [] : site.inline ? (site.merged || []) : site.generic ? [] : mergedNames(region);
        const mergedRes = mergedNames_.map((n) => resolveExpiring(text, n, site.index, rel));
        const mergedZero = mergedRes.find((h) => h && h.kind === 'zero');
        const mergedOk = mergedRes.find((h) => h && h.kind === 'ok');
        const mergedDyn = mergedRes.find((h) => h && h.kind === 'dynamic');
        const mergedTexts = mergedRes.filter(Boolean).map((h) => h.text).join('\n');
        const readsAssociatedUser = () => {
          // an online PKCE flow: the request carries a code_verifier AND the same function uses associated_user (only online
          // tokens come with a user). A mere check of it (`if (data.associated_user) log(...)`) proves nothing: an offline callback can
          // read it too.
          const fb = functionBlock(text, site.index, rel);
          const fn = text.slice(fb.lo, fb.hi);
          if (!/\bcode_verifier\b/.test(region + fn)) return false;
          const g = /\bassociated_user\b/g;
          let m, n = 0;
          while ((m = g.exec(fn)) && n++ < 20) {
            const ls = lineStartNear(fn, m.index, 300);
            const le = fn.indexOf('\n', m.index);
            const line = fn.slice(ls, le < 0 ? fn.length : le);
            if (!/^\s*(?:\}\s*)?(?:else\s+)?(?:if|unless|elsif|elif|while)\b|\b(?:log\w*|console|print\w*|warn|debug|logger)\b[.(]/.test(line)) return true;
          }
          return false;
        };
        const hasRefresh = (RE.refreshGrant.test(region) || RE.refreshKey.test(region)) && !RE.codeKey.test(region) && !RE.tokenExchangeGrant.test(region);
        if (RE.onlineTokenType.test(region) && !RE.offlineTokenType.test(region) && !local.length) kind = 'online';
        else if (zero) { kind = 'zero'; exp = zero; certain = site.inline || expiringInBody(text, site.lo + zero.index); }
        else if (ok) { kind = 'ok'; exp = ok; }
        else if (other) { kind = 'uncertain'; exp = other; }
        else if (hasRefresh) kind = 'refresh';
        else if (mergedZero) { kind = 'zero'; exp = { ...mergedZero, index: mergedZero.index - site.lo }; }
        else if (mergedNames_.length && mergedRes.some((h) => !h)) { kind = 'uncertain'; merged = true; }
        else if (mergedDyn) { kind = 'uncertain'; exp = { ...mergedDyn, raw: '', cond: false, index: mergedDyn.index - site.lo }; }
        else if (mergedOk) { kind = 'ok'; exp = { ...mergedOk, index: mergedOk.index - site.lo }; resolved = true; }
        else if (mergedRes.some((h) => h && h.scope === 'module')) { kind = 'uncertain'; merged = 'module'; } // visible, but a shared object that may be extended elsewhere
        else if (readsAssociatedUser()) { kind = 'online'; pkce = true; }
        else if (elsewhereHit && elsewhereHit.kind !== 'zero' && !site.inline && !site.cross) kind = 'elsewhere';
        else {
          // no `expiring` in this request: HIGH only when the request is fully visible and carries the authorization code
          const ev = region + '\n' + mergedTexts;
          const sees = (RE.codeKey.test(ev) || /\bsubject_token\b/.test(ev)) && /\bclient_secret\b/.test(ev) || RE.tokenExchangeGrant.test(ev);
          why = site.cross ? 'cross' : site.generic ? 'generic' : site.weak ? 'weak' : !sees ? 'unseen' : null;
          kind = why ? 'unresolved' : 'none';
        }
        requests.push({ kind, site, exp, merged, resolved, pkce, why, certain });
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
        const dedupe = r.kind === 'unresolved' ? `unresolved:${r.why}` : r.kind === 'zero' && !r.certain ? 'zero?' : r.kind;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const line = lineOf(r.site.index);
        const expLine = r.exp ? lineOf(r.site.lo + r.exp.index) : line;
        if (r.kind === 'online') {
          add({ id: ID.TOKEN_ONLINE_ONLY, severity: 'info', area: 'tokens', file: rel, line,
            message: r.pkce
              ? 'This token request uses associated_user from the response in the same function: an online-token flow (PKCE), not an offline one; the offline-token deadline does not apply to it.'
              : 'Token exchange for online access tokens only; the offline-token deadline does not apply to this request.' });
        } else if (r.kind === 'zero' && r.certain) {
          add({ id: ID.TOKEN_EXPIRING_ZERO, severity: 'high', area: 'tokens', file: rel, line: expLine,
            message: 'Token request sets expiring to 0/false: this requests a non-expiring offline token.',
            fix: 'Send expiring=1.', deadline: DEADLINES.tokens });
        } else if (r.kind === 'zero') {
          // an `expiring` of 0 / false that the scanner reached through a merged object or found near the request without proof that
          // it is in the request body: following code flow, so MEDIUM
          add({ id: ID.TOKEN_EXPIRING_UNCERTAIN, severity: 'medium', area: 'tokens', file: rel, line: expLine,
            message: 'An `expiring` of 0 / false is set for this token request through a merged object or next to the request, but the scanner could not show that it sits in the request body (it does not follow code flow). If it is sent, this requests a non-expiring offline token. Check by hand.',
            fix: 'Send expiring=1.', deadline: DEADLINES.tokens });
        } else if (r.kind === 'ok') {
          if (!okAt) okAt = expLine;
          add({ id: ID.TOKEN_EXPIRING_OK, severity: 'info', area: 'tokens', file: rel, line: expLine,
            message: 'Token request sends expiring=1.' });
        } else if (r.kind === 'uncertain') {
          const e = r.exp;
          add({ id: ID.TOKEN_EXPIRING_UNCERTAIN, severity: 'medium', area: 'tokens', file: rel, line: e ? expLine : line,
            message: r.merged === 'module'
              ? 'Token request whose body is merged from a module-level object that has no `expiring` key. Such a shared object can be extended elsewhere or at runtime, so this scanner does not call it a certain non-expiring request (only a body variable in the same function is). Verify the merged object sends expiring=1.'
              : r.merged
              ? 'Token request whose body is merged from another object (a spread, Object.assign, merge or array_merge, or a call whose result is merged in) that this scanner could not resolve to an `expiring` value in this request\'s function or at module level. Verify the merged object sends expiring=1.'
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
        } else if (r.kind === 'unresolved') {
          const reason = {
            cross: `The request reaches the token endpoint through the constant ${r.site.cross && r.site.cross.name} declared in ${r.site.cross && r.site.cross.rel} (another file). A constant followed across files by name is not proof that it is Shopify's endpoint, and no \`expiring\` is visible in this request.`,
            generic: 'The request body is a parameter or a params variable filled in by the callers (a generic poster), so what it sends cannot be read here.',
            weak: 'The endpoint is spelled as "<base>/oauth/access_token" and is read as Shopify\'s only because the file also names an /admin base; the base URL is not visible, so this may be another vendor\'s OAuth endpoint.',
            unseen: 'The token endpoint is named here (as a URL builder, a variable, a property or a config value), but no authorization code or subject_token together with the client_secret is visible in the same request, so what is sent (an authorization-code exchange? a refresh? an app-only token? a request made from another file?) cannot be told.',
          }[r.why];
          add({ id: ID.TOKEN_ENDPOINT_UNRESOLVED, severity: 'medium', area: 'tokens', file: rel, line,
            message: `${reason} Not judged: check by hand that the request that uses this endpoint sends expiring=1.`,
            deadline: DEADLINES.tokens });
        } else {
          // MEDIUM, never HIGH: whether a hand-written request sends `expiring` depends on code flow (a wrapper, a helper, a merged default, the
          // caller), which this scanner does not follow. Only a literal `expiring` of 0 / false is a structural verdict (TOKEN_EXPIRING_ZERO).
          add({ id: ID.TOKEN_NO_EXPIRING_PARAM, severity: 'medium', area: 'tokens', file: rel, line,
            message: 'Request to /admin/oauth/access_token (or token exchange) whose body is visible here (an authorization code or subject_token with the client_secret) has no `expiring` parameter. Shopify defaults expiring to 0, so this probably requests a non-expiring offline token. It is MEDIUM because the scanner does not follow code flow (a wrapper, a helper or a merged default may add `expiring` elsewhere): check by hand.',
            fix: 'Add expiring=1 to the token request and store refresh_token + expires_in. Migrate stored tokens with a token exchange (subject_token_type=urn:shopify:params:oauth:token-type:offline-access-token, expiring=1).',
            deadline: DEADLINES.tokens });
        }
      }
      if (clientCredentialsAt) {
        add({ id: ID.TOKEN_CLIENT_CREDENTIALS, severity: 'info', area: 'tokens', file: rel, line: clientCredentialsAt,
          message: 'App-only token request (grant_type=client_credentials) seen. It returns a short-lived token for your own store, not an offline access token, so the offline-token deadline does not apply to it; it was not judged further.' });
      }
    }
    // An explicit expiring of 0 / false in a request body that holds an authorization code or subject_token with the client_secret
    // is a non-expiring token request whatever the URL looks like (`'expiring' => 0` sent to OAuthFlow::ACCESS_TOKEN_POST_PATH).
    if (/\bexpiring\b/i.test(text)) {
      const reported = new Set(findings.filter((f) => f.id === ID.TOKEN_EXPIRING_ZERO && f.file === rel).map((f) => f.line));
      let zeroChecks = 0; // bounded work: a file full of `expiring: 0` words stays linear
      for (const x of allExpiring(text)) {
        if (x.kind !== 'zero' || x.cond) continue;
        if (zeroChecks++ >= 40) break;
        const lit = [enclosingCall(text, x.index, '{', '}'), enclosingCall(text, x.index, '[', ']'), enclosingCall(text, x.index, '(', ')')]
          .filter(Boolean).sort((a, b) => b.open - a.open)[0];
        const body = lit ? lit.args : text.slice(Math.max(0, x.index - 300), x.index + 300);
        // field names of typed languages count too: a Go / C# struct literal `Payload{ ClientSecret: s, Code: code, Expiring: 0 }`
        const sees = (RE.codeKey.test(body) || RE.codeFieldPascal.test(body) || /\bsubject_?token\b/i.test(body)) && RE.clientSecretWord.test(body) || (RE.tokenExchangeGrant.test(body) && RE.clientSecretWord.test(body));
        const line = lineOf(x.index);
        if (!sees || reported.has(line)) continue;
        reported.add(line);
        tokenSignal = true;
        // the request judgement above may have noted the same `expiring: 0` as "not shown to be in the body": this rule shows it is
        for (let i = findings.length - 1; i >= 0; i--) if (findings[i].id === ID.TOKEN_EXPIRING_UNCERTAIN && findings[i].file === rel && findings[i].line === line) findings.splice(i, 1);
        add({ id: ID.TOKEN_EXPIRING_ZERO, severity: 'high', area: 'tokens', file: rel, line,
          message: 'A request body sets expiring to 0/false next to an authorization code / subject_token and the client_secret: this requests a non-expiring offline token (the endpoint URL is not visible here, for example a constant of another class).',
          fix: 'Send expiring=1.', deadline: DEADLINES.tokens });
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
            // MEDIUM: no `expiring: true` is visible in the call, but the options may be built elsewhere (a spread, a helper); a library
            // version that cannot send it at all is the HIGH TOKEN_API_LIB_OLD below
            id = ID.TOKEN_LIB_CALL; severity = 'medium';
            message = st.isExchange
              ? `Direct ${name} call requests an offline token and no \`expiring: true\` is visible in the call. The shopify-api library sends expiring=0 unless it is set, so this probably stores a non-expiring offline token. MEDIUM: the options may be built elsewhere (a spread, a helper), which this scanner does not follow. Check by hand.`
              : `Direct ${name} call and no \`expiring: true\` is visible in it. The shopify-api library sends expiring=0 unless it is set, so an offline token obtained here is probably non-expiring (an online-token flow is not affected). MEDIUM: the options may be built elsewhere, which this scanner does not follow. Check by hand.`;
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
      : usesAccessTokenValue(text) && !RE.refreshToken.test(text))) {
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
    // the gopkg.in/dommmel/go-shopify fork: App.AccessToken(ctx, shop, code) posts to /admin/oauth/access_token.json without `expiring`
    // (its master and v2 branches, checked December 2026). The call needs the fork's import (here or in a sibling file of the package).
    if (rel.endsWith('.go') && (RE.goForkImport.test(text) || goForkDirs.has(path.posix.dirname(rel)))) {
      const gf = firstMatch(text, RE.goForkAccessToken);
      if (gf) {
        tokenSignal = true;
        add({ id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line: lineOf(gf.index),
          message: 'Offline tokens are issued inside the dommmel/go-shopify fork (App.AccessToken, imported here): its source (branches master and v2, checked December 2026) posts to /admin/oauth/access_token.json without `expiring`, so the token it returns is non-expiring.',
          fix: 'Use bold-commerce/go-shopify v5.0.0 or later (GetExpiringAccessToken, ExchangeIDTokenForExpiringAccessToken), or request the token yourself with expiring=1, store the refresh token and refresh before expiry.',
          deadline: DEADLINES.tokens });
      }
    }
    // kyon147/laravel-shopify: expiring offline tokens exist from v25.2.0 (2026-04-28) behind the opt-in config key
    // `expiring_offline_tokens` (config/shopify-app.php: `(bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false)`, default off).
    if (path.posix.basename(rel) === 'composer.json' && kyonDirs.has(composerRootOf(rel))) {
      const lv = laravelVerdict(rel, text, loaded);
      if (lv) { tokenSignal = true; add(lv); }
    }
    // osiset/laravel-shopify: the last release is v17.3.2 (2022-11-10), the package is marked abandoned on Packagist, and its OAuth goes through
    // its own Shopify API client (basic-shopify-api), which posts client_id, client_secret and code only: it can never request an expiring token. Any declaration is HIGH.
    if (path.posix.basename(rel) === 'composer.json' && abandonedLaravelDirs.has(composerRootOf(rel)) && !kyonDirs.has(composerRootOf(rel))) {
      const om = /["']osiset\/laravel-shopify["']\s*:/.exec(text) || /["']osiset\/laravel-shopify["']/.exec(text);
      tokenSignal = true;
      add({ id: ID.TOKEN_AUTH_LIB, severity: 'high', area: 'tokens', file: rel, line: lineOf(om.index),
        message: 'osiset/laravel-shopify is declared: abandoned at v17.3.2; never requests expiring tokens; move to kyon147/laravel-shopify >= 25.2.0 with expiring_offline_tokens on.',
        fix: 'Move to kyon147/laravel-shopify (the flag `expiring_offline_tokens` needs 25.2.0 or later; 25.2.2 or later on 25.x includes the fix for security advisory GHSA-vj26-42vf-4x4v and the billing follow-up) and set `expiring_offline_tokens` to true in config/shopify-app.php (SHOPIFY_EXPIRING_OFFLINE_TOKENS=true). Migrate stored tokens with the command the library ships, `php artisan shopify-app:migrate-expiring-offline-tokens` (v27.0.0 and later; PHP ^8.2, Laravel ^12 or ^13); do not run another migrator alongside it.',
        deadline: DEADLINES.tokens });
    }
    for (const [re, name, hard, needsShopify, manifest, gate] of RE.hiddenAuthLibs) {
      if (name === 'laravel-shopify' && (kyonDirs.has(composerRootOf(rel)) || abandonedLaravelDirs.has(composerRootOf(rel)))) continue; // judged by the dedicated rules above
      if (gate && !text.includes(gate)) continue; // the regex cannot match without this substring: do not run it on the file
      if (name !== 'laravel-shopify' && MANIFEST_NAME.test(path.posix.basename(rel))) continue; // a manifest that declares the library is not a call to it
      let m = firstMatch(text, re);
      // `use Shopify\Auth\OAuth as ShopifyOAuth;` ... `ShopifyOAuth::callback(`: the alias is the same call
      if (!m && name.startsWith('shopify/shopify-api (PHP)')) {
        const alias = /\buse\s+\\?Shopify\\Auth\\OAuth\s+as\s+(\w{1,60})\s*;/.exec(text);
        if (alias) m = firstMatch(text, new RegExp('(?<![\\w$])' + alias[1] + '::callback\\s*\\('));
      }
      if (!m) continue;
      if (needsShopify && !/shopify/i.test(text)) continue; // generic method name (request_token, GetAccessToken ...)
      if (name.startsWith('SocialiteProviders') && /\bgetTokenFields\b|\bexpiring\b/.test(text)) continue;
      tokenSignal = true;
      if (hard) {
        // HIGH needs the dependency declaration (manifest) as well as the call; the call alone could be a same-named method of something else
        const dep = !manifest || declared(rel, manifest[0], manifest[1]);
        add({ id: ID.TOKEN_AUTH_LIB, severity: dep ? 'high' : 'medium', area: 'tokens', file: rel, line: lineOf(m.index),
          message: `Offline tokens are issued inside ${name}: this library's current source does not request expiring offline tokens (checked December 2026), so the token it returns is non-expiring.${dep ? '' : ' MEDIUM: the library is not declared in a dependency manifest of this folder or above (package.json, composer.json, requirements, pyproject), so the scanner cannot tell that this call belongs to it. Check by hand.'}`,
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
      // HIGH with the dependency declaration (@shopify/shopify-api in a package.json of this folder or above) plus the call
      const depOld = declared(rel, 'js', /["']@shopify\/shopify-api["']/);
      add({ id: ID.TOKEN_LIB_CALL, severity: depOld ? 'high' : 'medium', area: 'tokens', file: rel, line: lineOf(oldAuth.index),
        message: `${oldAuth.match.replace(/\s*\($/, '()')} is the @shopify/shopify-api 5/6 style (Shopify.Auth.*). That API cannot request expiring offline tokens (expiring support starts with @shopify/shopify-api 12.2.0), so the token it returns is non-expiring.${depOld ? '' : ' MEDIUM: @shopify/shopify-api is not declared in a package.json of this folder or above, so the scanner cannot tell which library this call belongs to. Check by hand.'}`,
        fix: 'Upgrade @shopify/shopify-api to 12.2.0 or later and pass `expiring: true` to shopify.auth.callback / tokenExchange, then store the refresh token and expiry from the session.',
        deadline: DEADLINES.tokens });
    }

    // ---------- Raw stored tokens used in app code ----------
    if (RAW_CODE_FILE.test(rel)) {
      // A function that gets its token from a refresh-aware `getAccessToken(` is not "raw": the manager refreshes before it hands the
      // token out. That needs an object that is a Shopify TokenManager: declared in this file, or imported from a file that declares
      // it (see tokenManagerAware). A `.getAccessToken(` on anything else is not assumed to refresh. A function that itself calls
      // unauthenticated.admin( / auth.refreshToken( / auth.tokenExchange( is exempt too. Per function, not per file.
      const aware = tokenManagerAware(text, rel, managerFiles, relSet);
      const awareRe = aware.size ? new RegExp('(?<![\\w$])(?:' + [...aware].map(escapeRe).join('|') + ')\\.getAccessToken\\s*\\(') : null;
      const awareFn = (b) => { const code = text.slice(b.lo, b.hi); return REFRESHING_CALL.test(code) || !!(awareRe && awareRe.test(code)); };
      let unresolvedGetAccess = false;
      const noteGetAccess = (b) => { if (/\.getAccessToken\s*\(/.test(text.slice(b.lo, b.hi))) unresolvedGetAccess = true; };
      let hdr = firstMatch(text, RE.rawTokenHeader);
      if (hdr) {
        hdr = null;
        const hg = globalOf(RE.rawTokenHeader);
        let hm, hn = 0;
        while ((hm = hg.exec(text)) && hn++ < 30) {
          const b = functionBlock(text, hm.index, rel);
          // a header whose value is the token this code just received from the OAuth response (`const accessToken = res.data.access_token`) is a fresh token
          const hv = /^['"`][ \t]*[:,][ \t]*([A-Za-z_$][\w$]*)[ \t]*[,}\r\n]/.exec(text.slice(hm.index + hm[0].length - 1, hm.index + hm[0].length + 80));
          if (hv && new RegExp('(?:const|let|var)[ \\t]+' + hv[1].replace(/\$/g, '\\$') + '[ \\t]*=[ \\t]*(?:await[ \\t]+)?(?:[\\w$.]{0,80}\\.data\\.|(?:[\\w$]*(?:[Rr]esponse|[Rr]esp)|res|data|json|body|result|payload)\\.)access_token\\b').test(text.slice(Math.max(0, hm.index - 1500), hm.index))) continue;
          if (!awareFn(b)) { noteGetAccess(b); if (!hdr) hdr = { index: hm.index, match: hm[0] }; }
        }
      }
      const sessLoad = firstMatch(text, RE.rawSessionLoad);
      // The stored session is used raw when, in a function that does not refresh, either a client is built from it
      // (clients.Graphql({ session })) or its .accessToken is read.
      let usesAccessToken = false;
      if (sessLoad) {
        const unauth = (i) => awareFn(functionBlock(text, i, rel));
        const loads = [];
        const lg = globalOf(RE.rawSessionLoad);
        let lm, ln = 0;
        while ((lm = lg.exec(text)) && ln++ < 30) loads.push(lm.index);
        for (const li of loads) {
          const b = functionBlock(text, li, rel);
          const code = text.slice(b.lo, b.hi);
          if (RE.sessionClient.test(code) && !awareFn(b)) { usesAccessToken = true; noteGetAccess(b); break; }
        }
        if (!usesAccessToken) {
          const ag = globalOf(RE.rawAccessToken);
          let am, an = 0;
          while ((am = ag.exec(text)) && an++ < 50) if (!unauth(am.index)) { usesAccessToken = true; noteGetAccess(functionBlock(text, am.index, rel)); break; }
        }
      }
      if (hdr || usesAccessToken) {
        const at = hdr && !usesAccessToken ? hdr : sessLoad || hdr;
        add({ id: ID.TOKEN_RAW_SESSION_USE, severity: 'medium', area: 'tokens', file: rel, line: lineOf(at.index),
          message: `${usesAccessToken ? 'A stored session is loaded (loadSession / findSessionsByShop) and used directly (its .accessToken, or a client built from it)' : 'A raw X-Shopify-Access-Token header is built here'}. An expiring offline token works for about one hour and then answers 401, so jobs or webhooks that use a stored token without refreshing it break after the migration.${unresolvedGetAccess ? ' A `.getAccessToken(` call is made in the same function, but its object is not a TokenManager this scanner could resolve (declared in this file, or imported from a file that declares it): verify the token comes from a refresh-aware source.' : ''}`,
          fix: expressRoots.has(appRootOf(rel)) ? EXPRESS_RAW_FIX : 'Get the Admin API client through unauthenticated.admin(shop) (the library refreshes the token), or through a token manager that refreshes with the stored refresh_token before expiry.',
          deadline: DEADLINES.tokens });
      } else if (JS_FILE.test(rel) && text.includes('Session') && /shopify/i.test(text)) {
        // JavaScript / TypeScript: a Session built from a stored token (`new Session({ shop, accessToken: row.access_token })`) outside the library's
        // storage, in a function that does not refresh. The value has to be read from something (a row, a record, a model), not a literal or the
        // environment. (Judged by the call's own arguments; a token handed over in another variable is not followed.)
        const sg = /(?<![\w$])new[ \t]+(?:[\w$]+\.)*Session[ \t]*\(/g;
        let sm, sn = 0, found = null;
        while (!found && (sm = sg.exec(text)) && sn++ < 30) {
          const c = enclosingCall(text, sm.index + sm[0].length);
          if (!c || c.open !== sm.index + sm[0].length - 1) continue;
          const ak = /(?<![\w$])accessToken[ \t\r\n]*:[ \t\r\n]*(?:await[ \t]+)?([A-Za-z_$][\w$]*)((?:\??\.[\w$]+|\[[^\[\]\n]{1,40}\])+)[ \t]*(?:,|\}|\r?\n|$)/.exec(c.args);
          if (!ak || RAW_VALUE_ROOTS.test(ak[1])) continue;
          if (!/(?:\.|\?\.|\[['"])(?:access_?token|token|shopify_?token|offline_?token|admin_?token)(?:['"]\])?$/i.test(ak[2])) continue;
          const fb = functionBlock(text, sm.index, rel);
          if (awareFn(fb)) continue;
          // the `loadSession` / `findSessionsByShop` method of the app's own SessionStorage implementation builds the session the library then uses (and
          // refreshes): that is the storage interface, not a job that uses a stored token raw
          if (/\b(?:loadSession|findSessionsByShop)[ \t]*(?::[ \t]*(?:async[ \t]*)?(?:function[ \t]*)?)?\([^()]{0,200}\)[^{}]{0,60}$/.test(text.slice(Math.max(0, fb.lo - 300), fb.lo))) continue;
          found = sm;
        }
        if (found) {
          add({ id: ID.TOKEN_RAW_SESSION_USE, severity: 'medium', area: 'tokens', file: rel, line: lineOf(found.index),
            message: 'A Session is built from a stored token (`new Session({ ..., accessToken: <value read from a stored row> })`) outside the library\'s session storage, in a function that does not refresh it. An expiring offline token works for about one hour and then answers 401, so jobs that use the stored token without refreshing it break after the migration. The scanner follows only the call\'s own arguments, not a token passed in another variable.',
            fix: expressRoots.has(appRootOf(rel)) ? EXPRESS_RAW_FIX : 'Get the Admin API client through unauthenticated.admin(shop) (the library refreshes the token), or load the session with its refreshToken and refreshTokenExpires and refresh it with the stored refresh_token before expiry.',
            deadline: DEADLINES.tokens });
        }
      } else if (rel.endsWith('.rb') && text.includes('shopify_token')) {
        // Ruby (shopify_app): a session built from the stored token column, `ShopifyAPI::Auth::Session.new(shop: ..., access_token: shop.shopify_token)`,
        // outside `with_shopify_session` (which loads the session and refreshes an expiring token first)
        const rg = /\baccess_token['"]?[ \t]*(?::|=>)[ \t]*[@\w.&]*?\bshopify_token\b/g;
        let rm, rn = 0;
        while ((rm = rg.exec(text)) && rn++ < 30) {
          const b = functionBlock(text, rm.index, rel);
          if (/\bwith_shopify_session\b|\brefresh_access_token\b|\bTokenExchange\b/.test(text.slice(b.lo, b.hi))) continue;
          add({ id: ID.TOKEN_RAW_SESSION_USE, severity: 'medium', area: 'tokens', file: rel, line: lineOf(rm.index),
            message: 'A session is built from the stored token column (`access_token: ...shopify_token`) outside with_shopify_session. An expiring offline token works for about one hour and then answers 401, so jobs that use the stored token without refreshing it break after the migration.',
            fix: 'Run the job inside shop.with_shopify_session { ... } (shopify_app 23 refreshes an expiring token), or refresh with the stored refresh_token before expiry.',
            deadline: DEADLINES.tokens });
          break;
        }
      }
    }

    // ---------- ScriptTags ----------
    // REST: HIGH only through a library write API (shopify-api-node `shopify.scriptTag.create(`, ShopifyAPI::ScriptTag.new / .save, go-shopify
    // `ScriptTag.Create(`, ...) whose library is declared as a dependency. A write through an HTTP call to script_tags.json, or through a URL
    // held in a variable, depends on following code flow: MEDIUM.
    const libOk = (family) => family === 'node' ? declared(rel, 'js', /["']shopify-api-node["']/)
      : family === 'js' ? declared(rel, 'js', /["'](?:@shopify\/shopify-api|shopify-api-node|@shopify\/shopify-app-(?:remix|react-router|express))["']/)
      : family === 'ruby' ? declared(rel, 'ruby', /\bshopify_api\b|\bshopify_app\b/)
      : family === 'go' ? (RE.goImport.test(text) || goDirs.has(path.posix.dirname(rel)) || declared(rel, 'go', /go-shopify/))
      : family === 'py' ? declared(rel, 'py', /\bshopifyapi\b/i)
      : family === 'php' ? declared(rel, 'php', /["']shopify\/shopify-api["']/)
      : false;
    const usages = scriptTagRestUsages(text, rel, libOk);
    const rest = usages.find((u) => u.writes && u.lib) || usages.find((u) => u.writes) || usages[0] || null;
    const writeRegions = []; // text ranges that hold a ScriptTag write payload (for the order_status scope)
    for (const u of usages) if (u.writes) writeRegions.push(...u.regions);
    if (rest) {
      const writes = rest.writes;
      const high = writes && rest.lib;
      add({ id: writes ? ID.SCRIPTTAG_REST : ID.SCRIPTTAG_REST_READ, severity: high ? 'high' : writes ? 'medium' : 'low', area: 'scripttags', file: rel, line: lineOf(rest.at),
        message: high
          ? `ScriptTag REST write through a library API (${snipMatch(rest.match)}). Script tags stop being injected into storefronts on 2027-03-01, and cannot be created or updated since 2026-10-01.`
          : writes
            ? `ScriptTag REST write found (${snipMatch(rest.match)}), but it is not a call to a library write API of a declared dependency (an HTTP request to script_tags.json, a URL kept in a variable, or a library that no manifest of this folder declares): the scanner does not follow code flow, so this is MEDIUM. Script tags stop being injected into storefronts on 2027-03-01, and cannot be created or updated since 2026-10-01. Check by hand.`
            : `ScriptTag REST usage (${snipMatch(rest.match)}) with no create/update call next to it: probably a read or a cleanup. Check nothing else still creates script tags.`,
        fix: writes ? (adminRoots.has(appRootOf(rel)) ? ADMIN_CUSTOM_SCRIPT_FIX : 'Move storefront JS to a theme app extension app embed block (analytics: web pixel). Delete script tags only after the replacement is active.') : undefined,
        deadline: writes ? DEADLINES.scripttags_storefront : undefined });
    }
    const gw = gqlMatch(text, rel, RE.gqlWrite, 'write');
    if (gw) {
      const ob = braceBlock(text, gw.index, 4000, 8000);
      if (ob) writeRegions.push([ob.open, ob.close]);
      const gcall = enclosingCall(text, gw.index);
      if (gcall) writeRegions.push(...payloadRegions(text, gcall));
      // the variables of a named mutation are passed in another statement a few lines away
      writeRegions.push([Math.max(0, gw.index - 1500), Math.min(text.length, gw.index + 1500)]);
      add({ id: ID.SCRIPTTAG_GQL_WRITE, severity: 'high', area: 'scripttags', file: rel, line: lineOf(gw.index),
        message: `GraphQL ${gw.match} found. Creating/updating script tags is blocked since 2026-10-01; storefront injection stops on 2027-03-01.`,
        fix: adminRoots.has(appRootOf(rel)) ? ADMIN_CUSTOM_SCRIPT_FIX : 'Replace with a theme app extension app embed block (analytics: web pixel).',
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
    if (rst) writeRegions.push([rst.index, Math.min(text.length, rst.index + 1200)]);
    // The order_status display scope is reported only where it sits inside a ScriptTag write payload (the body of a create / update, the input of
    // a scriptTagCreate, the framework's scripttags config), never in a read, a cleanup, a docstring or an unrelated dictionary key.
    if (writeRegions.length) {
      let os = null;
      const og = globalOf(RE.orderStatusScope);
      let om, on = 0;
      while ((om = og.exec(text)) && on++ < 100) {
        if (!writeRegions.some(([a, b]) => om.index >= a && om.index < b)) continue;
        if (COMPARE_BEFORE.test(text.slice(Math.max(0, om.index - 40), om.index))) continue; // `tag.display_scope === 'order_status'`: a check, not a payload
        if (inMultilineStringProse(text, rel, om.index)) continue;
        if (isScopeConstant(text, om.index)) continue; // a validation set / a `Literal[...]` type that lists the scopes: not a payload
        // a key (`{ order_status: x }`, `order_status?: string`), not a scope value; but `cond ? 'order_status' : 'online_store'` is a value: its colon
        // is the ternary's, and the text before the word ends in `?`
        if (/^['"]?\??[ \t]*:(?!:)/.test(text.slice(om.index + om[0].length, om.index + om[0].length + 8))
          && !/\?[ \t\r\n]*['"]?$/.test(text.slice(Math.max(0, om.index - 30), om.index))) continue;
        os ={ index: om.index, match: om[0] }; break;
      }
      if (os) {
        add({ id: ID.SCRIPTTAG_ORDER_STATUS, severity: 'high', area: 'scripttags', file: rel, line: lineOf(os.index),
          message: `Script tag display scope ${os.match.trim()}: order status page script tags have already stopped running.`,
          fix: 'Use a customer account UI extension (rendering) or a web pixel (analytics).',
          deadline: DEADLINES.scripttags_order_status });
        // the write on the order status page: an app embed block cannot render there, so the write findings of this file point to the order status fix
        for (const wf of findings) {
          if (wf.file === rel && wf.fix && (wf.id === ID.SCRIPTTAG_REST || wf.id === ID.SCRIPTTAG_GQL_WRITE)) {
            wf.fix = 'This write sets the order status display scope: follow the SCRIPTTAG_ORDER_STATUS finding for this file (a customer account UI extension or a web pixel), because an app embed block cannot render on the order status page. Script for the storefront pages moves to a theme app extension app embed block. Delete script tags only after the replacement is active.';
          }
        }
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
      // Shopify's session table is the model PrismaSessionStorage is given (`tableName`, default `session`). Only that model has to carry the refresh
      // columns: HIGH. Without a PrismaSessionStorage in the app (another storage, or one this scanner cannot see), a model named Session may or may
      // not be that table: MEDIUM. With a PrismaSessionStorage on another model, an unrelated `model Session` is not reported.
      // (the model body is read from its `{` to the first `}` outside a string, such as `@default("{}")`: one forward walk, a lazy / negated-class
      // regex re-scans to the end of the file for every `model X {` that has no closing brace)
      const tables = prismaTablesByRoot.get(appRootOf(rel));
      const mg = /(?:^|\n)[ \t]*model[ \t]+(\w+)[ \t]*\{/g;
      let mh, mn = 0;
      // (only the models that can be the session table are counted: a schema with hundreds of models has its `Session` anywhere)
      while ((mh = mg.exec(text)) && mn < 200) {
        const name = mh[1];
        const lower = name.charAt(0).toLowerCase() + name.slice(1);
        // a table name the scanner cannot read (`*`): any model with "session" in its name may be the one
        // (decided per model: a literal table name, or the default `session`, of any PrismaSessionStorage call makes this model its table for
        // certain, whatever the other calls of the app take as options)
        const exact = !!tables && tables.has(lower);
        const isStorage = exact || !!tables && tables.has('*') && /session/i.test(name);
        if (!isStorage && !(!tables && /^session$/i.test(name))) continue;
        mn++;
        const mEnd = prismaModelEnd(text, mg.lastIndex);
        if (mEnd < 0 || /\brefreshToken\b/.test(text.slice(mg.lastIndex, mEnd))) continue;
        const customApp = customRoots.has(appRootOf(rel));
        add({ id: ID.TOKEN_SESSION_NO_REFRESH_COLUMNS, severity: exact && !customApp ? 'high' : 'medium', area: 'tokens', file: rel, line: lineOf(mh.index + mh[0].indexOf('model')),
          message: exact && customApp
            ? `Prisma model ${name}, the table PrismaSessionStorage stores sessions in, has no refreshToken / refreshTokenExpires columns. Expiring tokens need a stored refresh token, otherwise API access is lost after 1 hour.${CUSTOM_NOTE}`
            : exact
            ? `Prisma model ${name}, the table PrismaSessionStorage stores sessions in, has no refreshToken / refreshTokenExpires columns. Expiring tokens need a stored refresh token, otherwise API access is lost after 1 hour.`
            : `Prisma model ${name} has no refreshToken / refreshTokenExpires columns. MEDIUM: ${tables ? 'the table name given to PrismaSessionStorage is not a string literal' : 'no PrismaSessionStorage was found in this app'}, so the scanner cannot tell that this is the table that stores Shopify sessions. If it is, expiring tokens need a stored refresh token, otherwise API access is lost after 1 hour.`,
          fix: `Add \`refreshToken String?\` and \`refreshTokenExpires DateTime?\` to model ${name} and run a migration (Shopify's template did this together with @shopify/shopify-app-session-storage-prisma ^8.0.0).`,
          deadline: customApp ? undefined : DEADLINES.tokens });
      }
    }
    if (rel === 'package.json' || rel.endsWith('/package.json')) {
      let deps;
      try { const j = JSON.parse(text); deps = { ...j.dependencies, ...j.devDependencies }; } catch { continue; }
      const libCustom = customRoots.has(appRootOf(rel));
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
        if (flagIgnoredLibs.has(`${findingId}|${rel}`)) continue; // the HIGH finding of the same library already says it
        add({ id: findingId, severity: 'medium', area: 'tokens', file: rel, line: lineOf(text.indexOf(pkgName)),
          message: `${pkgName} ${shown}. With expiringOfflineAccessTokens on, authenticate.webhook returns 500 for uninstalled shops (the token refresh fails) in versions below ${fix}, so app/uninstalled and compliance webhooks break. ${fix} is necessary, but not proven sufficient for the invalid_grant a retired refresh token returns (react-router 4.0.6 authenticate.webhook only tolerates 401 invalid_request). ${flagMin} is the minimum for the flag itself.${libCustom ? CUSTOM_APP_NOTE : ''}`,
          fix: `Upgrade ${pkgName} to ${IDTOKEN_NPM.find(([n]) => n === pkgName)[1]} or later (${fix} has the webhook change, the later version also has Shopify's ID token validation patch).`,
          deadline: libCustom ? undefined : DEADLINES.tokens });
      }
    }
  }

  // ---------- Shopify session-storage packages below the first version that stores the refresh token ----------
  // Prisma below 8.0.0 and PostgreSQL / MySQL / SQLite below 6.0.0 do not store refreshToken / refreshTokenExpires (Prisma 6.0.9, 7.0.0 and 7.0.3 have no
  // such mapping in their npm tarballs and 8.0.0 is the first that has it, its CHANGELOG says "OAuth refresh tokens and their expiration dates are now stored
  // as part of the session"; the three SQL packages have `refreshToken` in dist and migrations from 6.0.0, not in 5.0.5 or before). With expiring tokens,
  // every refreshed token is lost with them. The version is the lockfile's, else the declared range's (HIGH when no version of the range reaches the
  // minimum); a range that starts below it and has no lockfile entry is MEDIUM (the installed version is not known).
  for (const pj of kept) {
    if (path.posix.basename(pj.rel) !== 'package.json') continue;
    const dir = path.posix.dirname(pj.rel) === '.' ? '' : path.posix.dirname(pj.rel);
    for (const [pkgName, minV, findingId, label, majors] of SESSION_STORAGE_PKGS) {
      const st = libState(dir, pkgName, minV);
      if (!st) continue;
      let range = '';
      try { range = String(JSON.parse(pj.text).dependencies?.[pkgName] ?? JSON.parse(pj.text).devDependencies?.[pkgName] ?? ''); } catch { /* judged above */ }
      const minMajor = Number(minV.split('.')[0]);
      const startsBelow = !st.locked && range.length <= 200 && range.split('||').some((set) => { const m = /^\s*(?:[\^~]|>=?|=)?\s*v?(\d+)/.exec(set); return !!m && Number(m[1]) < minMajor; });
      if (!st.below && !startsBelow) continue;
      const custom = customRoots.has(appRootOf(pj.rel));
      // a Prisma storage package that is declared while no code of the app mentions PrismaSessionStorage may be unused (the app can keep sessions in its own storage): MEDIUM
      const unusedPrisma = label === 'Prisma' && !prismaStorageRoots.has(appRootOf(pj.rel));
      const high = st.below && !custom && !unusedPrisma;
      const columns = label === 'Prisma' ? 'add the refreshToken / refreshTokenExpires columns to the session model' : 'make sure the session table has the refreshToken / refreshTokenExpires columns (the package migrates its own table; add them by hand for a table you manage yourself)';
      add({ id: findingId, severity: high ? 'high' : 'medium', area: 'tokens', file: pj.rel, line: pj.lineOf(pj.text.indexOf(pkgName)),
        message: st.below
          ? `${pkgName} ${st.shown}. Versions below ${minV} do not store refreshToken / refreshTokenExpires, so with expiring offline tokens every refreshed token is lost and API access ends after about 1 hour.${custom ? CUSTOM_NOTE : ''}${unusedPrisma ? ' MEDIUM: no PrismaSessionStorage is referenced in the code of this app, so the package may be unused and sessions may live in a storage of your own; if it is used, this is HIGH.' : ''}`
          : `${pkgName} ${st.shown} allows versions below ${minV} and no lockfile entry fixes the installed one. Versions below ${minV} do not store refreshToken / refreshTokenExpires, so with expiring offline tokens every refreshed token is lost and API access ends after about 1 hour. MEDIUM: the scanner cannot tell which version is installed.`,
        fix: `Upgrade ${pkgName} to the storage major that matches your @shopify/shopify-api (${majors}) (and ${columns}).${label === 'PostgreSQL' ? ' PostgreSQL storage 9.x refuses to start under NODE_ENV=production without TLS that verifies the certificate and host name (sslmode=verify-full, an ssl option with your CA, or allowInsecureConnection: true on a network you trust).' : ''}`,
        deadline: custom ? undefined : DEADLINES.tokens });
    }
  }

  // ---------- ID token validation patch (December 2026) ----------
  // HIGH when the version in use is below the patch for certain AND the app ships a checkout or customer account UI extension (Shopify's criterion for an
  // affected app). Without such an extension in the folder: MEDIUM (Shopify recommends the upgrade to every app). It applies to custom apps too.
  // A range that can also install a patched version, with no lockfile to tell, is INFO.
  const tomlDirs = new Set(kept.filter((f) => APP_TOML.test(f.rel)).map((f) => path.posix.dirname(f.rel)).map((d) => (d === '.' ? '' : d)));
  const appDirOf = nearestRootIn(tomlDirs);
  const shopperExts = kept.filter((f) => EXT_TOML.test(f.rel) && SHOPPER_EXTENSION.test(f.text)).map((f) => f.rel);
  const notEmbedded = (base) => {
    const tomls = kept.filter((f) => APP_TOML.test(f.rel) && (path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel)) === base);
    return tomls.length > 0 && tomls.every((f) => /^[ \t]*embedded[ \t]*=[ \t]*false\b/m.test(f.text));
  };
  // `second`: an older @shopify/shopify-api next to a Shopify app library, or a devDependency: whether a request reaches it is code flow, so never HIGH
  const addUnpatched = ({ rel, line, dir, name, shown, fix, below, fixText, second = false }) => {
    // the app of a manifest in a sub-folder (web/package.json) is the folder above it that holds shopify.app.toml
    const up = appDirOf(rel);
    const base = tomlDirs.has(up) ? up : dir;
    const ext = below ? shopperExts.find((e) => base === '' || e.startsWith(base + '/')) : undefined;
    const standalone = !!ext && notEmbedded(base);
    add({ id: ID.IDTOKEN_LIB_UNPATCHED, severity: !below ? 'info' : ext && !standalone && !second ? 'high' : 'medium', area: 'idtoken', file: rel, line,
      message: below
        ? `${name} ${shown} is below ${fix}, the first version with Shopify's ID token validation patch. ${IDTOKEN_WHY}. ${second ? 'MEDIUM: this is a copy next to the Shopify app library of this app, or a development dependency; it matters when your own code authenticates requests with it.' : standalone ? 'MEDIUM: shopify.app.toml says `embedded = false`, and Shopify describes the issue for embedded apps that authenticate with ID tokens.' : ext ? `This app has a checkout or customer account extension (${snip(ext, 120)}), one of the conditions Shopify names (the others: an embedded app that authenticates with ID tokens, and offline access tokens).` : 'MEDIUM: no checkout or customer account extension was found in this folder; Shopify recommends the upgrade to apps without one too.'}`
        : `${name} ${shown} allows versions below ${fix}, the first version with Shopify's ID token validation patch, and no lockfile entry fixes the installed one. ${IDTOKEN_WHY}. Check the installed version.`,
      fix: fixText });
  };
  const appLibDirs = kept.filter((f) => path.posix.basename(f.rel) === 'package.json' && /"@shopify\/shopify-app-(?:remix|react-router|express)"\s*:/.test(f.text)).map((f) => (path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel)));
  for (const pj of kept) {
    if (path.posix.basename(pj.rel) !== 'package.json') continue;
    const dir = path.posix.dirname(pj.rel) === '.' ? '' : path.posix.dirname(pj.rel);
    let appLib = false;
    let own = {};
    try { own = JSON.parse(pj.text) ?? {}; } catch { continue; }
    const up = appDirOf(pj.rel);
    const appDir = tomlDirs.has(up) ? up : dir;
    const devOnly = (name) => !own.dependencies?.[name];
    const hasAppLib = appLibDirs.some((d) => d === dir || appDir === '' || d === appDir || d.startsWith(appDir + '/'));
    for (const [name, fix] of IDTOKEN_NPM) {
      if (appLib && name === '@shopify/shopify-api') continue; // the app library's upgrade brings the patched @shopify/shopify-api (its dependency is ^15.1.4)
      const st = libState(dir, name, fix);
      if (!st) continue;
      if (!st.below) {
        if (st.locked) continue;
        let range = '';
        try { const j = JSON.parse(pj.text); range = String({ ...j.dependencies, ...j.devDependencies }[name] ?? ''); } catch { continue; }
        const lowest = range.length <= 200 && range.split('||').map((set) => /^\s*(?:[\^~]|>=?|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(set)).filter(Boolean).map((m) => [m[1], m[2] ?? 0, m[3] ?? 0].map(Number));
        if (!lowest || !lowest.some((v) => cmpVer(v, fix.split('.').map(Number)) < 0)) continue;
      }
      appLib = true;
      addUnpatched({ rel: pj.rel, line: pj.lineOf(pj.text.indexOf(`"${name}"`)), dir, name, shown: st.shown, fix, below: st.below,
        second: devOnly(name) || name === '@shopify/shopify-api' && hasAppLib,
        fixText: `Upgrade ${name} to ${fix} or later, update the lockfile, check the installed version with \`npm ls ${name}\`, and redeploy. Older majors did not get the patch.` });
    }
  }
  for (const f of kept) {
    if (path.posix.basename(f.rel) !== 'Gemfile.lock') continue;
    const m = /^    shopify_api \((\d+)\.(\d+)\.(\d+)/m.exec(f.raw);
    if (!m || cmpVer(m.slice(1).map(Number), IDTOKEN_GEM.split('.').map(Number)) >= 0) continue;
    const dir = path.posix.dirname(f.rel) === '.' ? '' : path.posix.dirname(f.rel);
    addUnpatched({ rel: f.rel, line: f.lineOf(m.index), dir, name: 'shopify_api', shown: `(locked at ${m[1]}.${m[2]}.${m[3]})`, fix: IDTOKEN_GEM, below: true,
      fixText: `Upgrade shopify_api to ${IDTOKEN_GEM} or later and redeploy. With shopify_app, move that gem to 23.0.4 or later too (\`bundle update shopify_app shopify_api\`): older versions do not allow shopify_api 16.4.1 or do not require it.` });
  }
  const pySeen = new Set();
  for (const m of pyIdTokenManifests) {
    if (pySeen.has(m.dir)) continue;
    const locked = pythonLockedVersion(path.join(absRoot, m.dir), realRoot, 'shopifyapp', lockCtx);
    const pin = /^(?:===?|~=)\s*(\d+)\.(\d+)(?:\.(\d+))?/.exec(m.spec);
    // `~=1.1.0` can reach 1.1.1 and `~=1.1` can too: only an exact pin says which version is installed
    const exact = locked ? locked.version : pin && m.spec.startsWith('==') ? `${pin[1]}.${pin[2]}.${pin[3] ?? 0}` : null;
    if (!exact) continue;
    pySeen.add(m.dir);
    if (cmpVer(exact.split('.').map(Number), IDTOKEN_PY.split('.').map(Number)) >= 0) continue;
    addUnpatched({ rel: m.rel, line: m.line, dir: m.dir, name: 'shopifyapp', shown: locked ? `(locked at ${exact} in ${locked.file})` : `(pinned to ${exact})`, fix: IDTOKEN_PY, below: true,
      fixText: `Upgrade shopifyapp to ${IDTOKEN_PY} or later, update the lockfile and redeploy.` });
  }
  for (const dir of composerRoots) {
    const v = /^v?(\d+)\.(\d+)\.(\d+)/.exec(composerLockedVersion(path.join(absRoot, dir), realRoot, 'shopify/shopify-app-php', lockCtx) ?? '');
    if (!v || cmpVer(v.slice(1).map(Number), IDTOKEN_PHP.split('.').map(Number)) >= 0) continue;
    addUnpatched({ rel: dir ? `${dir}/composer.json` : 'composer.json', line: 1, dir, name: 'shopify/shopify-app-php', shown: `(locked at ${v[1]}.${v[2]}.${v[3]} in composer.lock)`, fix: IDTOKEN_PHP, below: true,
      fixText: `Upgrade shopify/shopify-app-php to ${IDTOKEN_PHP} or later (\`composer update shopify/shopify-app-php\`) and redeploy.` });
  }

  // ---------- Ruby apps: shops table & gem versions ----------
  for (const f of kept) {
    if (!rubyRoots.has(appRootOf(f.rel))) continue;
    if (f.rel === 'db/schema.rb' || f.rel.endsWith('/db/schema.rb')) {
      const m = shopsTable(f.text);
      if (m && !/"refresh_token"/.test(m.body)) {
        const viaLib = rubyAuthRoots.has(appRootOf(f.rel)) || declared(f.rel, 'ruby', /\bshopify_app\b/);
        add({ id: ID.TOKEN_SHOPS_NO_REFRESH_COLUMNS, severity: viaLib ? 'high' : 'medium', area: 'tokens', file: f.rel, line: f.lineOf(m.index),
          message: `shops table has no refresh_token column. Expiring tokens need expires_at, refresh_token and refresh_token_expires_at.${viaLib ? '' : ' MEDIUM: this app does not obtain tokens through shopify_app or ShopifyAPI::Auth::Oauth / TokenExchange, so the table may not be the one that stores them.'}`,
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
  // Dependency edges between the packages of this repo, resolved once (`file:` / `link:` paths, or a dependency named like a package
  // of this repo). "Can reach X within 5 hops" is then one backward multi-source walk for the whole scan, not one walk per app
  // (a repo with hundreds of packages that all depend on each other stays linear).
  const radj = new Map(); // package dir -> dirs that depend on it
  for (const [dir, deps] of pkgDepsByDir) {
    for (const [name, v] of Object.entries(deps)) {
      let target = null;
      if (typeof v === 'string' && /^(?:file|link):/.test(v)) target = path.posix.normalize(path.posix.join(dir, v.replace(/^(?:file|link):/, '')));
      else if (pkgDirByName.has(name)) target = pkgDirByName.get(name);
      if (target === '.' || target === './') target = '';
      if (target === null || target.startsWith('..') || target === dir || !pkgDepsByDir.has(target)) continue;
      if (!radj.has(target)) radj.set(target, new Set());
      radj.get(target).add(dir);
    }
  }
  const reachingDirs = (sources) => {
    const seen = new Set(sources);
    let frontier = [...seen];
    for (let depth = 0; depth < 5 && frontier.length; depth++) {
      const next = [];
      for (const d of frontier) for (const from of radj.get(d) || []) if (!seen.has(from)) { seen.add(from); next.push(from); }
      frontier = next;
    }
    return seen;
  };
  const reachesRefresh = reachingDirs(refreshRoots);
  const reachesHint = reachingDirs(refreshHints.keys());
  for (const root of new Set([...expByRoot.keys(), ...libExpByRoot.keys()])) {
    const hit = expByRoot.get(root)?.first || libExpByRoot.get(root);
    if (!hit || templateRoots.has(root) || rubyRoots.has(root)) continue;
    if (reachesRefresh.has(root)) continue;
    const where = root ? `the app in ${root}/` : 'this app';
    if (reachesHint.has(root)) {
      const hint = refreshHints.get(root) || [...refreshHints].find(([d]) => reachingDirs([d]).has(root))?.[1] || [...refreshHints.values()][0];
      add({ id: ID.TOKEN_NO_REFRESH, severity: 'medium', area: 'tokens', file: hit.rel, line: hit.line,
        message: `Expiring tokens are requested. No refresh request to /admin/oauth/access_token was found in ${where}, but a grant_type=refresh_token request exists at ${hint.rel}:${hint.line} whose target URL is not visible (a helper or a config value), so it is not proof. If it posts to Shopify's token endpoint, ignore this; otherwise expiring access tokens (1 hour) will stop working.`,
        fix: 'Make sure something refreshes the stored refresh_token before expiry for this app (a grant_type=refresh_token request to /admin/oauth/access_token, auth.refreshToken(, ensureOfflineTokenIsNotExpired, go-shopify RefreshAccessToken).', deadline: DEADLINES.tokens });
      continue;
    }
    const elsewhere = [...refreshRoots].find((r) => r !== root);
    if (elsewhere !== undefined) {
      add({ id: ID.TOKEN_NO_REFRESH, severity: 'medium', area: 'tokens', file: hit.rel, line: hit.line,
        message: `Expiring tokens are requested, and no Shopify refresh handling was found in ${where} or in the workspace packages it depends on, but refresh handling exists elsewhere in this repo (${elsewhere ? `${elsewhere}/` : 'the repo root'}). If that code refreshes this app's tokens, ignore this; otherwise expiring access tokens (1 hour) will stop working.`,
        fix: 'Make sure something refreshes the stored refresh_token before expiry for this app (a grant_type=refresh_token request to /admin/oauth/access_token, auth.refreshToken(, ensureOfflineTokenIsNotExpired, go-shopify RefreshAccessToken).', deadline: DEADLINES.tokens });
      continue;
    }
    // MEDIUM, never HIGH: whether something refreshes the token depends on following code flow (a job, a helper, a service outside the folder)
    add({ id: ID.TOKEN_NO_REFRESH, severity: 'medium', area: 'tokens', file: hit.rel, line: hit.line,
      message: `Expiring tokens are requested but no Shopify refresh handling was found in ${where} (no grant_type=refresh_token request at all, no auth.refreshToken( / ensureOfflineTokenIsNotExpired / go-shopify RefreshAccessToken, no TokenManager). Storing a refresh token is not refreshing. Expiring access tokens last 1 hour (expires_in=3600); without a refresh the app loses API access. MEDIUM: refresh code outside this folder, in a job or behind a helper is not visible to this scanner, which does not follow code flow. Check by hand.`,
      fix: 'Store refresh_token and expires_in; refresh before expiry.', deadline: DEADLINES.tokens });
    const stored = refreshStored.get(root);
    if (stored) {
      add({ id: ID.TOKEN_REFRESH_UNUSED, severity: 'medium', area: 'tokens', file: stored.rel, line: stored.line,
        message: 'A refresh token is stored or declared here, but nothing in this app sends it back to Shopify (see TOKEN_NO_REFRESH). A stored refresh token only helps once a refresh request uses it before the access token expires (1 hour).',
        fix: 'Add the refresh: POST /admin/oauth/access_token with grant_type=refresh_token and the stored refresh_token, and save the new access and refresh tokens.', deadline: DEADLINES.tokens });
    }
  }

  // Endpoint constants that no request in their own file uses and that no other file of the app was found using by name: the
  // request that sends them was not seen, which is reported instead of being dropped.
  for (const d of declUnresolved) {
    if (crossUsed.has(d.name)) continue;
    tokenSignal = true; // the endpoint was seen and reported: the output must not also say that no token code was recognised
    add({ id: ID.TOKEN_ENDPOINT_UNRESOLVED, severity: 'medium', area: 'tokens', file: d.rel, line: d.line,
      message: `The token endpoint /admin/oauth/access_token is stored in ${d.name} here, but no request in this file uses it and no other file of the app was found using that name (it may be reached through an object property, a builder or a dynamic lookup). The request that sends it was not seen, so whether it sends expiring=1 was not judged. Check by hand.`,
      deadline: DEADLINES.tokens });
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
    const sharedByDir = new Map(); // dir -> { theme: [rel], pixel: [rel], scripttag: [rel:line], weakScripttag: [rel:line], extNa: [{ f, arr }] }
    const bucket = (d) => { if (!sharedByDir.has(d)) sharedByDir.set(d, { theme: [], pixel: [], scripttag: [], weakScripttag: [], extNa: [] }); return sharedByDir.get(d); };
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
      if (!SCRIPTTAG_IDS.has(fd.id) || (fd.severity !== 'high' && fd.severity !== 'medium')) continue;
      const d = appDirOf(fd.file);
      // only a HIGH write is a structural trigger; a MEDIUM write (an HTTP call, a URL in a variable, a model of the app's own) is "check by hand"
      if (d !== null) bucket(d)[fd.severity === 'high' ? 'scripttag' : 'weakScripttag'].push(`${fd.file}:${fd.line}`);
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
      const sh = sharedByDir.get(d) || { theme: [], pixel: [], scripttag: [], weakScripttag: [], extNa: [] };
      const triggers = [];
      if (sh.theme.length) triggers.push(`theme app extension (${sh.theme.join(', ')})`);
      if (sh.scripttag.length) triggers.push(`ScriptTag usage (${sh.scripttag.slice(0, 3).join(', ')}${sh.scripttag.length > 3 ? ', …' : ''})`);
      if (tomlTable(tf.text, 'app_proxy')) triggers.push('[app_proxy]');
      if (/\bwrite_themes\b/.test(tf.text)) triggers.push('write_themes scope');
      if (sh.pixel.length && /\bwrite_open_pixels\b/.test(tf.text)) triggers.push(`web pixel (${sh.pixel.join(', ')}) with write_open_pixels`);
      const na = tomlTable(tf.text, 'network_access');
      const src = findNetworkArray(tf.text, na, 'allowed_sources');
      const nav = findNetworkArray(tf.text, na, 'allowed_navigation_hosts');
      if (!triggers.length && sh.weakScripttag.length && !src && !sh.extNa.length) {
        // the only trigger is a ScriptTag write the scanner could not confirm (MEDIUM): the missing declaration is MEDIUM too
        add({ id: ID.NETWORK_ACCESS_MISSING, severity: 'medium', area: 'network', file: tf.rel, line: na ? tf.lineOf(na.headerIndex) : 1,
          message: `${path.posix.basename(tf.rel)} does not declare allowed_sources under [network_access], and the app has a ScriptTag write that this scanner could not confirm (MEDIUM, ${sh.weakScripttag.slice(0, 3).join(', ')}${sh.weakScripttag.length > 3 ? ', ...' : ''}): check by hand. If it does inject script tags, Shopify rejects deploys and App Store submissions of public apps (and custom apps installed outside your organization) without the declaration since 2026-12-08.`,
          fix: 'Check the ScriptTag write. If the app injects script tags, add `[network_access]` with `allowed_sources = [...]` to shopify.app.toml, then `shopify app deploy`.',
          deadline: DEADLINES.network_access });
      }
      if (triggers.length) {
        if (!src && sh.extNa.length) {
          const x = sh.extNa[0];
          add({ id: ID.NETWORK_ACCESS_EXTENSION_ONLY, severity: 'medium', area: 'network', file: x.f.rel, line: x.f.lineOf(x.arr.index),
            message: `allowed_sources is declared only at extension level in ${x.f.rel}; ${path.posix.basename(tf.rel)} has no [network_access] allowed_sources, and the app uses: ${triggers.join('; ')}. Shopify's documentation puts the declaration in shopify.app.toml. The Shopify CLI 5.0.0 changelog (packages/app/CHANGELOG.md, entry 5d5d91c) says theme app extensions can declare the origins they contact with [extensions.capabilities.network_access] allowed_sources in shopify.extension.toml; whether Shopify's servers accept that in place of the app-level declaration is not verified.`,
            fix: 'Add `[network_access]` with `allowed_sources = [...]` to shopify.app.toml (the documented place), then `shopify app deploy`.',
            deadline: DEADLINES.network_access });
        } else if (!src) {
          add({ id: ID.NETWORK_ACCESS_MISSING, severity: 'high', area: 'network', file: tf.rel, line: na ? tf.lineOf(na.headerIndex) : 1,
            message: `${path.posix.basename(tf.rel)} does not declare allowed_sources under [network_access], but the app uses: ${triggers.join('; ')}. From 2026-12-08 Shopify rejects deploys and App Store submissions of public apps, and of custom apps installed on stores outside the developer's own organization (the usual case for an app built for a client, even a single-merchant one), without it; from 2027-01-01 such public apps are delisted and blocked from new installs. This stays HIGH for a custom app too: a custom app that is installed only on stores of your own organization is the one exception.`,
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
    // ScriptTag writes (the trigger) but no shopify.app*.toml in the scanned folder: the declaration cannot be checked at all. Reported
    // as a warning (not a finding: nothing in the folder is wrong yet, the check could not run).
    if (!appTomls.length) {
      const trig = findings.filter((fd) => SCRIPTTAG_IDS.has(fd.id) && fd.severity === 'high');
      if (trig.length) {
        extraWarnings.push(`ScriptTag writes were found (${trig.slice(0, 3).map((t) => `${t.file}:${t.line}`).join(', ')}${trig.length > 3 ? ', ...' : ''}) and an app that injects script tags needs allowed_sources under [network_access] in shopify.app.toml (deploys and App Store submissions are rejected without it since 2026-12-08), but no shopify.app*.toml is in the scanned folder, so the network_access check did not run. Scan the folder that holds shopify.app.toml, or check it by hand.`);
      }
    }
    for (const [rel, st] of entryState) {
      if (!st.more) continue;
      add({ id: ID.NETWORK_ACCESS_ENTRY, severity: st.high ? 'high' : 'medium', area: 'network', file: rel, line: st.line,
        message: `and ${st.more} more network_access entry problem(s) in this file, not listed (at most ${MAX_ENTRY_FINDINGS} are listed per file).` });
    }
  }

  for (const [f, dir] of laravelOldFindings) {
    if (f.severity === 'high' && findings.some((x) => x.id === ID.TOKEN_EXPIRING_OK && x.severity === 'info' && /\.php$/.test(x.file) && composerRootOf(x.file) === dir)) laravelReplacesInstall(f);
  }

  // Policy: every token finding of a custom app is MEDIUM (the public-app deadline does not apply to it). The rules above downgrade
  // the ones that know the app root; this catches the rest (TOKEN_EXPIRING_ZERO, the *_LIB_OLD rules, the endpoint and refresh rules ...).
  for (const f of findings) {
    if (f.area !== 'tokens' || f.severity !== 'high' || !customRoots.has(appRootOf(f.file))) continue;
    f.severity = 'medium';
    if (!f.message.includes('the app is configured as a custom app')) f.message += CUSTOM_NOTE;
    delete f.deadline;
  }

  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) counts[f.severity]++;
  const warnings = [...extraWarnings];
  if (filesScanned === 0) warnings.push('No files were scanned: the folder holds no source or config files this scanner reads (wrong folder?). Nothing was checked, so this is not an all-clear.');
  // A scan that skipped files because of the file / byte budget is truncated: a clean result then says nothing about the skipped files.
  const truncationWarnings = [];
  if (skippedByLimit.files || skippedByLimit.capped) {
    const plus = skippedByLimit.capped ? '+' : '';
    truncationWarnings.push(`Scan truncated: ${skippedByLimit.files}${plus} file(s) (${sizeLabel(skippedByLimit.bytes)}) were not scanned because the folder exceeds the scan limits (${maxFiles} files / ${Math.round(maxTotalBytes / 1_000_000)} MB). ${skippedByLimit.code}${plus} code files skipped, ${skippedByLimit.manifests}${plus} manifest / config files skipped, ${skippedByLimit.data}${plus} data files skipped (manifests and config are read first, then code, then data files: json, yaml, csv, sql, migrations). ${skippedByLimit.code || skippedByLimit.manifests ? 'Findings in the skipped code and config files are missing from this result.' : 'Only data files were skipped, but nothing in them was checked.'} A result without findings is not an all-clear. Scan the app folders one at a time.`);
  }
  if (lockCtx.skipped) truncationWarnings.push(`${lockCtx.skipped} lockfile(s) were not read because they would exceed the scan's byte budget; library versions fall back to the declared ranges.`);
  warnings.push(...truncationWarnings);
  const truncated = truncationWarnings.length > 0;
  return { tool: 'kinetiq-cutover-scan', version: VERSION, root: absRoot, filesScanned, truncated, limits: { maxFiles, maxTotalBytes },
    skippedLarge, skippedByLimit, skippedLockfiles: lockCtx.skipped, skippedSelf: [...skippedSelf], skippedKit, tokenCodeFound: tokenSignal, warnings, truncationWarnings, counts, findings,
    coverage: coverageOf(counts, findings, { includeTests, skippedLarge: skippedLarge.length, skippedByLimit: skippedByLimit.files, skippedKit: skippedKit.length, truncated }) };
}

// What a run did and did not look at. Printed whenever there is no HIGH finding (and always in the JSON): "no HIGH" is not "compliant".
const CHECKED = [
  'hand-written token requests to /admin/oauth/access_token and token exchanges: the request body where it is visible in the same call or function',
  'shopify-api / shopify-app template calls, flags and library versions (package.json, lockfiles, composer.json, Gemfile.lock) against the dated facts in the README',
  'ScriptTag usage (REST write, GraphQL mutation, framework config) and script tag scopes',
  '[network_access] allowed_sources in shopify.app*.toml and shopify.extension.toml',
  "Shopify's ID token validation patch: library versions (npm, Gemfile.lock, shopifyapp, shopify/shopify-app-php) and hand-written checks without the admin issuer in JS/TS, Ruby, Python and PHP",
];
const NOT_CHECKED = [
  'tokens already stored in your database (the Dev Dashboard shows how many remain to migrate)',
  'code outside the scanned folder: other repositories, services, workers, serverless functions, vendored or minified code',
  'values that only exist at runtime (environment variables, remote config, feature flags)',
  'requests whose URL or body is built by a helper, a constant of another file or a framework (reported as MEDIUM "check by hand" when seen, invisible otherwise)',
  'refresh handling that lives outside the scanned folder',
  'whether the app is a custom app created before 2026-12-01 (only the option that the library of the call reads is read: a top-level distribution: SingleMerchant / ShopifyAdmin in the Remix and React Router shopifyApp(), api: { isCustomStoreApp: true } in the Express shopifyApp(), a top-level isCustomStoreApp: true in shopifyApi(); any other custom app is judged like a public one)',
  'stored tokens read raw in Python, PHP, Go, Java or Kotlin code (the raw-use rule reads loadSession / findSessionsByShop / prisma.session.find* and new Session({ accessToken: <row value> }) in JS/TS, the X-Shopify-Access-Token header and the Ruby access_token: ...shopify_token form; a token handed over in a variable is not followed)',
];
function coverageOf(counts, findings, { includeTests, skippedLarge, skippedByLimit, skippedKit, truncated = false }) {
  const notChecked = [...NOT_CHECKED];
  if (truncated) notChecked.unshift('PART OF THE FOLDER: the scan was truncated (see the warning); a result without findings is not an all-clear');
  if (!includeTests) notChecked.push('test folders and *.test.* files (--include-tests scans them)');
  if (skippedLarge) notChecked.push(`${skippedLarge} file(s) over 1 MB`);
  if (skippedByLimit) notChecked.push(`${skippedByLimit} file(s) beyond the scan limits`);
  if (skippedKit) notChecked.push(`${skippedKit} folder(s) holding an unpacked Kinetiq kit`);
  const unresolved = findings.filter((f) => f.id === ID.TOKEN_ENDPOINT_UNRESOLVED).length;
  return { checked: [...CHECKED], notChecked, unresolvedTokenRequests: unresolved, noHigh: counts.high === 0, truncated };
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
  for (const area of ['tokens', 'idtoken', 'scripttags', 'network']) {
    const fs_ = r.findings.filter((f) => f.area === area);
    if (!fs_.length) continue;
    out.push(area === 'tokens' ? '== Offline access tokens ==' : area === 'idtoken' ? '== ID token validation (security patch) ==' : area === 'scripttags' ? '== ScriptTags ==' : '== Network access (allowed_sources) ==');
    for (const f of fs_) {
      out.push(`[${f.severity.toUpperCase()}] ${p(f.file)}:${f.line}  ${f.id}`);
      out.push(`    ${p(f.message)}`);
      if (f.fix) out.push(`    Fix: ${p(f.fix)}`);
      if (f.deadline) out.push(`    Deadline: ${p(f.deadline)}`);
    }
    out.push('');
  }
  if (!r.findings.length) {
    out.push(r.truncated
      ? 'No finding in the part of the folder that was scanned. The scan was TRUNCATED (see the WARNING above): files were skipped, so this is not an all-clear.'
      : 'No finding of any severity. That is not an all-clear: see what was and was not checked below.');
  }
  if (!r.tokenCodeFound && !r.findings.some((f) => f.area === 'tokens')) {
    out.push('NOTE: no code that requests Shopify access tokens was recognised. If your OAuth lives in a library or another repo, this scan says nothing about your tokens: check it by hand.');
  }
  if (r.skippedLarge.length) out.push(`NOTE: ${r.skippedLarge.length} file(s) over 1 MB were not scanned: ${r.skippedLarge.slice(0, 5).map(p).join(', ')}${r.skippedLarge.length > 5 ? ', …' : ''}`);
  if (r.skippedByLimit && r.skippedByLimit.files) {
    out.push(`NOTE: ${r.skippedByLimit.files} file(s) (${sizeLabel(r.skippedByLimit.bytes)}) were not scanned because the repo exceeds the scan limits (${r.limits ? r.limits.maxFiles : MAX_FILES} files / ${(r.limits ? r.limits.maxTotalBytes : MAX_TOTAL_BYTES) / 1_000_000} MB): ${r.skippedByLimit.code ?? 0} code files skipped. Scan the app folders separately.`);
  }
  if (r.skippedSelf && r.skippedSelf.length) out.push(`NOTE: ${r.skippedSelf.length} copy/copies of this scanner were skipped: ${r.skippedSelf.slice(0, 5).map(p).join(', ')}`);
  if (r.skippedKit && r.skippedKit.length) out.push(`INFO: ${r.skippedKit.length} folder(s) holding an unpacked Kinetiq kit were skipped (its sample files are not your app's code): ${r.skippedKit.slice(0, 5).map(p).join(', ')}`);
  out.push(`Summary: ${r.counts.high} high, ${r.counts.medium} medium, ${r.counts.low} low, ${r.counts.info} info`);
  if (r.coverage) {
    if (r.counts.high === 0 && r.truncated) {
      out.push(`No HIGH finding in the part of the folder that was scanned, but the scan was truncated (see the WARNING above)${r.counts.medium ? ` and ${r.counts.medium} MEDIUM finding(s) need a manual check` : ''}. This is not a statement that the app is compliant.`);
    } else if (r.counts.high === 0) {
      out.push(r.counts.medium
        ? `No HIGH finding, but ${r.counts.medium} MEDIUM finding(s) are things this scanner could not decide: check them by hand. This is not a statement that the app is compliant.`
        : 'No HIGH and no MEDIUM finding. This is not a statement that the app is compliant: only what is listed under "Checked" was looked at.');
    }
    out.push('Checked: ' + r.coverage.checked.map(p).join('; ') + '.');
    out.push('Not checked: ' + r.coverage.notChecked.map(p).join('; ') + '.');
  }
  out.push('Static heuristics only. Tokens already stored in your database are not visible here: the Dev Dashboard shows how many remain to migrate.');
  return out.join('\n');
}

export const EXIT = { OK: 0, HIGH: 1, ERROR: 2, USAGE: 64 };
const USAGE = 'Usage: kinetiq-cutover-scan [path] [--json] [--include-tests]\n'
  + '       kinetiq-cutover-scan --help | --version\n'
  + 'Test folders/files are skipped unless --include-tests.\n'
  + 'Exit code: 0 no HIGH finding, 1 at least one HIGH finding, 2 runtime error or no files to scan, 64 usage error.';
const KNOWN_FLAGS = new Set(['--json', '--include-tests', '--help', '-h', '--version']);

// opts.limits: the file / byte budget of scan() (tests lower it to exercise the truncation path)
export function main(argv, opts = {}) {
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
  try { r = scan(target, { includeTests, limits: opts.limits }); } catch (e) { console.error(`Error: ${printable(e.message)}`); return EXIT.ERROR; }
  console.log(json ? toJson(r) : formatText(r));
  // a truncated scan is also announced on stderr (a CI log that only keeps stderr, or a --json consumer that ignores `warnings`)
  for (const w of r.truncationWarnings || []) console.error(`WARNING: ${printable(w)}`);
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
