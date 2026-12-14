# Changelog

## 0.12.0

Adds Shopify's ID token validation patch (announced 2026-12-09, seven app libraries). Two finding ids are new (`IDTOKEN_LIB_UNPATCHED`, `IDTOKEN_ISSUER_UNCHECKED`), in a new area `idtoken` with its own section in the text output. All other ids are unchanged and no JSON key was removed.

### What now exits 1 that did not in 0.11.0

- HIGH `IDTOKEN_LIB_UNPATCHED`: a Shopify app library below the first patched version (`@shopify/shopify-app-remix` 6.0.8, `@shopify/shopify-app-react-router` 4.0.6, `@shopify/shopify-app-express` 8.0.8, `@shopify/shopify-api` 15.1.4, Ruby `shopify_api` 16.4.1, Python `shopifyapp` 1.1.1, PHP `shopify/shopify-app-php` 1.1.1) in an app that also has a checkout or customer account UI extension. Custom apps are not exempt. Migration: upgrade the library and redeploy.

### New, exit code unchanged

- MEDIUM `IDTOKEN_LIB_UNPATCHED` for the same libraries in an app without such an extension or with `embedded = false`, for a devDependency and for a second, older `@shopify/shopify-api` next to a Shopify app library; INFO when the declared range can install a patched version and there is no lockfile.
- MEDIUM `IDTOKEN_ISSUER_UNCHECKED`: a hand-written ID token check in JavaScript / TypeScript, Ruby, Python or PHP without a comparison of `iss` with the shop's `/admin`, and a direct call of `decodeSessionToken()` of `@shopify/shopify-api` without one. That function does not check the issuer, also in the patched 15.1.4.

### Other changes

- The fixes of `TOKEN_REMIX_LIB_OLD`, `TOKEN_REACT_ROUTER_LIB_OLD` and `TOKEN_EXPRESS_LIB_OLD` recommend the patched versions (6.0.8, 4.0.6, 8.0.8). When these findings are reported has not changed.

## 0.11.0

Behaviour changes first. Two finding ids are new (`TOKEN_PRISMA_STORAGE_OLD`, `TOKEN_SESSION_STORAGE_OLD`), all others are unchanged, and no JSON key was removed.

### What now exits 1 that did not in 0.10.0

