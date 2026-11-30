// Records the survey ship's physics voyage for First Wake: the seakeeping run of ./sea09.js (the ship under ShipSolver
// on the harbour's chop, heave, pitch and roll by HullSolver), several minutes' work, written to
// voyage-track.bin in the asset library's underwater-first-wake folder (about 300 kB, never in git; the page sails a
// level-sea run itself without it). It also writes
// what the re-timed film needs and git keeps:
// - ./voyage-timing.js: when the physics ship reaches each spot of the authored, scripted departure (every 0.25 s of
//   script time), from which ./timeline.js re-times every cut, caption, cue and probe (`retime`);
// - ./shot.json's length and probe frames, and ./captions.srt, re-timed from the authored values below.
// Run from the repository root: node examples/first-wake/bake-voyage.mjs [--level]
// (`--level` records the level-sea run, as the page sails it, in a few seconds.)
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { libraryFolder } from './library-folder.mjs';
import { shipVoyage } from './sea09.js';

const here = new URL('./', import.meta.url),
  level = process.argv.includes('--level'),
  // The authored departure: its film is 97 s, vessel time running from film 4.25 s, so it ends at vessel 92.75 s.
  authoredEnd = 97 - 4.25,
  rate = 4,
  // The scripted departure as authored (./timeline.js's `waterlinePath`), imported after the timing exists.
  { waterlinePath } = await import('./timeline.js');

if (!process.argv.includes('--retime')) await sail();
else await retimeFiles();

async function sail() {
  const started = performance.now(),
    end = 160,
    track = await shipVoyage({ end, seakeeping: !level });
  console.log(`sailed ${end} s of voyage in ${((performance.now() - started) / 1000).toFixed(0)} s`);

  // Each physics sample projected onto the scripted line: the script time whose waterline centre is nearest, searched
  // forward from the last so it never runs back; then, for each script time, the first physics time to reach it.
  const dt = 0.02,
    script = [];
  for (let t = 0; t <= authoredEnd + 10; t += dt) script.push(waterlinePath(t));
  const held = 1.65,
    reached = [];
  let s = Math.round(held / dt);
  for (let k = Math.round(held * track.rate); k <= end * track.rate; k++) {
    const [x, z] = track.waterlinePath(k / track.rate);
    let best = s,
      near = Number.POSITIVE_INFINITY;
    for (let j = Math.max(0, s - 25); j < Math.min(script.length, s + 150); j++) {
      const d = (script[j][0] - x) ** 2 + (script[j][1] - z) ** 2;
      if (d < near) [near, best] = [d, j];
    }
    s = Math.max(s, best);
    reached.push([k / track.rate, s * dt]);
  }
  const times = [];
  for (let i = 0; i <= Math.ceil(authoredEnd * rate) + 4; i++) {
    const t = i / rate;
    if (t <= held) {
      times.push(t);
      continue;
    }
    const at = reached.findIndex(([, st]) => st >= t);
    if (at < 1) throw new Error(`The physics ship never reached script time ${t} s in ${end} s; sail longer.`);
    const [ta, sa] = reached[at - 1],
      [tb, sb] = reached[at];
    times.push(+(ta + ((t - sa) / Math.max(1e-9, sb - sa)) * (tb - ta)).toFixed(3));
  }
  for (let i = 1; i < times.length; i++) times[i] = Math.max(times[i], times[i - 1] + 1e-3);

  const header = new Float64Array([0x4d475654, track.rate, track.end]),
    body = Float32Array.from(track.pose);
  const folder = libraryFolder();
  await mkdir(folder, { recursive: true });
  const bytes = Buffer.concat([Buffer.from(header.buffer), Buffer.from(body.buffer)]);
  await writeFile(join(folder, 'voyage-track.bin'), bytes);
  await writeFile(
    new URL('voyage-timing.js', here),
    `// Written by ./bake-voyage.mjs from the ${level ? 'level-sea' : 'seakeeping'} voyage: the vessel (physics) time, s, at
// which the physics ship reaches where the scripted departure is at script time i / rate. Do not edit; bake again.
export const voyageTiming = Object.freeze({
  rate: ${rate},
  times: Object.freeze([${times.join(', ')}]),
});
`,
  );
  // The film's files from the new timing, in a fresh process (this one holds the old timing's modules).
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--retime'], { stdio: 'inherit' });
}

/** Writes what the film re-times from ./voyage-timing.js: the authored probes and captions, on the scripted film. */
async function retimeFiles() {
  const { retime, duration } = await import('./timeline.js');
  const probes = {
      hook: 2,
      bridge: 15,
      crossing: 23,
      stern: 31,
      kelvin: 39,
      pilings: 47,
      channel: 71,
      'under-hull': 57,
      bow: 79,
      settling: 86,
      title: 93,
      screw: 63.5,
    },
    captions = [
      [0.1, 4.2, 'Water washes past the bow'],
      [4.65, 8.8, 'Water laps against the dock'],
      [10.0, 15.4, 'A distant ship engine idles'],
      [27.55, 32.1, 'Wake washes past the camera'],
      [43.7, 49.9, 'Water washes along the hull'],
      [51.05, 56.9, 'Muffled underwater sounds'],
      [61.0, 64.95, 'The propeller churns underwater'],
      [66.3, 73.4, 'Distant water washes behind the ship'],
      [76.0, 81.3, 'Water rushes past the bow'],
      [83.0, 88.1, 'Wake softens behind the ship'],
    ];
  const shotFile = new URL('shot.json', here),
    shot = JSON.parse(await readFile(shotFile, 'utf8')),
    seconds = Math.ceil(duration * 4) / 4;
  shot.duration = seconds;
  shot.shot.seconds = seconds;
  shot.shot.probes = Object.fromEntries(Object.entries(probes).map(([name, t]) => [name, +retime(t).toFixed(2)]));
  await writeFile(shotFile, `${JSON.stringify(shot, null, 2)}\n`);
  const stamp = (t) => {
    const ms = Math.round(t * 1000),
      pad = (n, w = 2) => String(n).padStart(w, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  await writeFile(
    new URL('captions.srt', here),
    captions.map(([a, b, text], i) => `${i + 1}\n${stamp(retime(a))} --> ${stamp(retime(b))}\n[${text}]\n`).join('\n'),
  );
  console.log(`film ${seconds} s (authored 97 s)`);
}
