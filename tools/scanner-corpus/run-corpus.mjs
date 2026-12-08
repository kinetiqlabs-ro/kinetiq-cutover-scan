#!/usr/bin/env node
// Regression corpus runner for kinetiq-cutover-scan.
//   node run-corpus.mjs [--repos] [--fixtures] [--scanner <path>] [--cache <dir>] [--dump] [--filter <text>] [--json]
// Real repos (corpus.json) are cloned at their pinned commit into the cache dir (missing ones only; set CORPUS_CACHE or
// --cache to move it) and scanned; fixtures (fixtures/manifest.json) are scanned in place. Each unit has expectations:
//   exit          0 (no HIGH) or 1 (at least one HIGH)
//   mustHave      [{ id, file?, severity?, line? }]  a finding with this id (file = path suffix), severity and line must exist
//   clean         true: no HIGH, MEDIUM or LOW finding at all (INFO allowed)
//   mustNotHave   ["ID" | "ID@file-suffix" | "high:ID@file" | "ID@file#line"]  no finding with that id (in that file, with that severity, on that line) may exist
//   mustContain   ["text"]  the message or the fix text of at least one finding must contain the text
//   mustWarn      ["text"]  a warning of the scan must contain the text (an empty scan, a truncated scan, a skipped check)
// Fixture units may also carry `generate`: { "relative/path": "content" } files that are written before the scan (a file the repository
// cannot keep, for example one under node_modules/, which .gitignore drops).
// Exit code of this runner: 0 all pass, 1 some unit failed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const has = (name) => args.includes(name);
// The scanner sits in scanner/ in the kit repository and at the root of the public scanner repository.
const defaultScanner = [path.join(HERE, '..', '..', 'scanner', 'kinetiq-cutover-scan.mjs'), path.join(HERE, '..', '..', 'kinetiq-cutover-scan.mjs')]
  .find((p) => fs.existsSync(p)) || path.join(HERE, '..', '..', 'kinetiq-cutover-scan.mjs');
const scannerPath = path.resolve(opt('--scanner', defaultScanner));
const cacheDir = path.resolve(opt('--cache', process.env.CORPUS_CACHE || path.join(os.tmpdir(), 'kinetiq-cutover-scan-corpus')));
const filter = opt('--filter', '');
const dump = has('--dump');
const wantRepos = has('--repos') || !has('--fixtures');
const wantFixtures = has('--fixtures') || !has('--repos');

const { scan } = await import(pathToFileURL(scannerPath).href);

