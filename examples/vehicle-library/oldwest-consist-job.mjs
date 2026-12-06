#!/usr/bin/env node
// The rail generator's whole-scene job (docs/vehicle-library.md, milestone rule), run on the render machine as a
// render-runner script job (tools/shot/queue.mjs writeJob, `script`):
//  1. builds the Old West first class from its specs (packages/vehicles/specs/rail) with @margoengine/vehicles/rail
//     railBody and the kit's buildVehicle, every part a real library part (libraryPart) from a Codex parts batch;
//  2. gates each car: the asset rule (tools/asset-rule.mjs) and the too-clean gate (tools/too-clean.mjs);
//  3. renders the consist on the timber valley's rail grade with the shot tool (tools/shot/cli.mjs --production
//     --encode: frames, probes, look checks, the per-frame contact check, the master);
//  4. queues the probes, the contact sheet, look.md and the master for the NAS (tools/shot/outbox.mjs), then deletes
//     every folder it made.
//   node examples/vehicle-library/oldwest-consist-job.mjs [--parts <Parts/rail folder>] [--work <scratch folder>]
//     [--nas <NAS folder>] [--seconds <s>] [--no-render]
// Exit 0 when every gate and the render passed; 1 when one failed (its output still goes to the NAS); 2 when it could
// not run. A gate that cannot run fails.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildVehicle, libraryPart } from '@margoengine/vehicles/kit';
import { railBody } from '@margoengine/vehicles/rail';
import { sendToNas } from '../../tools/shot/outbox.mjs';


