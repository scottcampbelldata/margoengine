// Assembles a Last Train cut from footage Margo rendered: the film's own cut and the explainer graphics, spliced in the
// edit's order, with the narration laid at the edit's times. Pictures and cards all come from the engine (the cards
// are drawn in the film's own frames); this only times, joins and exports (AGENTS.md rule 1).
// Usage: node examples/showcase-films/last-train-mix.mjs --edit=<edit.json> --footage=<folder> --narration=<folder>
//   --out=<cut.mp4>   (ffmpeg from MARGO_FFMPEG or the PATH; footage: <id>.mp4 files, as tools/shot writes them)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
const sources = [...new Set(edit.picture.map((p) => p.footage))];
const inputs = [];
for (const id of sources) {
  if (!files.has(id)) throw new Error(`No footage ${id}.mp4 under ${footage}`);
  inputs.push('-i', files.get(id));
}
const [width, height] = edit.size;
// Each piece cut from its footage, to the edit's size and rate, then all joined in order.
const pieces = edit.picture.map(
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
