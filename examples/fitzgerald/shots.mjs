// Writes one margo-shot file per cold-open row of the Fitzgerald storm lake (tools/shot/shots/fitzgerald-fzNNN.json)
// from course.js, so a shot's camera keys and the ship they frame share one source.
//   node examples/fitzgerald/shots.mjs
import { writeFile } from 'node:fs/promises';
import { SHOTS, fov } from './course.js';

const round = (v) => v.map((x) => +x.toFixed(3));
// The mean display luma each time of day's stills must land in (shot.stillLuma, tools/shot/stills.mjs). The page meters
// both by an incident reading and prints them two stops under it (main.js DUSK_STOPS, sky/scenes NIGHT_COMPENSATION),
// so an 18% card sits two stops under AgX's middle grey (display 0.46): about display 0.2. The range is a stop and a
// half either side of that on the dark storm scene and its bright foam: dusk 0.06 to 0.40, the night a stop darker at
// the bottom. A still out of it is a broken exposure, as the round 14 dusk stood white at 0.86 to 0.92
// (KB-FITZ-DUSKWHITE1), and fails before it is judged.
const STILL_LUMA = { dusk: [0.06, 0.4], night: [0.03, 0.3] };
for (const s0 of SHOTS) {
  // the shot on whole frames at 24 fps (the shot list's lengths are rounded to the nearest frame)
  const s = { ...s0, length: Math.round(s0.length * 24) / 24 };
  const steps = 8,
    keys = [];
  for (let k = 0; k <= steps; k++) {
    const u = (s.length * k) / steps,
      c = s.camera(s.start + u, u, s.length);
    keys.push({
      time: k === steps ? s.length : +u.toFixed(4),
      position: round(c.position),
      target: round(c.target),
      fov: fov(s.mm),
      ...(k ? { ease: 'linear' } : {}),
    });
  }
  for (const k of keys) if (k.ease === 'linear') delete k.ease;
  const file = {
    format: 'margo-cutscene',
    version: 1,
    duration: s.length,
    tracks: [{ type: 'camera', id: 'camera', path: 'linear', keys }],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: `fitzgerald-${s.id}`,
      kind: 'long',
      seconds: s.length,
      about: `${s.id} S1 Cold open (examples/fitzgerald, ${s.state}): ${s.about} | ${s.mm} mm`,
      page: {
        path: 'examples/fitzgerald/index.html',
        query: { shot: s.id },
        css: '#viewport{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important}#status{display:none!important}',
        engine: 'fitz.engine',
        apply: 'fitz.apply',
        sea: 'fitz.sea',
        ships: 'fitz.ships',
        seaDepth: 'fitz.seaDepth',
        canvas: 'canvas',
        ready: '#viewport[data-ready="true"]',
      },
      warmup: 90,
      seed: 1975,
      size: [1920, 1080],
      fps: 24,
      shutter: 180,
      probes: { open: 0, end: (Math.round(s.length * 24) - 1) / 24 },
      stillLuma: STILL_LUMA[s.state],
    },
  };
  await writeFile(`tools/shot/shots/fitzgerald-${s.id}.json`, `${JSON.stringify(file, null, 2)}\n`);
  console.log(s.id, keys[0].position, '->', keys.at(-1).position);
}
