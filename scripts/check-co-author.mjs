// `npm run check:co-author`: refuses a commit to push whose message carries a `Co-Authored-By:` trailer. Scott's
// commits name no co-author (231ec6af8e reached main with one, 2026-11-29); the trailer is a line of its own, matched
// in any letter case, as git's interpret-trailers reads it.
//   npm run check:co-author                       origin/main..HEAD
//   node scripts/check-co-author.mjs --range A..B an explicit range
// rebase:main runs it on origin/main..HEAD after the rebase, so a failure stops before the push.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const TRAILER = /^\s*co-authored-by\s*:/im;

/** True when a commit message holds a Co-Authored-By trailer line. */
export const hasCoAuthor = (message) => TRAILER.test(message);

/** The commits of `range` (default origin/main..HEAD) in `cwd` whose message names a co-author. */
export function scan(cwd, { range = 'origin/main..HEAD' } = {}) {
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });
  const shas = git(['log', '--format=%H', range]).split('\n').filter(Boolean);
  const bad = [];
  for (const sha of shas) {
    const message = git(['show', '-s', '--format=%B', sha]);
    if (hasCoAuthor(message)) bad.push({ sha, subject: message.split('\n')[0] });
  }
  return { checked: shas.length, bad };
}

function main() {
  const argv = process.argv.slice(2),
    at = argv.indexOf('--range');
  const { checked, bad } = scan(process.cwd(), at < 0 ? {} : { range: argv[at + 1] });
  if (!bad.length) {
    console.log(`check:co-author: ${checked} commit(s) checked, none names a co-author.`);
    return;
  }
  for (const b of bad)
    console.error(
      `check:co-author: ${b.sha.slice(0, 10)} '${b.subject}' carries a Co-Authored-By line. ` +
        'Commits name no co-author: amend the message (git commit --amend, or reword it in a rebase) before the push.',
    );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