- HIGH `TOKEN_SESSION_STORAGE_OLD`: `@shopify/shopify-app-session-storage-postgresql`, `-mysql` or `-sqlite` below 6.0.0 (the lockfile's version, else a declared range that no version at or above 6.0.0 satisfies; a range that starts below 6.0.0 and can reach it is MEDIUM). Checked with `npm pack` of every major: 6.0.0 is the first version of each of the three with `refreshToken` in its code and migrations; 5.0.5 and everything before it have none. With expiring tokens every refreshed token is lost. The other storage packages are not checked.
- HIGH `TOKEN_AUTH_LIB` for any `osiset/laravel-shopify` in `composer.json` (0.10.0: MEDIUM "cannot see"). It is abandoned at v17.3.2 (2022-11-10, the last release on Packagist, marked abandoned in favour of `kyon147/laravel-shopify`), its OAuth client posts only `client_id`, `client_secret` and `code`, so it never requests an expiring token. A custom app keeps MEDIUM.
- A Remix or React Router app with a top-level `isCustomStoreApp: true` (or `api: { isCustomStoreApp: true }`) next to `distribution: AppDistribution.AppStore` is public, and an Express app with `distribution: "single_merchant"` is public: the library ignores that option, so the HIGH token findings stay HIGH.
- HIGH `TOKEN_REMIX_LIB_OLD` / `TOKEN_REACT_ROUTER_LIB_OLD` when `future.expiringOfflineAccessTokens: true` is set but the library declared or locked in that app is older than the first version that has the flag (`@shopify/shopify-app-remix` below 4.1.0, `@shopify/shopify-app-react-router` below 1.1.0): the option is ignored there and the app still requests non-expiring tokens. 0.10.0 printed INFO `TOKEN_FLAG_OK` for it. A range that can reach the flag version (`>=3.8.0`) is not judged, and a custom app keeps MEDIUM. The older-than-the-kit-minimum finding of the same library (6.0.5 / 4.0.3) stays MEDIUM when the flag version is met.
- shopify-api-node writes through a destructured or bracketed client are HIGH `SCRIPTTAG_REST` with `shopify-api-node` declared (0.10.0: no finding, exit 0): `const { scriptTag } = shopify; scriptTag.create(...)` and `shopify["scriptTag"].create(...)`, also `.update`. A destructuring from a handle that is clearly an ORM (`prismaClient`, `dbClient`, `knexClient`, `sequelize...`, `mongo...`) is not a Shopify client and is not reported.
- HIGH `TOKEN_PRISMA_STORAGE_OLD`: `@shopify/shopify-app-session-storage-prisma` below 8.0.0 (the lockfile's version, else a declared range that no version at or above 8.0.0 satisfies). Versions below 8.0.0 do not store `refreshToken` / `refreshTokenExpires`, so with expiring tokens every refreshed token is lost and API access ends after about an hour. Checked against the npm tarballs of 6.0.9, 7.0.0 and 7.0.3 (no mapping of either field) and 8.0.0 and 8.0.1 (both mapped), and against the package's CHANGELOG, whose 8.0.0 entry says refresh tokens and their expiration dates are now stored as part of the session. It applies when the package is declared and the app's code mentions `PrismaSessionStorage`; a declared package with no `PrismaSessionStorage` anywhere in the app's code (the app may keep sessions in its own storage) is MEDIUM. A range that starts below 8.0.0, can reach it and has no lockfile entry (`>=7.0.0`) is MEDIUM.
- `SCRIPTTAG_ORDER_STATUS` is found in a multi-line shopify-api-node payload (`shopify.scriptTag.create({` and the `display_scope` key on a later line). 0.9.0 and 0.10.0 read only the first line of such a payload.
- A `from shopify import (` list that spans lines and a PHP group `use Shopify\Rest\...\{ScriptTag, Shop};` now count as an import of the library, so a ScriptTag write through it is HIGH (MEDIUM before).
- `{ ...base, future: { unstable_newEmbeddedAuthStrategy: true } }` (a literal `future` after the last spread) is HIGH `TOKEN_FLAG_MISSING`: the literal `future` replaces whatever `base.future` holds. A spread after the literal `future`, or inside it, is still MEDIUM.
- A ScriptTag REST write through `admin.rest.resources.ScriptTag` (`new admin.rest.resources.ScriptTag({ session })` then `.save()`) is HIGH `SCRIPTTAG_REST` when the app declares only `@shopify/shopify-app-remix`, `@shopify/shopify-app-react-router` or `@shopify/shopify-app-express`. 0.9.0 and 0.10.0 counted only `@shopify/shopify-api` and `shopify-api-node`, so this write was MEDIUM and the missing `[network_access]` was MEDIUM with it. A missing `[network_access]` next to such a write is HIGH again.
- A dependency section that holds an extra before the library was cut short at the extra's `]`: `dependencies = ["uvicorn[standard]", "ShopifyAPI"]`, `install_requires=["requests[security]", "ShopifyAPI"]`. The library was then "not declared", and `TOKEN_AUTH_LIB` and `SCRIPTTAG_REST` stayed MEDIUM. The closing bracket is now found by counting brackets and skipping strings and comments. `gem('shopify_api')` with parentheses counts as a declaration again.
- A literal `shopifyApp({ ... })` without `future.expiringOfflineAccessTokens` is HIGH `TOKEN_FLAG_MISSING` again when the only spread is further down (`scopes: [...BASE, "x"]`, `webhooks: { ...handlers }`, `{ ...session }` in a hook, `billing: { ...PLANS }`). In 0.10.0 any spread made it MEDIUM `TOKEN_FLAG_DYNAMIC`. Only a name spread directly in the options (`{ ...base }`, `...baseConfig()`) or directly in `future` still does.
- A GraphQL `scriptTagCreate` / `scriptTagUpdate` is found again when the query string stands alone on its line after `[` or a `"query":` key (Python), before a `|>` (Elixir), or as a heredoc passed to a call (PHP `$client->query(` + `<<<QUERY`, Ruby `client.query(` + `<<~GRAPHQL`, and a Ruby call without parentheses). A string with a sentence in front of the operation, a heredoc that is printed (`puts`, `echo`) or named like text, and a docstring are still prose.
- An explicit `expiring` of 0 is HIGH `TOKEN_EXPIRING_ZERO` in a Go or C# struct literal that also holds `ClientSecret` and `Code` (`Payload{ ClientSecret: s, Code: code, Expiring: 0 }`). 0.9.0 and 0.10.0 looked for the field names `client_secret` and `code` only.
- `TOKEN_SESSION_NO_REFRESH_COLUMNS` is HIGH again for a `Session` model that comes after more than 200 other models in the schema.
- `SCRIPTTAG_ORDER_STATUS` is found when the object is kept on the instance: `self.tag.display_scope = "order_status"`, `this.tag.display_scope = ...`, `@tag.display_scope = ...`.
- A ScriptTag write whose chain Prettier split over lines is found: `this.shopify.scriptTag` + newline + `.create({ ... })` (shopify-api-node), and go-shopify's `client.ScriptTag.` + newline + `Create(ctx, tag)`. 0.10.0 read `.scriptTag.create(` only without a line break, so the call was missed (no finding at all).
- A TypeScript type annotation before the constructor does not hide the object: `const tag: ScriptTag = new admin.rest.resources.ScriptTag({ session }); tag.src = ...; await tag.save(...)` is HIGH `SCRIPTTAG_REST` again.
- `SCRIPTTAG_ORDER_STATUS` is found when the display scope is set with a ternary that continues on the next lines (`tag.display_scope = cond` + newline + `? "order_status"` + newline + `: "online_store"`).

### What no longer exits 1 (HIGH became MEDIUM, or is not reported)

- Custom apps. The option that makes an app custom is the one its own library reads. `@shopify/shopify-app-remix` and `@shopify/shopify-app-react-router` read only the top-level `distribution` (`AppDistribution.ShopifyAdmin` or the string `"shopify_admin"`; the libraries map only this value to `isCustomStoreApp`, and counting `AppDistribution.SingleMerchant` / `"single_merchant"` as custom too is this scanner's own rule, not a Shopify or library mapping). `@shopify/shopify-app-express` reads `api: { isCustomStoreApp: true }`, which it passes to `shopifyApi`. For an app without `shopifyApp()`, `shopifyApi({ isCustomStoreApp: true })` counts. An option of another library is ignored: a top-level `isCustomStoreApp` in a Remix `shopifyApp()` (the library overrides it from `distribution`), `api: { isCustomStoreApp }` in a Remix `shopifyApp()` and `distribution` in an Express `shopifyApp()` leave the app public. When every `shopifyApp()` call of an app is custom, every token finding of that app is MEDIUM, not HIGH: all `TOKEN_*` ids, among them `TOKEN_FLAG_MISSING`, `TOKEN_FLAG_FALSE`, `TOKEN_EXPIRING_ZERO`, `TOKEN_API_LIB_OLD`, `TOKEN_EXPRESS_LIB_OLD`, and `TOKEN_SESSION_NO_REFRESH_COLUMNS` (0.10.0 exited 1 on each of these in a custom app), and `TOKEN_PRISMA_STORAGE_OLD` and `TOKEN_SESSION_STORAGE_OLD`, which are new in 0.11.0, follow the same rule. The `*_LIB_OLD` findings carry the custom-app note and no public-app deadline line. The message says: this applies to public apps and to custom apps created on or after 2026-12-01; custom apps created before then can keep non-expiring tokens. ScriptTag and network-access findings are unchanged (the ScriptTag deadlines apply to every app). Only the top-level options are read (not a hook body or a nested option), and a public app that also holds a custom-configured `shopifyApp()` call elsewhere stays public; a custom app of another stack (Ruby, PHP, Go, hand-written OAuth) is not recognised and keeps its HIGH.
- A folder whose name contains `node_modules` (`----node_modules-233`) is vendored code and is skipped: a `scriptTagCreate` in a bundle under it (`.vite/deps/chunk.js`) no longer gives HIGH `SCRIPTTAG_GQL_WRITE`.
- A ScriptTag instance that is only deleted or reloaded is not a write: `const tag = new admin.rest.resources.ScriptTag({ session }); tag.id = id; await tag.delete();` (also `tag.reload()`, Ruby `ScriptTag.new` + `destroy`, Python `shopify.ScriptTag()` + `destroy()`) is LOW `SCRIPTTAG_REST_READ`. A constructor counts as a write when the object is saved right away (`new X.ScriptTag({...}).save()`), is built from a payload (`src`, `event`, `display_scope`), or is saved or filled in later through the variable it is assigned to (`tag.src = ...`, `tag.save()`, also a `.save()` that Prettier moved to the next line). 0.10.0 made `new shopify.rest.ScriptTag({ session })` plus `.delete()` HIGH (with `@shopify/shopify-api`).
- `new PrismaSessionStorage(prisma, { tableName })` (shorthand) is a table name the scanner cannot read: MEDIUM, like a variable. A `Session` model is HIGH when any `PrismaSessionStorage` call of the app takes the default table (the first 0.11 build said MEDIUM as soon as another call took its options from a variable).
- A `shopifyApp({...})` example inside a JSON or YAML data file (a docs file generated from a library) is not the app's configuration: no `TOKEN_FLAG_MISSING`.
- A validation set or a type that lists the scopes (`_VALID = {"ONLINE_STORE", "ORDER_STATUS"}`, `Literal["ONLINE_STORE", "ORDER_STATUS"]`) is not an `order_status` scope.
- `...configs[env]` (a member access with an index) and a spread that follows a regex literal containing a quote are name spreads that can hold the flag: MEDIUM `TOKEN_FLAG_DYNAMIC`, as for `...base`. A quoted `"future": { ...FLAGS }` too.
- The receiver decides whether `.scriptTag.create(` / `.scriptTag.update(` is the shopify-api-node call. `prisma.scriptTag.create({ data })`, `db.scriptTag.update({ where })`, `db.scriptTag.create({ shop, src })` (Sequelize), `models.scriptTag.create(...)` (the app's own table, named like a database handle: `db`, `models`, `prisma`, `sequelize`, `repo`, `knex`, `mongo`...) are MEDIUM `SCRIPTTAG_REST` (and `NETWORK_ACCESS_MISSING` MEDIUM), also with `shopify-api-node` declared. A receiver named like the library's client (`shopify`, `client`, `api`) or a `new Shopify(...)` of the file stays HIGH, also in a file that uses Prisma; another or no receiver is HIGH when the file imports `shopify-api-node`, MEDIUM when it uses Prisma without importing it. A Go Ent call `client.ScriptTag.Create().SetSrc(...)` has no argument and is MEDIUM; go-shopify's `c.ScriptTag.Create(ctx, tag)` stays HIGH.
- An import that renames the class (`import type { ScriptTag as X } from "@shopify/shopify-api/..."`, `use Shopify\Rest\...\ScriptTag as X;`, `from shopify import ScriptTag as X`) no longer makes the app's own bare `ScriptTag` the library's: MEDIUM.
- `new PrismaSessionStorage(prisma, storageOptions)` (options in a variable, or `{ ...opts }`) no longer means the table `session`. Every model with "session" in its name that lacks the refresh columns is MEDIUM `TOKEN_SESSION_NO_REFRESH_COLUMNS`, as for a `tableName` that is not a string literal (0.10.0 described this and did not do it for a model of another name). A `}` inside an `@default("{}")` before `refreshToken` no longer ends the model early, so that model is not reported.
- `ShopifyAPI::Context.setup(**OPTS)` and `ShopifyAPI::Context.setup(opts)` with no `expiring_offline_access_tokens` anywhere in the app are MEDIUM `TOKEN_RUBY_FLAG_DYNAMIC` (0.10.0: HIGH `TOKEN_RUBY_FLAG_MISSING`), like a JavaScript config that arrives through a variable or a spread. A literal list of keywords without the flag is still HIGH.
- `{ order_status: order.financial_status }` (a key) near a ScriptTag write is not an `order_status` scope.
- A template literal that starts with a sentence before a quoted `mutation { scriptTagCreate ... }` (a prompt) is not reported.
- `kyon147/laravel-shopify` below v25.2.0 is MEDIUM (not HIGH) `TOKEN_AUTH_LIB` when the app seems to replace the package's install step: a PHP class that extends the package's `ShopifyApp\Actions\InstallShop` (also through a `use ... as Alias`), a container binding over `ShopifyApp\Actions\InstallShop::class`, or a hand-written code exchange that sends `expiring=1` in a PHP file of the project. The message says to check every install path requests expiring tokens. Without any of these it stays HIGH. At 25.2.0 or later the opt-in rules are unchanged.
- `@shopify/shopify-app-session-storage-prisma` below 8.0.0 is MEDIUM (HIGH when the app's code mentions `PrismaSessionStorage`): a declared package that no code of the app references may be unused (the app can keep sessions in its own storage).

### New

- MEDIUM `TOKEN_RAW_SESSION_USE` for JavaScript / TypeScript: `new Session({ ..., accessToken: row.access_token })` (a value read from a stored row, a record or a model: `.access_token`, `.accessToken`, `.token`, `['access_token']`; not a literal, `process.env`, a config or a response) in a function that does not refresh (`unauthenticated.admin(`, `auth.refreshToken(`, ...). Only the call's own arguments are read; a token handed over in another variable is not followed.
- MEDIUM `TOKEN_RAW_SESSION_USE` for Ruby: a session built from the stored token column (`access_token: shop.shopify_token`, `:access_token => ...shopify_token`) in a method that does not call `with_shopify_session`. The text output lists raw stored tokens in Python, PHP, Go, Java and Kotlin under "Not checked".

### Other fixes

- A ScriptTag write whose path sits inside a URL helper is found: `fetch(adminUrl(shop, 'script_tags.json'), { method: 'POST', body })`, `axios.post(adminUrl(...), { script_tag })`, Python `requests.post(admin_url(...), json={"script_tag": ...})`, `fetch(new URL('script_tags.json', base), { method: 'POST' })`, and a helper assigned to a name (`const url = adminUrl(...); fetch(url, { method: 'POST' })`). It is MEDIUM `SCRIPTTAG_REST` (plain HTTP); 0.10.0 judged only the innermost call and reported LOW `SCRIPTTAG_REST_READ` ("probably a read or a cleanup"). The calls around the path are judged up to three levels; a read or a delete stays LOW.
- A token-exchange URN that Prettier moved below `const X =` (the string alone on the next line) is a name for the value, like the one-line form: no `TOKEN_NO_EXPIRING_PARAM`. A URN that is the value of a key on its own line (`grant_type:` + newline + the string) is still a request.
- The matched text quoted in a ScriptTag message no longer ends inside an open quote (`(path: 'script_tags)`): a cut match gets an ellipsis.
- The `kyon147/laravel-shopify` and `osiset/laravel-shopify` texts no longer send the reader to the package README. The flag `expiring_offline_tokens` needs 25.2.0 or later (recommended: 25.2.2 or later on 25.x, 26.1.2 or later on 26.x, 27.2.1 or later on 27.x: 25.2.1, 26.1.1 and 27.1.3 fix security advisory GHSA-vj26-42vf-4x4v, and 25.2.2, 26.1.2 and 27.2.1 fix the billing return that failed after that security release). Stored tokens are migrated with the library's own command, `php artisan shopify-app:migrate-expiring-offline-tokens`, which exists from v27.0.0 (PHP ^8.2, Laravel ^12 or ^13; it needs the flag on); another migrator, the Kinetiq token tool included, must not run alongside it, because the library stores the refresh token encrypted. With 25.x or 26.x and the flag on, the INFO line says that stored tokens still need migrating and that the command exists from v27.0.0 only. Checked on GitHub, December 2026.
- `TOKEN_SESSION_STORAGE_OLD` and `TOKEN_PRISMA_STORAGE_OLD` no longer say "6.0.0 or later" / "8.0.0 or later": the fix names the storage major that matches `@shopify/shopify-api` (checked with `npm view` peer dependencies: PostgreSQL, MySQL and SQLite 6.x for ^13, 7.x for ^14, 8.x for ^15, PostgreSQL also 9.x; Prisma 8.x for ^12, 9.x for ^13, 10.x for ^14, 11.x for ^15). The PostgreSQL fix adds that 9.x refuses to start under `NODE_ENV=production` without TLS that verifies the certificate and host name (`sslmode=verify-full`, an `ssl` option with your CA, or `allowInsecureConnection: true` on a network you trust).
- `TOKEN_EXPRESS_LIB_OLD` says that `@shopify/shopify-app-express` 8.0.0 added `future.expiringOfflineAccessTokens` and that from 7.0.0 the package needs Express 5 as a peer (`express ^5.0.0`; checked with `npm view` and the tarballs). `TOKEN_RAW_SESSION_USE` in an Express app points to `shopify.ensureValidOfflineSession(shop)` (8.x, needs the flag) instead of `unauthenticated.admin`.
- The ScriptTag write fixes (`SCRIPTTAG_REST`, `SCRIPTTAG_GQL_WRITE`) of an app created in the Shopify admin (`distribution: ShopifyAdmin`, `isCustomStoreApp`) say that such an app cannot use theme app extensions and that the script moves into the theme, instead of "app embed block". A single-merchant app made in the Partner Dashboard keeps the app embed advice.
- shopify-api-node writes `const { scriptTag } = shopify; scriptTag.create(...)` and `shopify["scriptTag"].create(...)` (also `.update`) are found (HIGH with `shopify-api-node` declared). A bare `scriptTag.create(` counts only after that destructuring from a Shopify client, never for a Prisma model.
- A match quoted in a finding message has its white space collapsed (`.scriptTag .create(`, no raw line break).
- Identical findings (same id, file and line) that two `shopifyApp()` files produced are reported once. A folder whose name contains `node_modules` (`----node_modules-233`) is vendored code and skipped.
- A regex literal that holds a quote (`.replace(/'/g, "")`) in the options of `shopifyApp()` no longer breaks the reading of `api: { isCustomStoreApp: true }`.
- Performance: the import check for `ScriptTag` ran over the whole file once per usage; a 1 MB file with 500 usages took about 30 seconds. It runs once per file (about 0.1 s).
- A chain of about 9,000 nested folders ended the scan with a stack overflow (exit 2); the app folder lookup is a loop now.
- README: the Remix / React Router minimums are called "the minimum the kit uses". The kit-folder wording was shortened.
- Performance: the import regex for Python (`from shopify import ... ScriptTag`) read to the end of the line from every `from shopify import` on a single very long line; it is bounded now (400 characters), so a 960 KB line takes well under a second.
- `NETWORK_ACCESS_MISSING` stays HIGH for a custom app, and its message says why: Shopify requires the declaration for custom apps installed on stores outside the developer's own organization, which is the usual case for an app built for a client.
- `SCRIPTTAG_GQL_WRITE` and `SCRIPTTAG_REST` point at the `SCRIPTTAG_ORDER_STATUS` finding in their fix text when the write sets the order status display scope (an app embed block cannot render on that page).
- `TOKEN_RAW_SESSION_USE` no longer reports the `loadSession` / `findSessionsByShop` method of an app's own session storage, nor an `X-Shopify-Access-Token` header whose token was just read from the OAuth response (`response.data.access_token`).

Migration note for CI users (from 0.10.0): a build that passed on 0.10.0 can fail now on the first group above (`@shopify/shopify-app-session-storage-prisma` below 8.0.0, `@shopify/shopify-app-session-storage-postgresql` / `-mysql` / `-sqlite` below 6.0.0, `osiset/laravel-shopify` in `composer.json`, a Remix or React Router library older than the flag with the flag set, shopify-api-node writes through a destructured or bracketed client, REST resources of the template packages, dependency sections with extras, a nested spread, a literal `future` after a spread, own-line GraphQL strings, Go / C# `Expiring: 0`, a `Session` model after 200 others, `order_status` on `self` / `this` or in a multi-line shopify-api-node payload, a parenthesised or grouped import). A build that failed on 0.10.0 for one of `SCRIPTTAG_REST`, `SCRIPTTAG_GQL_WRITE`, `NETWORK_ACCESS_MISSING`, `TOKEN_SESSION_NO_REFRESH_COLUMNS`, `TOKEN_RUBY_FLAG_MISSING`, `TOKEN_FLAG_MISSING`, `TOKEN_FLAG_FALSE`, `TOKEN_EXPIRING_ZERO`, `TOKEN_API_LIB_OLD`, `TOKEN_EXPRESS_LIB_OLD` or `SCRIPTTAG_ORDER_STATUS` can pass now for one of the cases in the second group (a custom app, a vendored `node_modules`-named folder, an instance that is only deleted, a model of the app's own, prose). Most of them are MEDIUM now with the same id, file and line; these are not: `TOKEN_RUBY_FLAG_MISSING` for `Context.setup(**OPTS)` becomes `TOKEN_RUBY_FLAG_DYNAMIC`, an instance that is only deleted becomes `SCRIPTTAG_REST_READ` (LOW), and the `@default("{}")` model, the `order_status` key, a validation set of scopes, a prompt template and a bundle in a `node_modules`-named folder (which would have been `SCRIPTTAG_GQL_WRITE`) are not reported at all. To keep failing on the MEDIUM ones, check the JSON, for example `node kinetiq-cutover-scan.mjs . --json | jq -e '[.findings[] | select(.severity == "medium" and (.id | test("^(SCRIPTTAG_REST|NETWORK_ACCESS_MISSING|TOKEN_SESSION_NO_REFRESH_COLUMNS|TOKEN_RUBY_FLAG_DYNAMIC|TOKEN_FLAG_MISSING|TOKEN_FLAG_FALSE|TOKEN_EXPIRING_ZERO|TOKEN_API_LIB_OLD|TOKEN_EXPRESS_LIB_OLD|TOKEN_PRISMA_STORAGE_OLD|TOKEN_SESSION_STORAGE_OLD|TOKEN_AUTH_LIB)$")))] | length == 0'`; it also fails on MEDIUM findings of these ids that 0.10.0 already reported as MEDIUM, and a node_modules-named bundle is not reported at all, so no JSON check can keep it.

## 0.10.0

Behaviour changes first. Finding ids are unchanged, and no JSON key was removed.

### What now exits 1 that did not in 0.9.0

- GraphQL `scriptTagCreate` / `scriptTagUpdate` (HIGH), `scriptTagDelete` (INFO), the `scriptTags` query (LOW) and an `order_status` scope inside them were missed when the query string stood alone on its line, which is how Shopify's template and Prettier write `admin.graphql(` with an argument (the template literal on the next line, or a Python `"""` string passed to a call). 0.9.0 read such a string as a docstring and dropped the operation, so a build with a real `scriptTagCreate` exited 0. 0.8.0 found it. A string on its own line is now a docstring only in Python and Elixir, and not when the text before it ends with `(`, `,` or `=`; a JavaScript or TypeScript template is never a docstring.
- `SCRIPTTAG_ORDER_STATUS` is found again where the object is filled in after it is created: Ruby `tag = ShopifyAPI::ScriptTag.new(session: s)` followed by `tag.display_scope = "order_status"`, the same with Python `shopify.ScriptTag()` and with `new shopify.rest.ScriptTag({ session })`. The payload of a class-style write is its call arguments (or the rest of the statement when there are no parentheses) plus the lines that set attributes on the variable it is assigned to; the old fixed 1,200-character window that could pick up an unrelated `{ order_status: ... }` in another method is gone.
- A folder is no longer skipped as "the Kinetiq kit" because its `README.md` starts with `# Kinetiq Cutover Kit`. It has to be the exact line `# Kinetiq Cutover Kit x.y.z` plus the kit's own layout (`tokens/src/migrate.mjs` and a `scripttags/` folder). A README that only starts that way no longer hides an app folder.

### What no longer exits 1 (HIGH became MEDIUM, or is not reported)

- A bare `ScriptTag.create(` / `.save` / `new ScriptTag(...)` / `ScriptTag::create(` is usually the app's own database model (Mongoose, ActiveRecord, Eloquent). It is `SCRIPTTAG_REST` MEDIUM unless the receiver is qualified by a library (`shopify.scriptTag.create(`, `ShopifyAPI::ScriptTag`, `shopify.rest.ScriptTag` / `resources.ScriptTag`, `shopify.ScriptTag`, go-shopify `c.ScriptTag.Create(`, the PHP `Shopify\Rest\...\ScriptTag`) or `ScriptTag` is imported from the library, and the library is declared.
- `TOKEN_SESSION_NO_REFRESH_COLUMNS` is HIGH only for the Prisma model that `PrismaSessionStorage` is given (`tableName`, default `session`). A `model Session` in an app without `PrismaSessionStorage` is MEDIUM; with `PrismaSessionStorage` on another model it is not reported; a `tableName` that is not a string literal is MEDIUM.
- `TOKEN_FLAG_MISSING` becomes MEDIUM `TOKEN_FLAG_DYNAMIC` when `shopifyApp(...)` gets a variable or an imported config (`shopifyApp(config)`) or the options hold a spread of a name (`future: { ...FLAGS }`, `{ ...appConfig }`). A literal object, also with the template's `...(cond ? {...} : {})`, is still judged.
- `SCRIPTTAG_RUBY_CONFIG` is only looked for in `.rb` files (`config.script_tags =`) and, for PHP, in `config/shopify-app.php`; a `'script_tags' => [...]` array in a controller is data.
- A library counts as declared only when a dependency section names it: `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies` and the package's own `name` (`package.json`); `require`, `require-dev` and `name` (`composer.json`); `gem` lines (Gemfile), `add_dependency` lines (gemspec); `[project] dependencies`, the poetry dependency tables, `[packages]` / `[dev-packages]` (Pipfile), `install_requires`. A name in `keywords`, a description or `[project.optional-dependencies]` no longer makes `TOKEN_AUTH_LIB`, `SCRIPTTAG_REST` or the other library rules HIGH.
- `TOKEN_RUBY_FLAG_MISSING` / `TOKEN_RUBY_FLAG_FALSE` count `ShopifyApp` only as code (`ShopifyApp::`, `ShopifyApp.configure`), not as a string such as `APP_NAME = "ShopifyApp"`.
- `NETWORK_ACCESS_MISSING` is MEDIUM (instead of absent) when the only trigger is a MEDIUM ScriptTag write.

### Other fixes

- The truncation warning says how many files were skipped by class ("N code files skipped, M manifest / config files skipped, K data files skipped") and no longer claims the skipped files are mostly data; the size is shown in KB or bytes below 1 MB instead of "(0 MB)". JSON `skippedByLimit` gains `manifests`, `code` and `data`.
- Performance: finding the app folder of a file walked every app folder for every call (a generated monorepo of 4,000 apps took 40 s). Each folder is now resolved once.
- README: the `TOKEN_NO_REFRESH` sentence in the blind spots list said HIGH; it is MEDIUM. `composer.lock` is read only for the `kyon147/laravel-shopify` version, not as a general declaration. The kit-folder wording was shortened. The react-router 4.0.3 minimum is described as the scanner's own minimum (not verified as Shopify's fix), the custom-app wording of the 2026-12-08 deadline notes that Shopify's pages differ, and an unverified pull request number for laravel-shopify was removed.

Migration note for CI users (from 0.9.0): a build that failed on `SCRIPTTAG_REST`, `TOKEN_SESSION_NO_REFRESH_COLUMNS`, `TOKEN_FLAG_MISSING`, `SCRIPTTAG_RUBY_CONFIG`, `TOKEN_AUTH_LIB`, `TOKEN_RUBY_FLAG_MISSING` / `TOKEN_RUBY_FLAG_FALSE` or `NETWORK_ACCESS_MISSING` for one of the cases above now exits 0, and the finding is MEDIUM with the same id, file and line, except three cases: `TOKEN_FLAG_MISSING` appears as `TOKEN_FLAG_DYNAMIC`, a `TOKEN_SESSION_NO_REFRESH_COLUMNS` for a model that is not the session table, and a `SCRIPTTAG_RUBY_CONFIG` outside a config file are not reported at all. To keep failing on them, check the JSON, for example `node kinetiq-cutover-scan.mjs . --json | jq -e '[.findings[] | select(.severity == "medium" and (.id | test("^(SCRIPTTAG_REST|TOKEN_SESSION_NO_REFRESH_COLUMNS|TOKEN_FLAG_DYNAMIC|NETWORK_ACCESS_MISSING|TOKEN_AUTH_LIB|TOKEN_RUBY_FLAG_MISSING|TOKEN_RUBY_FLAG_FALSE)$")))] | length == 0'`; it also fails on MEDIUM findings of these ids that 0.9.0 already reported as MEDIUM. Builds that passed on 0.9.0 can now fail: the first group above (GraphQL operations on their own line, `order_status` set on a variable, a folder with a README line only) is HIGH again.

## 0.9.0

HIGH (exit code 1) is now reserved for verdicts the scanner can reach without following code flow. Everything that depends on following code flow (a hand-written token request and whether it sends `expiring`, a body built from variables, helpers or merges, an endpoint kept in a constant or a URL builder, refresh detection, a REST write through a URL variable) is reported as MEDIUM, "check by hand", with a message that says what could not be determined. Finding ids are unchanged; only some severities moved. JSON keys are unchanged; added: `truncated`, `truncationWarnings`, `limits`, `coverage.truncated` and `skippedByLimit.capped`.

### What is still HIGH

- A template or library flag that is missing or `false`: `shopifyApp()` without `future.expiringOfflineAccessTokens: true` (`TOKEN_FLAG_MISSING`, `TOKEN_FLAG_FALSE`), `@shopify/shopify-app-express` below 8 (`TOKEN_EXPRESS_LIB_OLD`), `kyon147/laravel-shopify` below 25.2 or with `expiring_offline_tokens` off, the Ruby `ShopifyAPI::Context.setup` flag (see the table).
- A library or version known to be unable to request expiring tokens, found in a dependency manifest or lockfile together with the call that uses it: `@shopify/shopify-api` below 12.2 (`TOKEN_API_LIB_OLD`), the shopify-api 5/6 `Shopify.Auth.*` calls, `@shopify/koa-shopify-auth`, shopify-api-php `OAuth::callback(`, ShopifyAPI Python `Session.request_token`, go-shopify `GetAccessToken`, SocialiteProviders Shopify, and the `gopkg.in/dommmel/go-shopify.v2` fork (`app.AccessToken(`; new in this release: 0.8.0 did not recognise it).
- An explicit literal `expiring` of `0`, `false` or `"0"` in a token request body (`TOKEN_EXPIRING_ZERO`).
- A Prisma `Session` model, or a Ruby `shops` table, without the refresh-token columns.
- A GraphQL `scriptTagCreate` / `scriptTagUpdate` mutation inside a real operation: a `gql` template, a `.graphql` file, a query string that is assigned or passed to a call. The same words in a docstring, an Elixir `@moduledoc` / `@doc`, a heredoc or an error message are not reported.
- A REST ScriptTag write through a library write API whose library is declared as a dependency: `shopify-api-node` `.scriptTag.create(`, `ShopifyAPI::ScriptTag.new` / `.create` / `.save` with `shopify_api` in the Gemfile, go-shopify `ScriptTag.Create(`, the Python `shopify.ScriptTag` with ShopifyAPI in the requirements, `@shopify/shopify-api` REST resources, `config.script_tags` of `shopify_app`.
- `SCRIPTTAG_ORDER_STATUS`, only when the `order_status` display scope sits inside a ScriptTag write payload.
- `[network_access]` missing or invalid in `shopify.app*.toml` when a structural trigger exists: a theme app extension, an app proxy, the `write_themes` scope, a web pixel with `write_open_pixels`, or a HIGH ScriptTag write.

### Severity changes

| Finding id | 0.8.0 | 0.9.0 |
| --- | --- | --- |
| `TOKEN_NO_EXPIRING_PARAM` (hand-written request with a visible body and no `expiring`) | HIGH | MEDIUM |
| `TOKEN_NO_REFRESH` (expiring tokens, no refresh found) | HIGH when nothing in the app refreshed, MEDIUM otherwise | MEDIUM |
| `TOKEN_LIB_CALL` (`shopify.auth.tokenExchange(` / `.callback(` without a visible `expiring: true`) | HIGH | MEDIUM |
| `TOKEN_LIB_CALL` (`Shopify.Auth.beginAuth(` / `validateAuthCallback(`, shopify-api 5/6) | HIGH | HIGH with `@shopify/shopify-api` in a `package.json` of the folder or above, MEDIUM without |
| `TOKEN_AUTH_LIB` (koa-shopify-auth, shopify-api-php, ShopifyAPI Python, SocialiteProviders) | HIGH from the call alone | HIGH with the library declared in a manifest (`package.json`, `composer.json`, requirements, `pyproject.toml`...), MEDIUM without |
| `TOKEN_AUTH_LIB` (go-shopify `GetAccessToken`, `kyon147/laravel-shopify`) | HIGH | HIGH (unchanged) |
| `TOKEN_AUTH_LIB` (`dommmel/go-shopify` fork) | not reported | HIGH |
| `TOKEN_EXPIRING_ZERO` through a merged object, or an `expiring: 0` not shown to be in the request body | HIGH | MEDIUM (reported as `TOKEN_EXPIRING_UNCERTAIN`) |
| `TOKEN_EXPIRING_ZERO` (literal in the request body, in a library call, or next to a code and the client secret) | HIGH | HIGH (unchanged) |
| `TOKEN_RUBY_FLAG_MISSING`, `TOKEN_RUBY_FLAG_FALSE` | HIGH | HIGH when the app obtains tokens through `ShopifyAPI::Auth::Oauth`, `ShopifyAPI::Auth::TokenExchange` or `shopify_app`, MEDIUM when `Context.setup` only configures a GraphQL / REST client |
| `TOKEN_SHOPS_NO_REFRESH_COLUMNS` | HIGH | same rule as the Ruby flag |
| `SCRIPTTAG_REST` | HIGH | HIGH for a library write API of a declared dependency, MEDIUM for an HTTP call to `script_tags.json` or a URL kept in a variable |
| `SCRIPTTAG_RUBY_CONFIG` | HIGH | HIGH when `shopify_app` (Ruby) or laravel-shopify (PHP) is declared, MEDIUM otherwise |
| `SCRIPTTAG_ORDER_STATUS` | HIGH next to any ScriptTag usage in the file | HIGH only inside a ScriptTag write payload; not reported for a read, a cleanup, a docstring or an unrelated key |
| `NETWORK_ACCESS_MISSING` | HIGH, a ScriptTag usage of any kind was a trigger | HIGH, but only a HIGH ScriptTag write is a trigger (a MEDIUM write no longer is) |
| `SCRIPTTAG_GQL_WRITE` | HIGH | HIGH (unchanged); prose no longer matches |

Unchanged: `TOKEN_FLAG_MISSING`, `TOKEN_FLAG_FALSE`, `TOKEN_EXPRESS_LIB_OLD`, `TOKEN_API_LIB_OLD`, `TOKEN_SESSION_NO_REFRESH_COLUMNS`, `NETWORK_ACCESS_ENTRY`, and every MEDIUM, LOW and INFO finding.

Migration note for CI users (from 0.8.0): a build that failed on one of the HIGH rows above that moved to MEDIUM now exits 0 and lists the finding as MEDIUM, with the same id, file and line, except in three cases: `TOKEN_EXPIRING_ZERO` through a merged object is now reported as `TOKEN_EXPIRING_UNCERTAIN`; `NETWORK_ACCESS_MISSING` is not reported at all when its only trigger is a MEDIUM ScriptTag write (0.10.0 reports it as MEDIUM again); and `SCRIPTTAG_ORDER_STATUS` is not reported outside a write payload. To keep failing on the ids that moved from HIGH to MEDIUM in 0.9.0, check the JSON, for example `node kinetiq-cutover-scan.mjs . --json | jq -e '[.findings[] | select(.severity == "medium" and (.id | test("^(TOKEN_NO_EXPIRING_PARAM|TOKEN_NO_REFRESH|TOKEN_LIB_CALL|TOKEN_AUTH_LIB|TOKEN_RUBY_FLAG_MISSING|TOKEN_RUBY_FLAG_FALSE|TOKEN_SHOPS_NO_REFRESH_COLUMNS|SCRIPTTAG_REST|SCRIPTTAG_RUBY_CONFIG|TOKEN_EXPIRING_UNCERTAIN)$")))] | length == 0'`. `TOKEN_EXPIRING_UNCERTAIN` and `TOKEN_ENDPOINT_UNRESOLVED` were already MEDIUM in 0.8.0 (a build that passed on 0.8.0 with them still passes without them in the filter; the filter above keeps `TOKEN_EXPIRING_UNCERTAIN` only because a merged `expiring: 0` moved there). A MEDIUM finding is a place to check by hand, not a verdict that the code is wrong.

### Fixes

- Performance: the SocialiteProviders `getTokenUrl()` check was quadratic (a 990 KB file took more than a minute). Its quantifiers are bounded and it only runs on a file that contains `getTokenUrl`. Four more patterns that scanned to the end of the file for every start position (a Go import path, the kit token-manager path, the Prisma `Session` model body, a client built from a session) are bounded too.
- A truncated scan is announced. When the file or byte budget (20,000 files, 250 MB) leaves files out, the result carries `truncated: true`, the text output and stderr print a `WARNING: Scan truncated` line, and the text output never prints "No finding of any severity" for it without saying so. Files are now read in the order manifests and config, code, data (json, yaml, csv, sql, `migrations/`), so a repository with a lot of generated data no longer pushes its application code out of the scan (a monorepo's `migrations/meta/*.json` snapshots used to be read before its source). The exit code is still 0 or 1 by the HIGH rule.
- An exported endpoint constant (`export const URL = '/admin/oauth/access_token'`) that its own file only compares and another file sends is reported at its declaration (MEDIUM `TOKEN_ENDPOINT_UNRESOLVED`) instead of being dropped.
- A reported endpoint constant no longer makes the output also say "no code that requests Shopify access tokens was recognised".
- Findings point at the line that matters: the call that writes a ScriptTag (not the line that names the URL, and a URL variable is followed only up to its next assignment), the code line of an endpoint (not the `@moduledoc` / docstring that mentions it), and the order_status scope inside the payload.
- `URI.merge(` (Elixir, Ruby) is no longer read as a merged request body; `private_constant :NAME` is no longer read as a use of the constant.
- The performance tests compare the time of an input with the time of the same input doubled instead of an absolute limit, so they pass on a loaded machine (Node.js 22, 24 and 26).

### Corpus

`tools/scanner-corpus/` has 96 pinned real repositories (23 new in this release, among them chatwoot, elixir-shopifyapi and simstudioai/sim) and 174 fixtures. Every expectation was re-derived for the new rules. The node_modules fixture is generated by the runner. The corpus passes from a fresh checkout, in this layout and with the scanner at the repository root.

## 0.8.0

Findings that depend on guessing are MEDIUM, with a message that says what could not be determined; the scanner no longer reports "no HIGH" as "clean". Every change has a regression test (`0.8 #N` in `test/scan.test.mjs`), and the fixtures and real repositories used for them became a pinned corpus (`tools/scanner-corpus/`).

JSON: no key removed or renamed; added: `coverage` (`checked`, `notChecked`, `unresolvedTokenRequests`, `noHigh`) and the finding codes `TOKEN_ENDPOINT_UNRESOLVED` (MEDIUM) and `TOKEN_CLIENT_CREDENTIALS` (INFO).

Behaviour changes (each can lower a 0.7 HIGH to MEDIUM):

- A token request is HIGH (`TOKEN_NO_EXPIRING_PARAM`) only when its body is visible (its own call, or one body variable / merge of the same function) and holds an authorization code or `subject_token` together with the `client_secret` (or the token-exchange grant), without `expiring`. A request whose body is a parameter, a `params` parameter, a shared module-level object, an unresolved merge, a constant of another file, or whose endpoint base is not visible is MEDIUM (`TOKEN_ENDPOINT_UNRESOLVED` / `TOKEN_EXPIRING_UNCERTAIN`). The library repositories `bold-commerce/go-shopify` (`oauth.go`) and `Shopify/shopify-api-php` (`OAuth.php`), whose token body is a helper parameter, are reported as MEDIUM.
- `TOKEN_NO_REFRESH` is HIGH only when the app (and its workspace dependencies) has no refresh handling and no `grant_type=refresh_token` request at all; a refresh request whose URL is not visible makes it MEDIUM.

Fixes:

1. A ScriptTag REST write through a URL variable was read as a read in Python f-strings, PHP `$vars` and Go `fmt.Sprintf`. The assignment is now found for `=`, `:=` and `$name`, a string-builder call (`Sprintf`, `format`, `join`...) is followed to the variable it fills, and the later `post` / `"POST"` call decides. Without a `shopify.app*.toml` in the folder a warning says the network_access check did not run.
2. An endpoint constant used from another file, `Class::CONST`, or through `.replace(` / `.sub(` / `.format(` was dropped. Same-file uses through those transforms are judged; a constant of another file is followed by name (names that read like token / oauth / access constants) and judged at most MEDIUM; a constant that nothing sends is reported at its declaration (not when it is only compared or logged). An explicit `expiring` 0 / false next to a code / `subject_token` and the `client_secret` is HIGH `TOKEN_EXPIRING_ZERO` even without the endpoint literal.
3. `...TOKEN_PARAMS` inside `JSON.stringify` / `URLSearchParams` and `const body = { ...TOKEN_PARAMS, code }` are resolved. A token-exchange URN inside the body of a request call is the same request as that call.
4. A URL-builder function / property that returns the endpoint is MEDIUM "check by hand" when no code / secret is visible.
5. `${BASE}/oauth/access_token` of another vendor (Facebook Graph) is not read as Shopify's. The base is read from the file: an absolute URL of another host is not Shopify's; a base defined with `/admin` is; an unknown base is MEDIUM.
6. A code exchange that appends the code (`params.append('code'`, `data["code"] =`, `form.Set("code"`) and reads `refresh_token` from the response is no longer read as a refresh. `refresh_token` must be a sent key (quoted, or `refresh_token:`), not a destructured name.
7. `TOKEN_NO_REFRESH` when the refresh grant posts to a URL from a helper is a MEDIUM hint.
8. An unrelated `expiring:` (a Stripe coupon) in a file with `client_secret` is not a token parameter. An `expiring` counts only in an OAuth body (an enclosing literal / call with `client_id`, `client_secret`, `grant_type` or `subject_token`, a query parameter, an appended field or an assignment to a body key).
9. ScriptTag words in multi-line strings, docstrings, prompt templates and heredocs are prose. A one-pass lexer finds triple-quoted strings, multi-line backtick strings (without their `${ }`), Ruby / PHP heredocs.
10. A name-only refresh helper (Google `refreshAccessToken`) no longer counts as Shopify refresh handling: the generic names count only in a file that mentions Shopify.
11. A merged name is resolved in the request's own function (before the request) or at module level, not to the first same-named literal in the file.
12. PHP `use Shopify\Auth\OAuth as ShopifyOAuth; ShopifyOAuth::callback(` is recognised; `array_merge($this->defaults(), ...)` is MEDIUM.
13. Laravel: `.env.testing` / `.env.ci` / `.env.dusk*` / `.env.test` no longer decide the production value.
14. TOML: comments are stripped after the strings are read, so a `#` inside a `"""` string no longer hides a `[network_access]` table.
15. Less noise: a long commented block before the request, a `@type` / `interface` line naming `access_token`, a function that calls `auth.refreshToken(` / `auth.tokenExchange(`, an Elixir module attribute `@x "urn:..."`, and an offline callback that only checks `associated_user` in an `if` or a log line.
16. `TOKEN_RAW_SESSION_USE`: `tokens.getAccessToken(shop)` is refresh-aware when `tokens` is a Shopify `TokenManager` declared in the same file or imported from a file that declares it. Anything else is MEDIUM and says "verify the token comes from a refresh-aware source".
17. Two `shopifyApp()` calls in one app are reported each at its own file and line.
18. Performance: constant-use resolution on a crafted 950 KB file took 25 to 79 s; identifiers are now indexed once per file with one shared work budget (0.04 to 0.07 s).
19. A `new TokenManager(` of another library (Google Drive) is not Shopify refresh handling: it needs the kit's import path or a file that mentions Shopify.
20. Performance: dependency edges between workspace packages are resolved once (600 packages: 17.9 s before, 0.9 s now).

Also:

- When there is no HIGH, the text output says whether MEDIUM findings remain, and always lists what was checked and what was not (`coverage` in JSON). The "no signals found" line says it is not an all-clear.
- SocialiteProviders Shopify (a `getTokenUrl()` naming the endpoint in a class that does not override `getTokenFields`) is HIGH `TOKEN_AUTH_LIB` (Socialite's `AbstractProvider` sends no `expiring`; checked December 2026, commit 10d87b8).
- `TOKEN_CLIENT_CREDENTIALS` (INFO): an app-only token request is reported instead of being skipped.
- `tools/scanner-corpus/`: 73 pinned real repositories and 151 fixtures with expected verdicts; `run-corpus.mjs` clones missing repositories at the pinned commit and prints a pass / fail table; `gen-readme-corpus.mjs` regenerates the README's Corpus section.

Known caveats: README, Limits, "Known blind spots".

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
