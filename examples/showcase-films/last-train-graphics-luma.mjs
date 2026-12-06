// Brightness numbers of Last Train graphics stills (tools/shot/luma.mjs: mean, percentiles, crushed and clipped), for the
// stills last-train-graphics-frames.mjs writes (<graphic>-<seconds>s.png), into <folder>/luma.json.
// Usage: node examples/showcase-films/last-train-graphics-luma.mjs <folder> [<folder>...]
import { lumaFolder } from '../../tools/shot/luma.mjs';

const folders = process.argv.slice(2);
if (!folders.length) throw new Error('Usage: last-train-graphics-luma.mjs <folder> [<folder>...]');
for (const folder of folders) {
  const rows = await lumaFolder(folder, { match: /^[a-z0-9-]+-\d+s\.png$/ });
  console.log(folder);
  for (const [name, v] of Object.entries(rows))
    console.log(
      `${name.padEnd(18)} mean ${v.mean}  p5 ${v.p5}  p50 ${v.p50}  p95 ${v.p95}  crushed ${v.crushed}  clipped ${v.clipped}`,
    );
}
