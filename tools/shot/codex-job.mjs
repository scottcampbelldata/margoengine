// A runner script job that runs the Codex CLI on a brief (Scott's rule: Codex builds the Blender assets, on the dev PC).
//   node tools/shot/codex-job.mjs --brief <brief.md> --cwd <folder> [--model <id>] [--effort low|medium|high]
// The brief goes to `codex exec` on stdin; Codex's output streams to this job's log (so the quiet watchdog sees progress)
// and its final message is written to `<brief>.result.md` beside the brief. Fails closed, each with its own exit code:
// 2 bad arguments or a folder outside the allowed roots, 3 no codex.exe, 4 no brief, 5 not logged in, 6 Codex exited
// non-zero, 7 an empty result. MARGO_CODEX names the binary (a .js/.mjs file runs under node, for tests);
// MARGO_CODEX_HOME sets CODEX_HOME (the desktop user's sign-in, when the job runs over SSH as another user);
// MARGO_ASSET_LIBRARY is the NAS asset library, the other folder Codex may work in (the first is C:\MargoRenders).
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT = { usage: 2, noCodex: 3, noBrief: 4, notLoggedIn: 5, failed: 6, emptyResult: 7 };
const EFFORTS = ['low', 'medium', 'high'];

class JobError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The newest app-bundled codex.exe under WindowsApps, or the MARGO_CODEX file; null when there is none. */
export function findCodex(env = process.env, apps = 'C:\\Program Files\\WindowsApps') {
  if (env.MARGO_CODEX) return existsSync(env.MARGO_CODEX) ? env.MARGO_CODEX : null;
  let folders;
  try {
    folders = readdirSync(apps).filter((n) => /^OpenAI\.Codex_[\d.]+_x64__2p2nqsd0c76g0$/.test(n));
  } catch {
    return null;
  }
  const version = (n) => n.split('_')[1].split('.').map(Number);
  folders.sort((a, b) => {
    const [x, y] = [version(a), version(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  });
  for (const name of folders) {
    const file = join(apps, name, 'app', 'resources', 'codex.exe');
    if (existsSync(file)) return file;
  }
  return null;
}

/** Whether `folder` is `root` or inside it (case-insensitive, no `..` out). */
export function insideRoot(folder, root) {
  const rel = relative(resolve(root).toLowerCase(), resolve(folder).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function parse(argv) {
  const out = { effort: 'low' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (
      !['--brief', '--cwd', '--model', '--effort'].includes(key) ||
      argv[i + 1] === undefined ||
      argv[i + 1].startsWith('--')
    )
      throw new JobError(
        EXIT.usage,
        `usage: codex-job.mjs --brief <brief.md> --cwd <folder> [--model <id>] [--effort low|medium|high]; got ${key}`,
      );
    out[key.slice(2)] = argv[i + 1];
  }
  if (!out.brief || !out.cwd) throw new JobError(EXIT.usage, 'codex-job needs --brief and --cwd');
  if (!EFFORTS.includes(out.effort))
    throw new JobError(EXIT.usage, `--effort is ${EFFORTS.join(', ')}; got ${out.effort}`);
  if (!/\.md$/i.test(out.brief)) throw new JobError(EXIT.usage, '--brief must be a .md file');
  return out;
}

const launch = (binary, args) => (/\.(c|m)?js$/.test(binary) ? [process.execPath, [binary, ...args]] : [binary, args]);

function run(binary, args, { cwd, env, input, onData }) {
  return new Promise((done, fail) => {
    const [command, list] = launch(binary, args);
    const child = spawn(command, list, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let text = '';
    const take = (chunk) => {
      text += chunk;
      onData?.(chunk);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', fail);
    child.on('close', (code, signal) => done({ code, signal, text }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

/**
 * Runs one Codex job. Resolves to `{ result }` (the final message's path); rejects with an Error whose `.code` is one of EXIT.
 * @param {string[]} argv the command line after the script name
 * @param {{ env?: object, roots?: string[], apps?: string, write?: (text: string) => void }} [options]
 */
export async function runCodexJob(
  argv,
  { env = process.env, roots, apps, write = (t) => process.stdout.write(t) } = {},
) {
  const args = parse(argv);
  const allowed = roots ?? ['C:\\MargoRenders', ...(env.MARGO_ASSET_LIBRARY ? [env.MARGO_ASSET_LIBRARY] : [])];
  const cwd = resolve(args.cwd);
  if (!allowed.some((root) => insideRoot(cwd, root)))
    throw new JobError(EXIT.usage, `--cwd ${cwd} is outside the allowed folders (${allowed.join(', ')})`);
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new JobError(EXIT.usage, `--cwd ${cwd} is not a folder`);
  const brief = resolve(args.brief);
  if (!existsSync(brief) || !statSync(brief).isFile()) throw new JobError(EXIT.noBrief, `no brief at ${brief}`);
  const text = readFileSync(brief, 'utf8');
  if (!text.trim()) throw new JobError(EXIT.noBrief, `the brief ${brief} is empty`);
  const codex = findCodex(env, apps);
  if (!codex) throw new JobError(EXIT.noCodex, 'no codex.exe: install the Codex app or set MARGO_CODEX');
  const childEnv = { ...env };
  if (env.MARGO_CODEX_HOME) childEnv.CODEX_HOME = env.MARGO_CODEX_HOME;
  const login = await run(codex, ['login', 'status'], { cwd, env: childEnv });
  if (login.code !== 0 || !/logged in/i.test(login.text) || /not logged in/i.test(login.text))
    throw new JobError(
      EXIT.notLoggedIn,
      `Codex is not logged in (${login.text.trim().slice(0, 200) || 'no output'}); set MARGO_CODEX_HOME to the signed-in user's .codex folder`,
    );
  const result = `${brief}.result.md`;
  rmSync(result, { force: true });
  const exec = [
    'exec',
    '--skip-git-repo-check',
    '-C',
    cwd,
    ...(args.model ? ['-m', args.model] : []),
    '-c',
    `model_reasoning_effort=${args.effort}`,
    '--full-auto',
    '-o',
    result,
    '-',
  ];
  const ran = await run(codex, exec, { cwd, env: childEnv, input: text, onData: write });
  if (ran.code !== 0) throw new JobError(EXIT.failed, `Codex ended ${ran.signal ?? `with exit code ${ran.code}`}`);
  if (!existsSync(result) || !readFileSync(result, 'utf8').trim())
    throw new JobError(EXIT.emptyResult, `Codex gave no final message (${result} is missing or empty)`);
  return { result };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCodexJob(process.argv.slice(2)).then(
    ({ result }) => console.log(`\ncodex-job: done, result in ${result}`),
    (error) => {
      console.error(`codex-job: ${error.message}`);
      process.exitCode = error.code ?? 1;
    },
  );
}
