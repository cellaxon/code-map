#!/usr/bin/env node
// Fails when tracked files (or the contents of a .vsix) contain material that must not ship:
// local absolute paths, key or token shaped strings, or terms from a private deny list.
//
//   node scripts/check-clean.mjs                 check files tracked or staged in git
//   node scripts/check-clean.mjs --vsix <file>   also check the packaged extension
//
// The deny list lives outside the repository. Location: $CODEMAP_PRIVATE_TERMS, or
// ../plan/private-terms.txt. One term per line, case-insensitive, '#' starts a comment.
// When the list is absent that check is skipped and the skip is reported.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const vsixAt = args.indexOf('--vsix');
const vsix = vsixAt >= 0 ? args[vsixAt + 1] : null;

const SELF = 'scripts/check-clean.mjs';
const BINARY = /\.(wasm|png|jpg|jpeg|gif|ico|woff2?|ttf|zip|vsix)$/i;
// Only whole-file paths that never legitimately contain these patterns are checked for them.
const RULES = [
  ['windows user path', /[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>]+/],
  ['windows project path', /\b[A-Za-z]:[\\/]+project[\\/]/i],
  ['unix home path', /(?:^|[\s"'`(=])\/(?:Users|home)\/[a-z0-9._-]+\//i],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['token-shaped string', /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{30,}|AKIA[0-9A-Z]{16})\b/],
];
// Bundled third-party code is minified and may trip the generic patterns; only the deny list applies there.
const VENDORED = /(^|\/)(node_modules|vendor)\//;

function loadTerms() {
  const file = process.env.CODEMAP_PRIVATE_TERMS || join(repo, '..', 'plan', 'private-terms.txt');
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean);
}

function scan(name, text, terms, findings) {
  const lines = text.split(/\r?\n/);
  const lower = terms ? name.toLowerCase() : '';
  for (const t of terms ?? []) if (lower.includes(t)) findings.push(`${name}: file name contains a private term`);
  lines.forEach((line, i) => {
    if (!VENDORED.test(name) && name !== SELF) {
      for (const [label, re] of RULES) if (re.test(line)) findings.push(`${name}:${i + 1}: ${label}`);
    }
    if (terms) {
      const l = line.toLowerCase();
      // The term itself is not printed, so the report can be pasted anywhere.
      terms.forEach((t, n) => { if (l.includes(t)) findings.push(`${name}:${i + 1}: private term #${n + 1}`); });
    }
  });
}

function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, base, out); else out.push(relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

const terms = loadTerms();
const findings = [];
let count = 0;

const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repo, encoding: 'utf8' })
  .split('\0').filter(Boolean);
for (const f of tracked) {
  const p = join(repo, f);
  if (!existsSync(p)) continue;
  count++;
  if (BINARY.test(f)) { scan(f, '', terms, findings); continue; }
  scan(f, readFileSync(p, 'utf8'), terms, findings);
}

if (vsix) {
  if (!existsSync(vsix)) { console.error(`check-clean: no such file: ${vsix}`); process.exit(2); }
  const dir = mkdtempSync(join(tmpdir(), 'codemap-vsix-'));
  try {
    // A .vsix is a zip archive. bsdtar reads zip (Windows 10+ ships it in System32, macOS as tar);
    // GNU tar does not, so on Windows the system one is named explicitly and elsewhere unzip is used.
    if (process.platform === 'win32') execFileSync(join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe'), ['-xf', resolve(vsix), '-C', dir]);
    else if (process.platform === 'darwin') execFileSync('tar', ['-xf', resolve(vsix), '-C', dir]);
    else execFileSync('unzip', ['-q', resolve(vsix), '-d', dir]);
    for (const f of walk(dir)) {
      count++;
      const name = `vsix:${f}`;
      if (BINARY.test(f)) { scan(name, '', terms, findings); continue; }
      scan(name, readFileSync(join(dir, f), 'utf8'), terms, findings);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (!terms) console.log('check-clean: private deny list not found; that check was SKIPPED');
if (findings.length) {
  console.error(findings.join('\n'));
  console.error(`check-clean: ${findings.length} finding(s) in ${count} file(s)`);
  process.exit(1);
}
console.log(`check-clean: ${count} file(s) clean${terms ? ` (${terms.length} private terms checked)` : ''}`);
