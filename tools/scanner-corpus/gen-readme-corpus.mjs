#!/usr/bin/env node
// Regenerates the "Corpus" list in the scanner README.md (between the corpus:start / corpus:end markers) from corpus.json, so the README
// cannot drift from the corpus. Usage: node gen-readme-corpus.mjs [--check]   (--check: exit 1 when the README is out of date)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the README is scanner/README.md in the kit repository and README.md at the root of the public scanner repository
const README = [path.join(HERE, '..', '..', 'scanner', 'README.md'), path.join(HERE, '..', '..', 'README.md')].find((p) => fs.existsSync(p)) || path.join(HERE, '..', '..', 'README.md');
const corpus = JSON.parse(fs.readFileSync(path.join(HERE, 'corpus.json'), 'utf8'));

// short phrases for the finding ids the corpus requires
const PHRASE = {
  TOKEN_NO_EXPIRING_PARAM: 'token request without expiring',
  TOKEN_EXPIRING_ZERO: 'expiring sent as 0',
  TOKEN_FLAG_MISSING: 'shopifyApp() without the expiring flag',
  TOKEN_FLAG_FALSE: 'expiring flag false',
  TOKEN_EXPRESS_LIB_OLD: 'express below 8',
  TOKEN_API_LIB_OLD: 'shopify-api below 12.2',
  TOKEN_LIB_CALL: 'auth call without expiring',
  TOKEN_AUTH_LIB: 'library issues non-expiring tokens',
  SCRIPTTAG_REST: 'ScriptTag REST write',
  SCRIPTTAG_GQL_WRITE: 'scriptTagCreate mutation',
  NETWORK_ACCESS_MISSING: 'network_access missing',
  NETWORK_ACCESS_ENTRY: 'invalid allowed_sources entry',
  TOKEN_NO_REFRESH: 'expiring tokens, no refresh',
  TOKEN_ENDPOINT_UNRESOLVED: 'token endpoint named, request not judged',
  TOKEN_REACT_ROUTER_LIB_OLD: 'react-router below 4.0.3',
  TOKEN_REMIX_LIB_OLD: 'remix below 6.0.5',
  TOKEN_EXPIRING_UNCERTAIN: 'expiring not provable',
  TOKEN_RAW_SESSION_USE: 'stored token used raw',
  TOKEN_RUBY_FLAG_MISSING: 'Ruby Context.setup without the expiring flag',
  TOKEN_SESSION_NO_REFRESH_COLUMNS: 'Session model without refresh columns',
  SCRIPTTAG_ORDER_STATUS: 'order_status scope in a ScriptTag write',
  TOKEN_CLIENT_CREDENTIALS: 'app-only tokens',
  IDTOKEN_LIB_UNPATCHED: 'library without the ID token validation patch',
  IDTOKEN_ISSUER_UNCHECKED: 'ID token issuer not checked',
};

function verdict(exp) {
  if (exp.verdict) return exp.verdict;
  const uniq = (sev) => [...new Set((exp.mustHave || []).filter((m) => m.severity === sev).map((m) => PHRASE[m.id] || m.id))];
  const high = uniq('high');
  const medium = uniq('medium');
  if (exp.exit === 1) return `HIGH: ${high.join('; ')}`;
  if (exp.clean) return 'no finding above INFO';
  return medium.length ? `no HIGH; MEDIUM: ${medium.join('; ')}` : 'no HIGH';
}

// Only repositories of organisations are named in the README; repositories of personal accounts stay in the maintainers' private corpus
// (owner: "user" in corpus.json, still run by run-corpus.mjs) and are summarised by a count.
const named = corpus.repos.filter((r) => r.owner === 'org');
const personal = corpus.personalAccountRepos ?? (corpus.repos.length - named.length); // the published corpus.json carries the count only
const rows = named.map((r) => {
  const slug = r.url.replace(/^https:\/\/github\.com\//, '');
  const label = r.name.endsWith('__main-cli') ? `${slug} (branch main-cli)` : slug;
  return `| ${label} | \`${r.commit.slice(0, 7)}\` | ${verdict(r.expected)} |`;
}).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

const block = [
  '<!-- corpus:start -->',
  `${named.length} repositories of organisations, each pinned to a commit. "Expected" is the verdict the corpus requires (the findings listed; other findings below that level may exist). Static scan verdicts at a pinned commit; not a security assessment of these projects; corrections welcome via an issue.`,
  '',
  '| Repository | Commit | Expected |',
  '| --- | --- | --- |',
  ...rows,
  '',
  `Plus ${personal} apps from personal GitHub accounts, kept in the maintainers' private corpus and not named here.`,
  '<!-- corpus:end -->',
].join('\n');

const text = fs.readFileSync(README, 'utf8');
const a = text.indexOf('<!-- corpus:start -->');
const b = text.indexOf('<!-- corpus:end -->');
if (a < 0 || b < 0) { console.error('markers not found in README.md'); process.exit(2); }
const next = text.slice(0, a) + block + text.slice(b + '<!-- corpus:end -->'.length);
if (process.argv.includes('--check')) {
  if (next !== text) { console.error('README.md corpus section is out of date: run node tools/scanner-corpus/gen-readme-corpus.mjs'); process.exit(1); }
  console.log('README.md corpus section is current.');
} else {
  fs.writeFileSync(README, next);
  console.log(`README.md: corpus section regenerated (${named.length} named repositories, ${personal} personal-account repositories not named).`);
}
