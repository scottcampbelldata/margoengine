// Which test files no gate runs (fail-open audit P2 helper 5, row 4): every `*.test.js` / `*.test.mjs` file in the
// repository must match a glob that verify's test step, a root test script or a workspace's own test script passes to
// `node --test`; a file that matches none never runs, while fixes and known-bugs entries may still cite it as their test.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

/** The globs a `node --test ...` command line passes (words with a `/` that end in `.js` or `.mjs`), relative to `base`. */
export function nodeTestGlobs(command, base = '') {
  const out = [];
  for (const part of command.split(/&&|\|\||;/)) {
    const words = part.trim().split(/\s+/);
    if (!words.includes('--test')) continue;
    for (const word of words.map((w) => w.replace(/^['"`]|['"`]$/g, '')))
      if (/\.(m?js)$/.test(word) && !word.startsWith('-')) out.push(base ? posix.join(base, word) : word);
  }
  return out;
}

/** A glob of `*` (no `/`) and `**` segments as a RegExp over repository paths. */
export function globRegExp(glob) {
  const escaped = glob
    .split('/')
    .map((seg) =>
      seg === '**' ? '(?:.*/)?' : `${seg.replace(/[.+^${}()|[\]\\]/g, (c) => `\\${c}`).replace(/\*/g, '[^/]*')}/`,
    )
    .join('');
  return new RegExp(`^${escaped.replace(/\/$/, '').replace(/\(\?:\.\*\/\)\?\//g, '(?:.*/)?')}$`);
}

/** Every glob a gate runs: verify's test step, root scripts and each workspace's scripts that call `node --test`. */
export function gateGlobs(root) {
  const globs = [];
  const verify = readFileSync(join(root, 'scripts', 'verify.mjs'), 'utf8');
  for (const m of verify.matchAll(/`node [^`]*--test[^`]*`/g)) globs.push(...nodeTestGlobs(m[0].slice(1, -1)));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const script of Object.values(pkg.scripts ?? {})) globs.push(...nodeTestGlobs(script));
  for (const ws of pkg.workspaces ?? []) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(root, ws, 'package.json'), 'utf8'));
    } catch {
      continue; // a workspace glob with no package.json of its own here
    }
    for (const script of Object.values(manifest.scripts ?? {})) globs.push(...nodeTestGlobs(script, ws));
  }
  return [...new Set(globs)];
}

/** The tracked test files no gate glob matches. */
export function unrunTestFiles(root, { files } = {}) {
  const tracked =
    files ??
    execFileSync('git', ['ls-files', '*.test.js', '*.test.mjs'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  if (!tracked.length) throw new Error('no test files found: the check would pass without looking');
  const patterns = gateGlobs(root).map(globRegExp);
  return tracked.filter((file) => !patterns.some((re) => re.test(file)));
}
