// Runs ffmpeg as a child process and reports its progress to the job log.
//
// Root cause this answers (draft 02, job 069, 2026-12-02): a whole-film assembly encodes 22,630 frames for about two
// hours, and the encoder printed nothing until it finished. The render runner ends a job whose log gains nothing for
// 30 minutes (queue.mjs, the quiet watchdog), so it ended a healthy encode at 23 %. Every long ffmpeg run now passes
// `-progress pipe:1` and prints `<label>: frame N of M` at least every `every` ms while frames advance; an encode that
// stops advancing prints nothing, so a real hang still trips the watchdog.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename } from 'node:path';

/** How often a running encode reports its frame count to the log, ms: well inside the runner's 30-minute quiet limit. */
export const PROGRESS_EVERY = 60_000;

/**
 * A reader of ffmpeg's `-progress` output (`key=value` lines; `frame=N` once per report). Calls `log` with
 * `<label>: frame N of M (P %)` on the first frame report, then at most once per `every` ms, and only when the frame
 * count moved since the last line, so a stalled encode stays silent.
 */
export function progressReader({ label, total, every = PROGRESS_EVERY, log = console.log, now = Date.now }) {
  let pending = '',
    frame = -1,
    said = -1,
    last = -Infinity;
  return (text) => {
    pending += text;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) {
      const match = /^frame=(\d+)$/.exec(line.trim());
      if (match) frame = Number(match[1]);
    }
    if (frame > said && now() - last >= every) {
      said = frame;
      last = now();
      log(`${label}: frame ${frame}${total ? ` of ${total} (${((frame / total) * 100).toFixed(1)} %)` : ''}`);
    }
  };
}

/**
 * Runs `program` (ffmpeg) with `args`, writing `chunks` (async iterable of bytes; empty when ffmpeg reads files) to its
 * standard input as it reads them. With `progress` ({ label, total, every, log }), the run reports its frame count
 * (progressReader). Rejects with ffmpeg's last stderr lines on a non-zero exit; kills it after `timeout` ms.
 */
export async function runFfmpeg(program, args, chunks = [], { timeout = 3_600_000, progress } = {}) {
  const read = progress && progressReader(progress),
    child = spawn(program, read ? ['-progress', 'pipe:1', '-nostats', ...args] : args, {
      stdio: ['pipe', read ? 'pipe' : 'ignore', 'pipe'],
      windowsHide: true,
    }),
    timer = setTimeout(() => child.kill(), timeout);
  let log = '',
    gone = false;
  child.stderr.setEncoding('utf8').on('data', (text) => (log = (log + text).slice(-4000)));
  if (read) child.stdout.setEncoding('utf8').on('data', read);
  child.stdin.on('error', () => {});
  const done = new Promise((resolve, reject) => {
    child.once('error', (error) => {
      gone = true;
      reject(new Error(`${program} did not run: ${error.message} (set MARGO_FFMPEG or --ffmpeg)`));
    });
    child.once('close', (code) => {
      gone = true;
      if (code === 0) resolve();
      else
        reject(new Error(`${basename(program)} ${args.slice(0, 6).join(' ')} ... exited ${code}: ${log.slice(-800)}`));
    });
  });
  done.catch(() => {});
  try {
    try {
      for await (const bytes of chunks) {
        if (gone) break;
        if (!child.stdin.write(bytes)) await once(child.stdin, 'drain');
      }
      child.stdin.end();
    } catch (error) {
      // A closed pipe means ffmpeg stopped: its exit and log say why.
      if (error?.code !== 'EOF' && error?.code !== 'EPIPE') throw error;
    }
    await done;
  } finally {
    clearTimeout(timer);
    if (!gone) child.kill();
  }
}
