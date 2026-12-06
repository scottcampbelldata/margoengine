// `npm run push:main`: the one way a lane pushes to main. It refuses while a rebase, merge, cherry-pick or revert is
// stopped, while any file is unmerged or holds a conflict marker, or when HEAD does not contain origin/main; then it
// runs the quick pre-push checks (whitespace, banned terms of the changed files, mass deletion, kernel stamps, browser
// test files the GPU plan does not reach) and pushes HEAD to main.
// Three lanes pushed from a stopped rebase on 2026-11-25; this makes that impossible rather than a rule to remember.
// It also refuses an empty push and a commit email other than the noreply address (an empty one included), and after the push checks that
// HEAD is on origin/main. A bare `git push` after `npm run rebase:main | tail -2 &&` once ran from a stopped rebase,
// because the chain read the pipe's exit code (2026-11-29): land with `npm run rebase:main && npm run push:main`.
// It refuses a commit whose message names a co-author, with check:co-author's own scan: 4b7cd02418 reached main with
// one, because rebase:main flagged it but push:main did not look (2026-11-29).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan as coAuthorScan } from './check-co-author.mjs';

const git = (args, opts = {}) => execFileSync('git', args, { encoding: 'utf8', ...opts }).trim();
const NOREPLY = '251750033+scottcampbelldata@users.noreply.github.com';
const here = (file) => resolve(import.meta.dirname, file);

/**
 * The author and committer emails other than the noreply address in `git log --format=%ae%x00%ce` output, an empty
 * email as '(empty)'. An empty email was once dropped as a blank line, so 2ef16ce54a reached main with an empty
 * committer (GIT_COMMITTER_EMAIL set to '' at commit time, 2026-11-30); the NUL keeps both fields of every commit.
 */
export function foreignEmails(log) {
  const found = new Set();
  for (const line of log.split('\n')) {
    if (!line) continue;
    for (const email of line.split('\0')) if (email !== NOREPLY) found.add(email || '(empty)');
  }
  return [...found];
}

/** Why HEAD must not be pushed now, or null. `state` is injectable for tests. */
export function blockReason(state) {
  if (state.inProgress) return `a ${state.inProgress} is in progress; finish it (or abort it) before pushing`;
  if (state.unmerged.length) return `unmerged files: ${state.unmerged.join(', ')}; resolve and add them first`;
  if (state.markers.length) return `conflict markers in: ${state.markers.join(', ')}; remove them first`;
  if (!state.containsUpstream) return 'HEAD does not contain origin/main; rebase onto origin/main first';
  if (state.dirty)
    return 'the working tree has uncommitted changes to tracked files; commit or discard them so the checks see what is pushed';
  if (!state.ahead) return 'HEAD has no commits that origin/main lacks; nothing to push';
  if (state.emails.length)
    return `commits carry an email other than the noreply address: ${state.emails.join(', ')}; rewrite them first`;
  if (state.coAuthors.length) {
    const named = state.coAuthors.map((c) => `${c.sha.slice(0, 10)} '${c.subject}'`).join(', ');
    return `commits name a co-author: ${named}; reword them without the Co-Authored-By line first`;
  }
  return null;
}

function readState() {
  const dir = git(['rev-parse', '--git-dir']);
  const kinds = [
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
  ];
  const inProgress = kinds.find(([file]) => existsSync(join(dir, file)))?.[1] ?? null;
  const unmerged = git(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
  let markers = [];
  try {
    // Scoped to HEAD, the content that is pushed. A bare ======= is left out: Markdown uses it to underline headings.
    markers = git(['grep', '-lE', '^(<<<<<<<|>>>>>>>|[|]{7})( |$)', 'HEAD', '--', '.'])
      .split('\n')
      .filter(Boolean)
      .map((line) => line.replace(/^HEAD:/, ''));
  } catch (error) {
    if (error.status !== 1) throw error; // 1 means no match; anything else refuses the push
  }
  let containsUpstream = true;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']);
  } catch {
    containsUpstream = false;
  }
  const dirty = git(['status', '--porcelain', '--untracked-files=no']).length > 0;
  const ahead = containsUpstream ? git(['rev-list', '--count', 'origin/main..HEAD']) !== '0' : false;
  const emails = foreignEmails(git(['log', 'origin/main..HEAD', '--format=%ae%x00%ce']));
  const coAuthors = ahead ? coAuthorScan(process.cwd()).bad : [];
  return { inProgress, unmerged, markers, containsUpstream, dirty, ahead, emails, coAuthors };
}

function main() {
  git(['fetch', '-q', 'origin']);
  const reason = blockReason(readState());
  if (reason) {
    console.error(`push:main refused: ${reason}`);
    return 1;
  }
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
  if (!existsSync(here('check-mass-deletion.mjs')) || !existsSync(here('check-banned-terms.mjs'))) {
    console.error('push:main refused: scripts/check-mass-deletion.mjs or scripts/check-banned-terms.mjs is missing');
    return 1;
  }
  // The tree is clean (blockReason refuses a dirty one), so the working tree is HEAD: the checks see what is pushed.
  run('git', ['diff', '--check', 'origin/main...HEAD']);
  run(process.execPath, [here('check-banned-terms.mjs'), '--changed']);
  run(process.execPath, [here('check-mass-deletion.mjs')]);
  // Kernel sources moved without the built kernel and replay fixture remade (0abfaa7eef, KB-PHYS-REPLAYSTALE1): under a second.
  run(process.execPath, [here('check-kernel-stamps.mjs')]);
  // A film or production-tool module that names something it never declared (KB-FILM-CENTREA1) or only re-exports
  // (KB-FILM-CLAMPREF1) broke every film page at load, twice in a day, with nothing failing before a render: a second.
  run(process.execPath, ['--test', 'tests/film-undeclared-names.test.js']);
  // G-b: a film that moves a part by film time or its camera by keyframes, undeclared (docs/vehicle-library.md): under a second.
  run(process.execPath, [here('check-film-keyframes.mjs')]);
  // A browser test file no package chain runs stops every GPU run at its plan; it did three times on 2026-11-30
  // (terrain hex tiling, water sea detail and LOD). `--list` plans and runs nothing: about a second (Scott, 2026-11-30).
  run(process.execPath, [here('gpu-package-tests.mjs'), '--list']);
  const head = git(['rev-parse', 'HEAD']);
  run('git', ['push', 'origin', 'HEAD:main']);
  git(['fetch', '-q', 'origin', 'main']);
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', head, 'origin/main']);
  } catch {
    console.error(`push:main: ${head} is not on origin/main after the push`);
    return 1;
  }
  console.log(`push:main: ${head.slice(0, 10)} is on origin/main`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