/** The height of a kit vehicle's tread contact in its own frame: its first rolling node's treads, centre y less radius. */
function treadContact(glb) {
  const view = Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength),
    doc = JSON.parse(view.subarray(20, 20 + view.readUInt32LE(12)).toString('utf8')),
    t = doc.nodes?.find((n) => Array.isArray(n.extras?.['margo:treads']))?.extras['margo:treads'];
  if (!t) throw new Error('The vehicle has no rolling node with margo:treads');
  return t[1] - t[3];
}
const repo = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({
  options: {
    parts: { type: 'string', default: 'C:/MargoRenders/Library/2026-12-06_rail-parts-2/Parts/rail' },
    work: { type: 'string', default: 'C:/MargoRenders/Vehicle Library/oldwest-consist' },
    nas: { type: 'string', default: 'Margo Engine/coordination/2026-12-06_oldwest-consist-frames' },
    seconds: { type: 'string', default: '8' },
    // Builds, gates and checks the shot file, then stops: for checking the job on a machine that renders nothing.
    'no-render': { type: 'boolean', default: false },
  },
});
const work = resolve(values.work);
const log = (...a) => console.log('[oldwest-consist]', ...a);
const run = (label, args, env = {}) => {
  log(label, args.join(' '));
  const r = spawnSync(process.execPath, args, { cwd: repo, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.error || r.signal || r.status === null)
    throw new Error(`${label} could not run: ${r.error?.message ?? r.signal}`);
  log(label, 'exit', r.status);
  return r.status;
};

// The real parts, by the test body's part ids.
function library(id, file, options = {}) {
  const dir = readdirSync(values.parts, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(values.parts, d.name, `rail.${d.name}.${id}.1870s-1890s`))
    .find((d) => existsSync(d));
  if (!dir) throw new Error(`no library part ${id} under ${values.parts}`);
  return libraryPart(JSON.parse(readFileSync(join(dir, 'part.json'), 'utf8')), readFileSync(join(dir, file)), options);
}
// The arch-bar truck's wheels (its axle sockets, the wheel radius from its footprint: 1.04 m to the rail less the axle
// height of 0.595 m) throw spray; a truck is kept at every LOD. Every other part is read as the library gives it.
const axle = 0.787,
  wheelY = -0.595,
  gaugeHalf = 1.435 / 2;
const options = {
  arch_bar_truck: {
    detail: 'body',
    wear: {
      wheels: [-axle, axle].flatMap((x) =>
        [-gaugeHalf, gaugeHalf].map((z) => ({ at: [x, wheelY, z], radius: 1.04 + wheelY })),
      ),
    },
  },
  stove_chimney_jack: { wear: { stacks: [{ at: [0, 0.4, 0], width: 0.2 }] } },
};
const loaded = new Map();
const part = (id) => {
  if (!loaded.has(id)) loaded.set(id, library(id, `${id}.glb`, options[id]));
  return loaded.get(id);
};
// Front first: a mixed train with the caboose at the rear.
const specs = ['oldwest-boxcar', 'oldwest-baggage', 'oldwest-coach', 'oldwest-caboose'].map((id) =>
  JSON.parse(readFileSync(join(repo, 'packages/vehicles/specs/rail', `${id}.vehicle.json`), 'utf8')),
);
const font = readFileSync(join(repo, 'packages/text/tests/fixtures/fonts/SourceSans3-Regular.ttf'));

let code = 0;
const outputs = [];
try {
  rmSync(work, { recursive: true, force: true });
  const cars = [];
  for (const spec of specs) {
    const built = buildVehicle(spec, { body: railBody(spec), parts: part, font });
    log('built', built.id, 'triangles', built.report.triangles.join('/'));
    const asset = join(work, 'film-cache', built.id);
    mkdirSync(asset, { recursive: true });
    for (const [name, bytes] of Object.entries(built.files)) writeFileSync(join(asset, name), bytes);
    // The tread contact (a rolling truck's margo:treads: centre y less radius, in the vehicle's frame) stands on the
    // rail heads; the flanges reach below it, between the rails.
    const rail = treadContact(built.glb);
    log('tread contact at', rail.toFixed(4), 'm');
    const rule = run(`asset rule ${built.id}`, ['tools/asset-rule.mjs', asset]);
    const clean = run(`too-clean gate ${built.id}`, ['tools/too-clean.mjs', asset]);
    if (rule !== 0 || clean !== 0) code = 1;
    // Over couplers: the body, its platforms and 0.3 m of coupler at each end.
    const length = spec.dims.bodyLength.value + 2 * (spec.dims.platformDepth?.value ?? 0) + 0.6;
    cars.push({
      glb: `/film-cache/${built.id}/${built.id}.glb`,
      rail: Number(rail.toFixed(4)),
      length: Number(length.toFixed(3)),
    });
  }
  // The shot: 1080p long footage, the dolly walking the train.
  const shot = {
    format: 'margo-cutscene',
    version: 1,
    duration: Number(values.seconds),
    tracks: [],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 'oldwest-consist-valley',
      kind: 'long',
      seconds: Number(values.seconds),
      seed: 17,
      size: [1920, 1080],
      fps: 30,
      supersample: 1.5,
      subframes: 4,
      shutter: 180,
      warmup: 90,
      lookFamily: 'natural',
      probes: { open: 0.5, mid: Number(values.seconds) / 2, close: Number(values.seconds) - 0.5 },
      page: {
        path: 'examples/vehicle-library/oldwest-consist-shot.html',
        query: { cars: JSON.stringify(cars) },
        css: '#viewport{position:fixed;inset:0;width:100%!important;height:100%!important}',
        engine: 'showcase.engine',
        canvas: '#viewport',
        shutter: 'showcase.shutter',
        ready: '#viewport[data-ready="true"]',
      },
    },
  };
  const shotFile = join(work, 'oldwest-consist-valley.json'),
    out = join(work, 'render');
  writeFileSync(shotFile, JSON.stringify(shot, null, 2) + '\n');
  const render = run(
    'render',
    [
      'tools/shot/cli.mjs',
      shotFile,
      '--out',
      out,
      ...(values['no-render'] ? ['--check'] : ['--production', '--encode']),
    ],
    {
      MARGO_FILM_CACHE: join(work, 'film-cache'),
    },
  );
  if (render !== 0) code = 1;
  const id = join(out, 'oldwest-consist-valley');
  const look = (dir) => (existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
  outputs.push(
    ...look(join(id, 'probes')),
    ...[
      join(id, 'contact.png'),
      join(id, 'look.md'),
      join(id, 'manifest.json'),
      join(out, 'oldwest-consist-valley.mp4'),
      join(id, 'oldwest-consist-valley.mp4'),
    ].filter(existsSync),
  );
} catch (error) {
  console.error('[oldwest-consist] could not run:', error?.stack ?? error);
  code = 2;
} finally {
  if (!values['no-render']) for (const file of outputs) log('to the NAS:', sendToNas(file, values.nas));
  rmSync(work, { recursive: true, force: true });
  log('removed', work);
}
log(code === 0 ? 'PASS' : code === 1 ? 'FAIL' : 'NOT RUN');
process.exit(code);
