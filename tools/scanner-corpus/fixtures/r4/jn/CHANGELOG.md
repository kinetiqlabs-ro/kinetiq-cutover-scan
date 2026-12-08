# Changelog

## 0.7.0

Fixes from a fourth independent review and a security review, each with a regression test (`0.7 #N` in `test/scan.test.mjs`). No JSON key was removed or renamed; added: finding code `TOKEN_REFRESH_UNUSED`. Behaviour changes worth knowing: storing a refresh token no longer counts as refresh handling, and `TOKEN_NO_REFRESH` can now be MEDIUM.

False pass (CI exit 0 where it should fail)

- An `expiring=1` request in another file (a migration script) no longer lowers an inline callback's HIGH to MEDIUM `TOKEN_EXPIRING_ELSEWHERE`. "Elsewhere" is only used when the request's own call does not show the body (#1).
- `TOKEN_NO_REFRESH` is no longer silenced by merely storing or declaring a refresh token (a schema column, a type, `refreshToken: data.refresh_token` in a save). Only real refresh counts: a `grant_type=refresh_token` request (or a `refresh_token` body key without a code) to the token endpoint, `auth.refreshToken(`, `ensureOfflineTokenIsNotExpired`, `unauthenticated.admin(`, go-shopify `RefreshAccessToken`, the kit's `new TokenManager(`. New MEDIUM `TOKEN_REFRESH_UNUSED` says where a refresh token is stored but never sent back (#5).
- `kyon147/laravel-shopify`: v25.2.0 (2026-04-28) added the opt-in `expiring_offline_tokens` config (default off). HIGH when `composer.lock` is below 25.2.0 or the option is off / missing, INFO when on, MEDIUM when undeterminable (was a flat MEDIUM "cannot see") (#6).
- go-shopify v5.0.0 (2026-11-23): `GetExpiringAccessToken`, `ExchangeIDTokenForExpiringAccessToken`, `MigrateToExpiringAccessToken`, `RefreshAccessToken` are recognised; the `GetAccessToken` message names `GetExpiringAccessToken`. A repo's own `GetAccessToken` method is no longer labelled go-shopify; the label needs a go-shopify import (#6, #14).
- A scriptTag mutation in a file that merely has its own `type Mutation` (a resolver file) or a name containing "generated" (`regeneratedWidget.server.js`) is no longer skipped as a schema file. The content check applies to `.graphql` / `.gql` / `.json` and to files with no GraphQL operation; the name rule only to `*.d.ts`, `*.generated.*`, `__generated__/`, `schema.*`, `*introspection*` (#7).
- A conditional `expiring` is found from the head of the enclosing block (brace or indentation): JS `if` blocks, Python conditional expressions with `}` before `if`, Ruby `case` / `when`, `switch` (was: same or previous line only) (#10).
- `TOKEN_RAW_SESSION_USE` also fires for `prisma.session.find*` + `createAdminApiClient({ accessToken: session.accessToken })` (#11).
- `[network_access]` / `allowed_sources` written inside a `"""` or `'''` string is no longer a declaration (#14).
- `api_domain + "/oauth/access_token"` / `"%s/oauth/access_token"` in a file that builds an `/admin` base and mentions Shopify is recognised as the token endpoint (django-shopify) (#12).
- Code after a `//` inside a nested template literal on one line is no longer hidden by comment stripping (`${ }` is tracked) (#13).
- Workspace monorepo: refresh handling in a workspace package that the app depends on (`workspace:*`, `file:` / `link:`, or a dependency named like a package of the repo; transitive up to 5 levels) counts for the app; refresh that exists elsewhere in the repo makes `TOKEN_NO_REFRESH` MEDIUM, no refresh anywhere stays HIGH. This replaces the 0.6 rule that another app's refresh never counted (#9).

False HIGH

- `ScriptTag.create` / `.save` / `.update` inside error messages, prompts and markdown strings (Shopify/cli `embedded.ts`) is prose, not a write; the cascaded `NETWORK_ACCESS_MISSING` goes with it (#2).
- An endpoint constant used for redaction or logging (`const TOKEN_PATH = '/admin/oauth/access_token'`, `.includes(...)`, `startsWith`, `endsWith`, `indexOf`, `match`, `=== '...'`) is not a token request; a constant that is used as a fetch / post target in the same file still is, and that call is the one judged (#3).
- A body merged from a shared constant (`**TOKEN_PARAMS`, `{...X}`, `Object.assign`, `.merge(`, `array_merge(`) is resolved to the `expiring` in that constant (OK, or `0` is HIGH); unresolved is MEDIUM (#4).
- PHP `use Shopify\Auth\OAuth;` alone is not `OAuth::callback(`; the finding points at the call line (#8).
- An online PKCE flow (a `code_verifier` in the request and `associated_user` read in the same function) is online, not offline (Shopify/cli `token-client.ts`) (#12).
- A function that gets its token from a refresh-aware `getAccessToken(` (the kit's `TokenManager`) is not "raw" (guide 03's code no longer gets `TOKEN_RAW_SESSION_USE`); the header check is per function now (#11).

Wording

- The remix 6.0.5 / react-router 4.0.3 message says the release is "necessary, but not proven sufficient for the `invalid_grant` a retired refresh token returns" (react-router 4.0.6 `authenticate.webhook` only tolerates 401 `invalid_request`). `NETWORK_ACCESS_EXTENSION_ONLY` cites the Shopify CLI 5.0.0 changelog (`packages/app/CHANGELOG.md`, entry 5d5d91c) and stays marked unverified server-side (#15).

Performance (each with a test)

- `expiring: ` followed by hundreds of thousands of dots took 170 s: the captured value is capped at 200 characters and trimmed with a backwards loop (#16).
- pnpm importer lookup re-walked the importers section for every app (1,000 apps on a 9.4 MB lock took 76 s): an importer to range map is built once per lockfile (#17).
- The `aud` / `*_AUDIENCE` check ran a backtracking pattern on a 300-character window per endpoint match (about 3 s per MB): the identifier is read backwards and tested alone (#18).
- New regexes and walks (block conditional, constant resolution, merge resolution, TOML string spans, nested templates) are bounded, and a repeated-unit-plus-trigger fuzz test at about 1 MB covers them.

## 0.6.0

Fixes from two independent reviews and a security review, each with a regression test (`0.6 #N` in `test/scan.test.mjs`). No JSON key was removed or renamed; added: `warnings`, `skippedLockfiles`, finding codes `TOKEN_API_LIB_OLD` and `TOKEN_REFRESH_NOT_STORED`. Exit code `2` now also means "nothing to scan".

False HIGH

- Words inside strings are no longer code. GraphQL `scriptTagCreate` / `scriptTagUpdate` / `scriptTags` / `scriptTagDelete` count only inside an operation (`mutation { ... }`, `query`, an anonymous query document); Admin schema files (SDL with `type Mutation`, introspection JSON, codegen `*.types.ts` / `*generated*` / `__generated__/`) are skipped. The token endpoint counts only as a request target (a URL / path string), not in error messages, docstrings, heredocs or markdown strings. (Shopify/cli lost its false `SCRIPTTAG_GQL_WRITE`.)
- A JWT `aud` / `audience` / `*_AUDIENCE` value that names the token URL is not a token request (shopify-app-python, kyon147/laravel-shopify no longer report it).
- Undocumented shared-host wildcards (`*.vercel.app`, `*.cloudfront.net`, `*.blogspot.com`, ...) are MEDIUM "too broad", no longer HIGH "breaks the documented rules". HIGH stays for what the docs / CLI reject, including the storage hosts (`amazonaws.com`, `s3...`, `storage.googleapis.com`, `firebasestorage.googleapis.com`).
- `TOKEN_NO_REFRESH` is judged per app root and needs Shopify refresh context; a `refresh_token` in another vendor's file or another app no longer silences it.
- A locked version that does not satisfy the declared range (a hoisted copy for another workspace, a stale lockfile) is ignored; the range is judged instead.

False pass

- HIGH `TOKEN_AUTH_LIB` (was MEDIUM) for libraries whose current source never sends `expiring`: `@shopify/koa-shopify-auth` (archived), shopify-api-php `OAuth::callback`, ShopifyAPI Python `Session.request_token`, go-shopify `GetAccessToken` (checked December 2026). The last three need a file that mentions Shopify.
- `Shopify.Auth.beginAuth` / `validateAuthCallback` (shopify-api 5/6) is recognised: HIGH `TOKEN_LIB_CALL`. `@shopify/shopify-api` below 12.2.0 (the first release whose `tokenExchange` accepts `expiring`, from the shopify-app-js changelog) in an app that calls its auth directly: HIGH `TOKEN_API_LIB_OLD`.
- The endpoint without a leading slash (`"admin/oauth/access_token"`) is recognised.
- Monorepo: direct `auth.tokenExchange` / `auth.callback` checks are no longer switched off repo-wide by one template app; they are skipped only in the app that uses the template library.
- Two token requests close together are judged one by one (they were merged when neither sat in a call that held the body keys, which hid a missing `expiring`). A request is judged against its own function, and one `expiring=1` can approve only one request. `expiring` set under a condition (`if`, ternary, `&&`, postfix `if`) is MEDIUM.
- `TOKEN_RAW_SESSION_USE` also fires when the loaded session is passed to `new shopify.api.clients.Graphql({ session })` / `clients.Rest({ session })`; `unauthenticated.admin(` exempts only its own function.
- Library calls with `expiring: true` count towards `TOKEN_NO_REFRESH`. New MEDIUM `TOKEN_REFRESH_NOT_STORED`: `expiring=1` is sent but the file uses the access token and never reads or stores the refresh token.
- Nothing to scan: a folder with no readable files prints a `WARNING` line (and `warnings` in JSON) and exits `2`, not `0`.

Other

- A trailing `.` / `!` / `:` after the `expiring` value (`expiring=1.`) is dropped.
- `"network_access".allowed_sources = []` (quoted table key in a dotted key or inline table) counts as a declaration.

Performance and output

- `isConstDecl` was quadratic (a 159 KB line took 116 s); it now looks back 200 characters. Look-behind for the new context checks is bounded too.
- At most 20 `NETWORK_ACCESS_ENTRY` findings are listed per file, plus one `and K more` finding (a 240,000-entry list gave 240,001 findings). At most 5 generic poster request sites are kept per file, and `expiring` hits are collected once per file instead of once per site.
- Lockfiles are read and parsed once per scan (40 apps with a 19 MB bun.lock took 57 s), count against the byte budget (`skippedLockfiles`), and version lookups are capped at 2,000.

## 0.5.0

Fixes from an independent review and a second review, each with a regression test (`0.5 #N` in `test/scan.test.mjs`). No JSON key was removed or renamed; new finding codes and the `skippedKit` key were added.

Offline tokens

- Library calls: `shopify.auth.tokenExchange({ requestedTokenType: ...OfflineAccessToken })` and `shopify.auth.callback()` without `expiring: true` are now HIGH (`TOKEN_LIB_CALL`), not MEDIUM: the shopify-api library sends `expiring=0` unless it is set. With `expiring: true` they are INFO `TOKEN_EXPIRING_OK`; `expiring: false` is HIGH `TOKEN_EXPIRING_ZERO`; online-only exchanges are ignored; a variable token type or value stays MEDIUM. (Real repos: a public Next.js app is now HIGH; two apps that pass `expiring: true` are now OK.)
- Hand-rolled token requests are judged one by one, from the request's own call or nearby lines. One `expiring=1` no longer approves every request in the file, and a request whose body is built elsewhere in the file is MEDIUM, not OK.
- `grant_type: client_credentials` and non-Shopify RFC 8693 token exchanges (Okta and similar) are no longer reported as `TOKEN_NO_EXPIRING_PARAM`. The token-exchange URN counts only together with `/admin/oauth/access_token` or a Shopify token type. (Shopify/cli went from 6 to 3 HIGH; the rest are real: a ScriptTag rule text and one auth-code exchange.)
- `@shopify/shopify-app-express` 8.0.0 and later has `future.expiringOfflineAccessTokens` and is judged by the flag like Remix and React Router. Below 8.0.0: HIGH `TOKEN_EXPRESS_LIB_OLD` ("upgrade to 8.0.0"), same severity as a missing flag.
- Flag detection collects every match in an app, not just the first: any non-true value wins (`{ ...base, expiringOfflineAccessTokens: false }` is FALSE), and only matches inside a `future` object (or a variable named like it) count.
- New MEDIUM `TOKEN_RAW_SESSION_USE`: `loadSession` / `findSessionsByShop` with `.accessToken`, or a raw `X-Shopify-Access-Token` header, in app code. Expiring tokens work for about an hour, so background jobs written this way fail with 401 after the migration; use `unauthenticated.admin(shop)` or a refresh-aware token manager.
- Lockfiles: workspace root lockfiles are found by walking up to the scanned folder (never above it); pnpm importers are matched by the app's relative path (the old match took any importer); `bun.lock` (JSONC text) is parsed; yarn prefers the entry for the declared range.

ScriptTags and network access

- ScriptTag writes recognised: go-shopify `c.ScriptTag.Create(` / `Update(`, shopify-api-php `->post('script_tags', ...)`, laravel-shopify `'scripttags' => [[...]]` config (HIGH `SCRIPTTAG_RUBY_CONFIG`). They count as `network_access` triggers like the other writes.
- `allowed_sources` is validated against the positive grammar `^(https|wss)://(\*\.)?(label\.)+label(:port)?$` instead of a blocklist: single labels, `https://*.com`, trailing dot, empty host or label, underscores, query, fragment, userinfo, spaces, empty entry and ports outside 1-65535 are rejected. `*.co.uk`-style wildcards on public-suffix-like hosts are MEDIUM "too broad" (there is no public suffix list in the scanner). The bucket-path form is still accepted.
- TOML: `[ network_access ]` and `["network_access"]` headers, and `"""..."""` / `'''...'''` strings in `allowed_sources`.
- `[extensions.capabilities.network_access] allowed_sources` in `shopify.extension.toml`: reported as MEDIUM `NETWORK_ACCESS_EXTENSION_ONLY` (the documented place is `shopify.app.toml`; acceptance of the extension-level table is unverified), no longer HIGH missing; its entries are validated.

Scanning

- A folder holding a copy of the Kinetiq Cutover Kit (`LICENSE.md` starting `# Kinetiq Cutover Kit: License`, or `README.md` starting `# Kinetiq Cutover Kit`) is skipped, with an INFO line and `skippedKit` in JSON. Before, the kit's own extension toml gave a false HIGH `NETWORK_ACCESS_MISSING`.
- `__e2etests__`, `__e2e__`, `__test-helpers__`, `__test-helpers`, `test-helpers`, `__fixtures__` and `__snapshots__` are test folders. A path string `shopify-app.php` (for example in `.php-cs-fixer.dist.php`) no longer counts as laravel-shopify.
- `node scan.mjs ""` exits 64 instead of scanning the current folder.
- Memory: the per-match list of `expiring` hits is gone (counters and the first hits per app root remain). The README no longer says memory is flat: file contents are not kept, but the path list and the findings are.
- README: the test command is `node --test "test/**/*.test.mjs"` (the bare `test/` form fails on Node 22 and 24).

## 0.4.0

Fixes from three independent reviews (security, QA, architecture). Every item has a regression test.

Security and robustness

- Quadratic regexes removed: the ScriptTag REST path match (a 400 KB line of `script_tags/x` took 12 s), the `create_table "shops"` match in `db/schema.rb` (a newline-heavy 200 KB file took 30 s), the pnpm and yarn lockfile matches (a `yarn.lock` with the package key followed by blank lines took 17 s at 200 KB), and the whitespace/hyphen regex in the semver range parser. Lockfiles and `schema.rb` are now walked line by line; ranges longer than 200 characters are left unjudged.
- Every regex in the file was reviewed for nested or adjacent quantifiers over overlapping classes, `\s*` next to `\n`, and lazy matches across lines. This is a code review, not a proof. What is measured: the perf tests feed 900 KB to 1 MB hostile inputs (single lines of repeated trigger text, newline and blank-line floods, lockfiles, `package.json` ranges, TOML, `Gemfile.lock`) and require every scan to finish in under 1 s (the slowest case took under 0.2 s on the development machine).
- Scan limits: at most 20,000 files and 250 MB in total. Files beyond the limit are counted and reported in the text output and as `skippedByLimit` in JSON.
- Memory: file contents are no longer all held until the end. Files are listed first, then read one at a time (facts pass, findings pass); only small config files are kept. A test scans a repo larger than the Node heap.
- Lockfile reading (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) uses `lstat` and accepts only regular files inside the scanned folder with a 20 MB cap: a symlink pointing outside the repo, a FIFO or a device is never opened.
- Terminal escape injection: control characters (C0/C1, ESC/OSC, bidi overrides) in quoted values and file names are printed as `\xNN` / `\u{...}` in the text output. Quoted values are cut to 80 characters. `--json` also writes C1 controls, bidi overrides, zero-width characters and U+2028/2029 as `\uXXXX` (JSON.stringify leaves them raw). The README no longer claims findings quote only file names and line numbers.

Correctness

- ScriptTag write detection is structural and per usage: class-style writes (`ScriptTag.create` / `.save` / `.new`, `new ScriptTag(...)`), or a path-style usage (`script_tags.json`, `path: 'script_tags'`) inside a write call (a `post` / `put` / `patch` callee, a `'POST'` / `method: 'post'` value, a `body:` or `script_tag` payload key in that same call). A cleanup file with `ScriptTag.all/delete` next to `db.auditLog.create(`, `console.log('post-cleanup')` or `json({ body })` is `SCRIPTTAG_REST_READ` (LOW), no longer HIGH, and does not trigger `NETWORK_ACCESS_MISSING`. Genuine writes (REST POST to `script_tags.json`, `ScriptTag.create`, `scriptTagCreate`) are still HIGH.
- The comment stripper understands JS/TS regex literals, so a quote or backtick inside a regex no longer leaves a later `// future: { expiringOfflineAccessTokens: true }` comment active (that gave a false `TOKEN_FLAG_OK`).
- Unknown options (for example `--jsn`) and extra paths now exit 64 with the usage text on stderr.
- A copy of the scanner inside the scanned repo is skipped and listed (`skippedSelf`) instead of reporting HIGH findings against its own rule definitions.
- `SCRIPTTAG_SCOPE` fires only where a script-tag scope looks declared (config file, or near a `scopes` key), not when an error message names `read_script_tags` / `write_script_tags`.
- `NETWORK_ACCESS_ENTRY` for shared hosts such as `https://*.herokuapp.com` now suggests a host of your own; the S3 bucket advice stays for storage hosts only.

Maintenance

- Finding codes are exported constants (`ID`); the network-access check refers to the ScriptTag findings through them.
- Exit codes are exported (`EXIT`): 0 no HIGH, 1 HIGH, 2 runtime error, 64 usage error.
- Tests remove their temporary folders when they finish (they used to leave thousands of `scs-*` folders).
- `LF` line endings throughout; this file added.

## 0.3.0

- New network-access check (`NETWORK_ACCESS_MISSING`, `NETWORK_ACCESS_OK`, `NETWORK_ACCESS_ENTRY`) for `allowed_sources` in `shopify.app*.toml`, required from 2026-12-08.
- Library minimums for the webhook fix: `@shopify/shopify-app-remix` 6.0.5 and `@shopify/shopify-app-react-router` 4.0.3, with lockfile and range handling.
- `NETWORK_ACCESS_ENTRY` is HIGH (Shopify rejects the deploy); inline-table, dotted and quoted-key spellings of `allowed_sources` are recognised.
- MIT `LICENSE`.

## 0.2.0

- Offline-token checks (expiring offline access tokens) and ScriptTag checks, with per-app scoping in monorepos.