function git(cwd, ...a) {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed in ${cwd}: ${(r.stderr || '').trim().slice(0, 300)}`);
  return r.stdout.trim();
}

function ensureRepo(entry) {
  const dir = path.join(cacheDir, entry.name);
  if (fs.existsSync(path.join(dir, '.git'))) {
    let head = '';
    try { head = git(dir, 'rev-parse', 'HEAD'); } catch { /* re-clone below */ }
    if (head === entry.commit) return dir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'remote', 'add', 'origin', entry.url);
  git(dir, 'fetch', '-q', '--depth', '1', 'origin', entry.commit);
  git(dir, 'checkout', '-q', '--detach', 'FETCH_HEAD');
  return dir;
}

const matchFile = (f, suffix) => !suffix || f.file === suffix || f.file.endsWith('/' + suffix) || f.file.endsWith(suffix);
const matchLine = (f, line) => line === undefined || line === null || f.line === Number(line);

function check(result, exp) {
  const problems = [];
  const exit = result.counts.high > 0 ? 1 : 0;
  if (exp.exit !== undefined && exp.exit !== exit) problems.push(`exit ${exit}, expected ${exp.exit}`);
  for (const m of exp.mustHave || []) {
    const ok = result.findings.some((f) => f.id === m.id && matchFile(f, m.file) && matchLine(f, m.line) && (!m.severity || f.severity === m.severity));
    if (!ok) problems.push(`missing ${m.severity ? m.severity.toUpperCase() + ' ' : ''}${m.id}${m.file ? '@' + m.file : ''}${m.line ? '#' + m.line : ''}`);
  }
  for (const n of exp.mustNotHave || []) {
    const m = /^(?:(high|medium|low|info):)?([A-Z_]+)(?:@([^#]+))?(?:#(\d+))?$/.exec(n);
    if (!m) { problems.push(`bad mustNotHave entry ${n}`); continue; }
    const [, sev, id, file, line] = m;
    const hit = result.findings.find((f) => f.id === id && matchFile(f, file) && matchLine(f, line) && (!sev || f.severity === sev));
    if (hit) problems.push(`unexpected ${hit.severity.toUpperCase()} ${hit.id} ${hit.file}:${hit.line}`);
  }
  if (exp.clean && (result.counts.high || result.counts.medium || result.counts.low)) problems.push(`not clean: ${result.counts.high} high, ${result.counts.medium} medium, ${result.counts.low} low`);
  for (const t of exp.mustContain || []) {
    if (!result.findings.some((f) => String(f.message || '').includes(t) || String(f.fix || '').includes(t))) problems.push(`no finding message or fix contains "${t}"`);
  }
  for (const w of exp.mustWarn || []) {
    if (!(result.warnings || []).some((x) => x.includes(w))) problems.push(`missing warning containing "${w}"`);
  }
  return problems;
}

const rows = [];
function runUnit(group, name, dir, exp, extra = {}) {
  if (filter && !`${group}/${name}`.includes(filter)) return;
  let result;
  const t0 = Date.now();
  try { result = scan(dir); } catch (e) { rows.push({ group, name, pass: false, problems: [`scan threw: ${e.message}`] }); return; }
  const ms = Date.now() - t0;
  const c = result.counts;
  const summary = `H${c.high}/M${c.medium}/L${c.low}/I${c.info}`;
  if (dump) {
    console.log(`## ${group}/${name} ${summary} files=${result.filesScanned} tok=${result.tokenCodeFound} ${ms}ms`);
    for (const f of result.findings) console.log(`   ${f.severity[0].toUpperCase()} ${f.id} ${f.file}:${f.line}`);
    return;
  }
  const problems = exp ? check(result, exp) : ['no expectation recorded'];
  rows.push({ group, name, pass: problems.length === 0, problems, summary, ms, ...extra });
}

if (wantRepos) {
  const corpus = JSON.parse(fs.readFileSync(path.join(HERE, 'corpus.json'), 'utf8'));
  for (const entry of corpus.repos) {
    if (filter && !`repos/${entry.name}`.includes(filter)) continue;
    let dir;
    try { dir = ensureRepo(entry); } catch (e) { rows.push({ group: 'repos', name: entry.name, pass: false, problems: [`clone failed: ${e.message}`] }); continue; }
    runUnit('repos', entry.name, dir, entry.expected);
  }
}
if (wantFixtures) {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'manifest.json'), 'utf8'));
  for (const [key, exp] of Object.entries(manifest.units)) {
    const dir = path.join(HERE, 'fixtures', key);
    const group = key.split('/')[0];
    for (const [rel, body] of Object.entries(exp.generate || {})) {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, body);
    }
    if (!fs.existsSync(dir)) { rows.push({ group, name: key, pass: false, problems: ['fixture folder missing'] }); continue; }
    runUnit(group, key.slice(group.length + 1), dir, exp);
  }
}

if (!dump) {
  const w = Math.max(...rows.map((r) => (`${r.group}/${r.name}`).length), 10);
  const groups = new Map();
  for (const r of rows) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${(`${r.group}/${r.name}`).padEnd(w)}  ${r.summary ?? ''}${r.problems.length ? '  <- ' + r.problems.join('; ') : ''}`);
    const g = groups.get(r.group) || { pass: 0, fail: 0 };
    r.pass ? g.pass++ : g.fail++;
    groups.set(r.group, g);
  }
  console.log('\nGroup        pass  fail');
  for (const [g, v] of groups) console.log(`${g.padEnd(12)} ${String(v.pass).padStart(4)}  ${String(v.fail).padStart(4)}`);
  const failed = rows.filter((r) => !r.pass).length;
  console.log(`\n${rows.length - failed}/${rows.length} units pass (scanner ${scannerPath})`);
  process.exit(failed ? 1 : 0);
}
