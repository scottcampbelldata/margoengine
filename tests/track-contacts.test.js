// The generated track passes the engine's own contact audit (tools/shot/contact-audit.mjs, the check a film page and
// the asset gate run): every part of every era at every LOD state bears on its receiver: the ballast rooted in the
// graded ground, the crib and sleepers on the ballast bed, fastenings on the sleepers, rails on their seats. A track
// whose ground is not the ground it was built for fails.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { railTrack } from '@margoengine/physics/rail';
import { buildTrack, trackGround, trackSection, TRACK_ERAS } from '@margoengine/vehicles/track';
import { auditContacts } from '../tools/shot/contact-audit.mjs';

const stations = [];
for (let i = 0; i <= 40; i++) {
  const a = (i / 40) * 1.2;
  stations.push({
    centre: [Math.sin(a) * 200, 100 + i * 0.09, 200 - Math.cos(a) * 200],
    cant: 0.06 * Math.sin((Math.PI * i) / 40),
  });
}
const route = railTrack(stations);
const natural = (x, z) => 98 + 0.05 * x + 0.03 * z + 0.5 * Math.sin(x / 13) * Math.cos(z / 17);
const dir = mkdtempSync(join(tmpdir(), 'margo-track-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

async function audit(era, drawn) {
  const ground = trackGround(route, era, natural);
  const b = buildTrack(route, { era, to: 70, chunk: 35, ground });
  const file = join(dir, `${era}.glb`);
  writeFileSync(file, b.glb);
  const height = drawn ?? ground;
  return auditContacts([file], { terrain: { drawnHeightAt: height, drawnHoleAt: () => false, origin: [0, 0], spacing: 0.5 } });
}

for (const era of Object.keys(TRACK_ERAS))
  test(`${era}: every part bears on its receiver and none passes into another at every LOD state`, async () => {
    const r = await audit(era);
    assert.equal(r.surfaces, 10, 'two chunks of five parts');
    assert.deepEqual(r.misses.map((m) => m.message), []);
    assert.deepEqual(r.overlaps.map((o) => o.message), []);
  });

test('a track drawn on ground other than the one it was built for misses its terrain contact', async () => {
  const era = 'us-1880-standard-light';
  const ground = trackGround(route, era, natural);
  const r = await audit(era, (x, z) => ground(x, z) - 1);
  assert.ok(r.misses.some((m) => /ballast/.test(m.message)), r.misses.map((m) => m.message).join('\n'));
});

// KB-TRACK-OVERLAP1: the frame verifier (packages/shared/posed-overlap.js verifyPosedOverlap, which a page that binds
// the track runs every frame) refused every pair of touching parts: the crib ran through the sleepers, spike shanks
// went into them and seats were chords apart. Every pair of parts of two neighbouring chunks, at every level, must clear.
// Closed as the collision binding judges it (packages/gltf/src/collision-surfaces.ts): welded, every edge has a twin.
function closed(positions, indices) {
  const id = new Map(),
    weld = [];
  for (let i = 0; i < positions.length; i += 3) {
    const key = `${positions[i]},${positions[i + 1]},${positions[i + 2]}`;
    if (!id.has(key)) id.set(key, id.size);
    weld.push(id.get(key));
  }
  const edges = new Map();
  for (let i = 0; i < indices.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = weld[indices[i + k]],
        b = weld[indices[i + ((k + 1) % 3)]];
      edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1);
    }
  return [...edges.keys()].every((k) => edges.has(k.split(',').reverse().join(',')));
}
async function overlaps(build) {
  const { Physics } = await import('@margoengine/physics');
  const { verifyPosedOverlap } = await import('../packages/shared/posed-overlap.js');
  await Physics.load();
  const chunks = build.scene.nodes[0].children,
    found = [];
  // Every part against every other of its own chunk at the same level, and against every part of the next chunk at
  // every level (lodSwitch shows neighbouring chunks at different levels across a switch distance).
  for (let c = 0; c < Math.max(1, chunks.length - 1); c++) {
    const physics = new Physics(null);
    const parts = [];
    for (const [k, chunk] of chunks.slice(c, c + 2).entries()) {
      const o = chunk.translation;
      for (const level of [0, 1, 2])
        for (const n of chunk.children[level].children) {
          const positions = Float32Array.from(n.geometry.positions, (v, i) => v + o[i % 3]);
          const indices = Uint32Array.from(n.geometry.indices);
          const body = physics.addBody(null, { type: 'fixed', colliders: { shape: 'trimesh', vertices: positions, indices } });
          const record = { body, physics, positions, indices, closed: closed(positions, indices), version: () => 0 };
          parts.push({ k, level, entry: [body, { name: n.name, record }] });
        }
    }
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j < parts.length; j++)
        if (parts[i].k !== parts[j].k || parts[i].level === parts[j].level)
          verifyPosedOverlap(new Map([parts[i].entry, parts[j].entry]), undefined, found);
  }
  return [...new Set(found.map((o) => o.message))];
}
// The examples/track-check route: a 420 m reverse curve of radius about 280 m climbing 1 in 90 with cant, over rolling
// ground. Joint bars that run on past a chunk seam, and a seat edge an even sleeper section lay within 0.1 mm of, were
// found here on seeds 1 and 2.
const reverse = (() => {
  const stations = [];
  for (let i = 0, x = 0, z = 0, h = 0; i <= 84; i++) {
    const c = Math.sin((Math.PI * i) / 42) / 280;
    stations.push({ centre: [x, 20 + (i * 5) / 90, z], cant: -0.04 * 280 * c });
    h += 5 * c;
    x += 5 * Math.sin(h);
    z += 5 * Math.cos(h);
  }
  return railTrack(stations);
})();
const rolling = (x, z) =>
  20 + 0.0045 * z + 2.2 * Math.sin(x / 41 + 0.7) * Math.cos(z / 57) + 0.9 * Math.sin((x + z) / 19) + 0.012 * Math.abs(x) ** 1.3;
