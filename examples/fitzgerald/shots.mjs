// Writes one margo-shot file per cold-open row of the Fitzgerald storm lake (tools/shot/shots/fitzgerald-fzNNN.json)
// from course.js, so a shot's camera keys and the ship they frame share one source.
//   node examples/fitzgerald/shots.mjs
import { writeFile } from 'node:fs/promises';
import { SHOTS, fov } from './course.js';

const round = (v) => v.map((x) => +x.toFixed(3));
for (const s0 of SHOTS) {
  // the shot on whole frames at 24 fps (the shot list's lengths are rounded to the nearest frame)
  const s = { ...s0, length: Math.round(s0.length * 24) / 24 };
  const steps = 8,
    keys = [];
  for (let k = 0; k <= steps; k++) {
    const u = (s.length * k) / steps,
      c = s.camera(s.start + u, u, s.length);
    keys.push({ time: k === steps ? s.length : +u.toFixed(4), position: round(c.position), target: round(c.target), fov: fov(s.mm), ...(k ? { ease: 'linear' } : {}) });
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
        canvas: 'canvas',
        ready: '#viewport[data-ready="true"]',
      },
      warmup: 90,
      seed: 1975,
      size: [1920, 1080],
      fps: 24,
      shutter: 180,
      probes: { open: 0, end: (Math.round(s.length * 24) - 1) / 24 },
    },
  };
  await writeFile(`tools/shot/shots/fitzgerald-${s.id}.json`, `${JSON.stringify(file, null, 2)}\n`);
  console.log(s.id, keys[0].position, '->', keys.at(-1).position);
}
