// Assembles a Last Train cut from footage Margo rendered: the film's own cut and the explainer graphics, spliced in the
// edit's order, with the narration laid at the edit's times. Pictures and cards all come from the engine (the cards
// are drawn in the film's own frames); this only times, joins and exports (AGENTS.md rule 1).
// Usage: node examples/showcase-films/last-train-mix.mjs --edit=<edit.json> --footage=<folder> --narration=<folder>
//   --out=<cut.mp4> [--draft]   (ffmpeg from MARGO_FFMPEG or the PATH; footage: <id>.mp4 files, as tools/shot writes
//   them; --draft reads each footage's 1080p draft, <id>-draft.mp4)
// An edit span with a `placeholder` (an asset explainer not yet rendered, last-train-full.js) plays its placeholder, a
// film span of the same length, while the explainer's file is missing, and the mix names each one it used.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The picture's spans with the footage each plays: its own, else its placeholder's when its file is missing.
 * @param {{ picture: Array<{ footage: string, from: number, to: number, placeholder?: object }> }} edit
 * @param {(id: string) => boolean} has Whether footage `id` was rendered.
 * @param {{ suffix?: string }} [options] Appended to every footage id (`-draft` for the drafts).
 * @returns {{ spans: Array<{ footage: string, from: number, to: number }>, placeholders: string[] }}
 * @throws Error naming footage that is missing with no placeholder; RangeError for a placeholder of another length.
 */
export function pictureSources(edit, has, { suffix = '' } = {}) {
  const placeholders = [];
  const spans = edit.picture.map((span) => {
    const id = span.footage + suffix;
    if (has(id)) return { footage: id, from: span.from, to: span.to };
    const stand = span.placeholder;
    if (!stand) throw new Error(`No footage ${id}.mp4`);
    if (Math.abs(stand.to - stand.from - (span.to - span.from)) > 1e-6)
      throw new RangeError(`The placeholder for ${id} at ${span.from} s runs ${stand.to - stand.from} s, not ${span.to - span.from} s`);
    if (!has(stand.footage + suffix)) throw new Error(`No footage ${id}.mp4, nor its placeholder ${stand.footage + suffix}.mp4`);
    placeholders.push(`${id} ${span.from}-${span.to} s`);
    return { footage: stand.footage + suffix, from: stand.from, to: stand.to };
  });
  return { spans, placeholders };
}

function main() {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const [editPath, footage, narration, out] = ['edit', 'footage', 'narration', 'out'].map(arg);
  if (!editPath || !footage || !narration || !out) throw new RangeError('Pass --edit, --footage, --narration and --out');
  const edit = JSON.parse(readFileSync(editPath, 'utf8'));
  const ffmpeg = process.env.MARGO_FFMPEG ?? 'ffmpeg';

  /** Every `<id>.mp4` under the footage folder. */
  const files = new Map();
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.mp4')) files.set(entry.name.slice(0, -4), path);
    }
  };
  walk(footage);

  const seconds = edit.picture.reduce((sum, { from, to }) => sum + to - from, 0);
  if (Math.abs(seconds - edit.seconds) > 1e-6) throw new RangeError(`The picture runs ${seconds} s, the edit says ${edit.seconds} s`);
  const { spans, placeholders } = pictureSources(edit, (id) => files.has(id), { suffix: process.argv.includes('--draft') ? '-draft' : '' });
  for (const p of placeholders) console.log(`placeholder for ${p}`);
  const sources = [...new Set(spans.map((p) => p.footage))];
  const inputs = [];
  for (const id of sources) inputs.push('-i', files.get(id));
  const [width, height] = edit.size;
  // Each piece cut from its footage, to the edit's size and rate, then all joined in order.
  const pieces = spans.map(
    ({ footage: id, from, to }, i) =>
      `[${sources.indexOf(id)}:v]trim=start=${from}:end=${to},setpts=PTS-STARTPTS,scale=${width}:${height},fps=${edit.fps},setsar=1[p${i}]`,
  );
  const voices = edit.narration.map(([file, at], i) => {
    inputs.push('-i', join(narration, file));
    const ms = Math.round(at * 1000);
    return `[${sources.length + i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms}[v${i}]`;
  });
  const graph = [
    ...pieces,
    `${pieces.map((_, i) => `[p${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0[video]`,
    ...voices,
    `${voices.map((_, i) => `[v${i}]`).join('')}amix=inputs=${voices.length}:normalize=0,apad,atrim=0:${edit.seconds}[audio]`,
  ].join(';');
  execFileSync(ffmpeg, ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-map', '[video]', '-map', '[audio]',
    '-t', String(edit.seconds), '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', out], { stdio: 'inherit' });
  console.log(out);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