for (const era of Object.keys(TRACK_ERAS))
  test(`${era}: no two parts pass into each other at any level, across chunk seams, for several seeds`, async () => {
    assert.deepEqual(await overlaps(buildTrack(route, { era, to: 70, chunk: 35, ground: trackGround(route, era, natural) })), []);
    for (const seed of [1, 2, 3])
      assert.deepEqual(await overlaps(buildTrack(reverse, { era, seed, ground: trackGround(reverse, era, rolling) })), [], `seed ${seed}`);
  });

// KB-TRACK-CRIBSEAM1: beyond the sleeper ends neighbouring crib cells met on the line square to the track through a
// sleeper's middle, while a cell whose own sleepers reached nearly to the trough kept to the turned sleeper's face out
// there; on this straight 416 m run (16 m stations, as a scene's rail polyline gives) a turned sleeper's face crossed
// that line and two cells passed 1 mm into each other at a chunk seam.
test('a long straight run: the crib cells either side of every sleeper meet and never cross', async () => {
  const era = 'us-1880-standard-light',
    stations = [];
  for (let x = 192; x <= 608; x += 16) stations.push({ centre: [x, 100 + trackSection(era).formation, 5] });
  const straight = railTrack(stations);
  assert.deepEqual(await overlaps(buildTrack(straight, { era, ground: () => 100, id: 'rail_track' })), []);
});

// KB-TRACK-CONTACTMODEL1: a kit truck rolls on `margo:contactTargetModel` (the track's id), so the track's scene names
// itself with `margo:contactModel`, and every level of its rails carries the rail running surface: otherwise the frame
// check met "Unresolved rolling contact" for every truck, whichever level a chunk drew.
test('a wheel rolling on the track by its id resolves on the rail heads at every LOD state', async () => {
  const { exportGLB } = await import('@margoengine/exporters/gltf');
  const { box } = await import('../packages/vehicles/tests/fixtures/test-caboose.js');
  const straight = railTrack(Array.from({ length: 11 }, (_, k) => ({ centre: [k * 10, 100, 0] })));
  for (const era of ['us-1880-standard-light', 'eu-1920-bullhead']) {
    const b = buildTrack(straight, { era, id: 'rail_track', to: 70, chunk: 35, ground: trackGround(straight, era, () => 98) });
    const half = b.section.contactBase / 2,
      r = 0.42;
    const track = join(dir, `rolled-${era}.glb`),
      wheel = join(dir, `wheel-${era}.glb`);
    writeFileSync(track, b.glb);
    // Two treads on the rail heads: the wheel's frame has its tread contact at y = 0.
    writeFileSync(
      wheel,
      exportGLB({
        nodes: [
          {
            name: 'wheelset',
            geometry: box([-0.1, 0, -half - 0.07], [0.1, 2 * r, half + 0.07]),
            material: { name: 'steel', color: [0.3, 0.3, 0.3, 1], roughness: 0.5, metalness: 1 },
            extras: {
              'margo:collider': 'mesh',
              'margo:contact': 'rolling',
              'margo:contactSurface': 'rail',
              'margo:contactTargetModel': 'rail_track',
              'margo:treads': [0, r, -half, r, 0, r, half, r],
              'margo:axle': [0, 0, 1],
            },
          },
        ],
      }),
    );
    const { position } = straight.at(52);
    const r2 = await auditContacts([track, wheel], { place: { [wheel]: [...position, 0] } });
    assert.deepEqual(
      [...r2.misses, ...r2.notAtRest].filter((m) => m.mode === 'rolling').map((m) => `${m.levels ?? ''} ${m.message}`),
      [],
      era,
    );
  }
});
