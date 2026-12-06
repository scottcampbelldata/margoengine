// The track generator: rails swept on the very route the rail physics runs, at the era's gauge through curves, grades
// and cant; sleepers and joints at the era's spacing, seeded per instance and deterministic per seed; contact intent and
// LOD groups for the frame check; and a gate that rejects a planted defect of each kind.
import assert from 'node:assert/strict';
import test from 'node:test';
import { railTrack, RAIL_GAUGES, RAIL_HEAD_OFFSET } from '@margoengine/physics/rail';
import { buildTrack, trackCorridor, trackFindings, trackGround, trackSection, TRACK_ERAS } from '../dist/track.js';
import { wearFindings } from '../dist/wear.js';

// A 240 m left-hand curve of radius 200 m climbing 1 in 67, with cant ramping in and out (up to 0.06 rad).
function curve() {
  const stations = [];
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * 1.2;
    stations.push({
      centre: [Math.sin(a) * 200, i * 0.09, 200 - Math.cos(a) * 200],
      cant: 0.06 * Math.sin((Math.PI * i) / 40),
    });
  }
  return railTrack(stations);
}
const route = curve();
const eras = Object.keys(TRACK_ERAS);
const built = new Map(eras.map((era) => [era, buildTrack(route, { era, to: 130 })]));

for (const era of eras)
  test(`${era}: rails follow the route at the era's gauge through the canted, graded curve, and the gate passes`, () => {
    const b = built.get(era);
    assert.equal(b.route, route.key, 'built from the route the physics runs');
    assert.equal(b.section.contactBase, RAIL_GAUGES[TRACK_ERAS[era].gauge] + RAIL_HEAD_OFFSET);
    assert.deepEqual(trackFindings(b, route, { tolerance: 0.001 }), [], 'crowns within 1 mm of the contact base');
    assert.ok(b.sleepers.length > 100 && b.chunks.length === 2);
  });

test('sleepers and joints sit at the era spacing; the same seed gives the same bytes, another seed other sleepers', () => {
  const b = built.get('us-1880-standard-light');
  const era = TRACK_ERAS['us-1880-standard-light'];
  const gaps = b.sleepers.slice(1).map((s, i) => s.at - b.sleepers[i].at);
  const mean = gaps.reduce((x, y) => x + y, 0) / gaps.length;
  assert.ok(Math.abs(mean - era.sleeper.spacing.value) < 0.01, `mean spacing ${mean}`);
  assert.ok(Math.min(...gaps) > era.sleeper.width.value, 'no two sleepers overlap');
  const left = b.joints.filter((j) => j.side === 'left'),
    right = b.joints.filter((j) => j.side === 'right');
  assert.ok(Math.abs(left[1].at - left[0].at - era.rail.length.value) < 1e-9, '30 ft rails');
  assert.ok(Math.abs(right[0].at - left[0].at - era.rail.length.value / 2) < 1e-9, 'staggered joints');
  const again = buildTrack(route, { era: 'us-1880-standard-light', to: 130 });
  assert.deepEqual(again.glb, b.glb, 'deterministic per seed');
  const other = buildTrack(route, { era: 'us-1880-standard-light', to: 130, seed: 7 });
  assert.notDeepEqual(
    other.sleepers.map((s) => s.yaw),
    b.sleepers.map((s) => s.yaw),
  );
  // Seeded variation is present and bounded.
  const yaws = b.sleepers.map((s) => s.yaw);
  assert.ok(Math.max(...yaws) - Math.min(...yaws) > 0.02 && Math.max(...yaws.map(Math.abs)) < 0.12);
  assert.ok(b.sleepers.some((s) => s.cracked) && b.sleepers.some((s) => s.missing));
  // Welded rail has welds every factory length and no bars.
  const cwr = built.get('modern-concrete-cwr');
  assert.ok(cwr.joints.every((j) => j.welded));
});

test('every lod0 part carries contact intent; levels are named for lodSwitch; rails offer the rail surface', () => {
  const b = built.get('eu-1920-bullhead');
  const chunk = b.scene.nodes[0].children[0];
  assert.deepEqual(
    chunk.children.map((n) => n.name),
    ['c0_lod0', 'c0_lod1', 'c0_lod2'],
  );
  const lod0 = Object.fromEntries(chunk.children[0].children.map((n) => [n.name, n.extras]));
  assert.equal(lod0.c0_ballast_lod0['margo:contact'], 'embedded');
  assert.equal(lod0.c0_sleepers_lod0['margo:contactTarget'], 'c0_ballast');
  assert.equal(lod0.c0_fastenings_lod0['margo:contactTarget'], 'c0_sleepers');
  assert.equal(lod0.c0_rails_lod0['margo:contactTarget'], 'c0_fastenings', 'bullhead rails sit in their chairs');
  assert.equal(lod0.c0_rails_lod0['margo:surface'], 'rail');
  for (const n of Object.values(lod0)) assert.equal(n['margo:collider'], 'mesh');
  // Spiked track: the rails sit straight on the ties.
  const spiked = built.get('us-1880-narrow-gauge').scene.nodes[0].children[0].children[0].children;
  assert.equal(spiked.find((n) => n.name === 'c0_rails_lod0').extras['margo:contactTarget'], 'c0_sleepers');
  // The asset record names the era, gauge, sources and route.
  assert.equal(b.asset.kind, 'track');
  assert.equal(b.asset.generator.route, route.key);
  assert.ok(b.asset.sources.length >= 2);
  // The masks pass the vehicles too-clean gate.
  const masks = [];
  for (const c of b.scene.nodes[0].children) for (const n of c.children[0].children) masks.push(n.geometry.colors);
  assert.deepEqual(wearFindings([{ id: b.id, record: b.wear, masks }]), []);
});

test('the scene names its contact model and every level of the rails offers the rail surface (KB-TRACK-CONTACTMODEL1)', () => {
  for (const era of ['eu-1920-bullhead', 'us-1880-narrow-gauge']) {
    const b = buildTrack(route, { era, id: 'rail_track', to: 70, chunk: 35 });
    assert.deepEqual(b.scene.scene.extras, { 'margo:contactModel': 'rail_track' });
    for (const chunk of b.scene.nodes[0].children)
      for (const level of chunk.children) {
        const rails = level.children.find((n) => /_rails_lod\d$/.test(n.name));
        assert.equal(rails?.extras?.['margo:surface'], 'rail', `${era} ${level.name}`);
      }
  }
  assert.equal(built.get('eu-1920-bullhead').scene.scene.extras['margo:contactModel'], 'track-eu-1920-bullhead');
  assert.throws(() => buildTrack(route, { era: 'eu-1920-bullhead', id: 'terrain', to: 20 }), /terrain/);
});

test('the sleeper bottoms rest on the ballast bed and the rail feet on their seats, in the route frame', () => {
  const b = built.get('modern-concrete-cwr');
  const sec = b.section;
  const chunk = b.scene.nodes[0].children[0],
    o = chunk.translation;
  const sleepers = chunk.children[0].children.find((n) => n.name === 'c0_sleepers_lod0').geometry;
  // Lowest sleeper vertices lie on the bed, sec.bed below top of rail, measured along the banked up.
  let lowest = Infinity;
  for (let i = 0; i < sleepers.positions.length; i += 3) {
    const p = [sleepers.positions[i] + o[0], sleepers.positions[i + 1] + o[1], sleepers.positions[i + 2] + o[2]];
    const F = route.at(route.nearest(p));
    const up = (p[0] - F.position[0]) * F.up[0] + (p[1] - F.position[1]) * F.up[1] + (p[2] - F.position[2]) * F.up[2];
    lowest = Math.min(lowest, up);
  }
  assert.ok(Math.abs(lowest + sec.bed) < 0.002, `sleeper bottoms at ${lowest}, bed at ${-sec.bed}`);
});

test('the gate rejects a planted defect of each kind', () => {
  const fresh = () => buildTrack(route, { era: 'us-1880-standard-light', to: 130 });
  const codes = (b, r = route) => trackFindings(b, r).map((f) => f.code);
  // Another route: the picture would not be the track the physics runs.
  const other = railTrack([{ centre: [0, 0, 0] }, { centre: [0, 0, 200] }]);
  assert.ok(codes(fresh(), other).includes('track-route'));
  // The rails 5 mm out across the track (the curve starts heading +x, so across is z).
  const wide = fresh();
  const rails = wide.scene.nodes[0].children[0].children[0].children.find((n) => /rails_lod0/.test(n.name));
  for (let i = 0; i < rails.geometry.positions.length; i += 3) rails.geometry.positions[i + 2] += 0.005;
  assert.ok(codes(wide).includes('track-gauge'));
  // A chunk moved 1 cm: a seam.
  const seam = fresh();
  seam.scene.nodes[0].children[1].translation = seam.scene.nodes[0].children[1].translation.map((x) => x + 0.01);
  assert.ok(codes(seam).includes('track-seam'));
  // Every sleeper the same: repeats and too clean.
  const same = fresh();
  same.sleepers.forEach((s, i) => (same.sleepers[i] = { ...same.sleepers[0], at: same.sleepers[0].at + i * 0.56 }));
  const c = codes(same);
  assert.ok(c.includes('track-repeat') && c.includes('track-clean'), c.join());
  // Sleepers at the wrong spacing, and joints off the rail length.
  const spaced = fresh();
  spaced.sleepers.forEach((s, i) => (spaced.sleepers[i] = { ...s, at: i * 0.9 }));
  assert.ok(codes(spaced).includes('track-spacing'));
  const jointed = fresh();
  jointed.joints[2] = { ...jointed.joints[2], at: jointed.joints[2].at + 1 };
  assert.ok(codes(jointed).includes('track-joints'));
  // Nothing to check fails closed.
  assert.ok(codes({ ...fresh(), sleepers: [] }).includes('track-route'));
  assert.throws(() => buildTrack(route, { era: 'no-such-era' }), /Unknown track era/);
  assert.throws(() => buildTrack({}, { era: 'us-1880-standard-light' }), /RailTrack/);
});

test('trackGround grades the formation under the track with cut and fill slopes; trackCorridor gives its band', () => {
  const era = 'us-1880-standard-light';
  const sec = trackSection(era);
  const straight = railTrack([{ centre: [0, 10, 0] }, { centre: [0, 10, 100] }]);
  const hill = (x) => 10 + 0.2 * x; // natural ground rising to +x
  const g = trackGround(straight, era, hill);
  const formation = 10 - sec.formation;
  assert.ok(Math.abs(g(0, 50) - formation) < 1e-9, 'formation under the centreline');
  assert.ok(Math.abs(g(sec.halfWidth, 50) - formation) < 1e-9, 'formation out to the ballast toe');
  assert.equal(g(40, 50), hill(40), 'natural ground far away');
  const cut = g(sec.halfWidth + 0.5 + 1.5, 50);
  assert.ok(Math.abs(cut - (formation + 1)) < 1e-9, 'a 1:1.5 cut slope');
  assert.equal(g(0, -20), hill(0), 'past the route end');
  // The ballast toe meets that same ground.
  const b = buildTrack(straight, { era, ground: g, chunk: 50 });
  assert.deepEqual(trackFindings(b, straight), []);
  const band = trackCorridor(straight, era);
  assert.ok(band.halfWidth > sec.halfWidth && band.centreline.length === 51);
});

test('every era value carries its kind and a source or the reason it is assumed', () => {
  const walk = (era, v, path) => {
    if (v && typeof v === 'object' && 'value' in v && 'kind' in v) {
      assert.ok(Number.isFinite(v.value), path);
      if (v.kind === 'assumed') assert.ok(typeof v.assumed === 'string' && v.assumed.length > 8, path);
      else assert.ok(era.sources[v.source], `${path} cites ${v.source}`);
      return;
    }
    if (v && typeof v === 'object' && path.split('.').length < 4)
      for (const [k, x] of Object.entries(v)) if (k !== 'sources') walk(era, x, `${path}.${k}`);
  };
  for (const era of Object.values(TRACK_ERAS)) walk(era, era, era.id);
});

// KB-TRACK-LOOK1: the whole upper rail carried the polish mask, so the heads read as rust brightened; the band the wheels
// polish is the middle of the crown, as wide as the traffic makes it, and a disused line has none.
test('traffic sets the polished running band down the middle of each rail head; the crown beside it stays rusty', () => {
  const crown = (traffic) => {
    const b = buildTrack(route, { era: 'us-1880-standard-light', to: 30, traffic });
    assert.equal(b.traffic, traffic ?? 'regular');
    const node = b.scene.nodes[0].children[0].children[0].children.find((n) => n.name.endsWith('_rails_lod0'));
    const { positions, normals, colors } = node.geometry;
    const o = b.scene.nodes[0].children[0].translation;
    const out = { polished: 0, rusty: 0, widest: 0 };
    for (let i = 0, v = 0; i < positions.length; i += 3, v += 4) {
      if (normals[i + 1] < 0.999) continue;
      const p = [positions[i] + o[0], positions[i + 1] + o[1], positions[i + 2] + o[2]],
        F = route.at(route.nearest(p));
      const across = Math.abs(
        (p[0] - F.position[0]) * F.right[0] + (p[1] - F.position[1]) * F.right[1] + (p[2] - F.position[2]) * F.right[2],
      );
      const off = Math.abs(across - b.section.contactBase / 2);
      if (off > 0.05) continue;
      if (colors[v + 1] > 0.9) out.polished++, (out.widest = Math.max(out.widest, off));
      else if (colors[v + 1] < 0.2) out.rusty++;
    }
    return { ...out, material: node.material, deepTrack: trackFindings(b, route) };
  };
  const hw = TRACK_ERAS['us-1880-standard-light'].rail.headWidth.value / 2;
  const regular = crown(),
    heavy = crown('heavy'),
    disused = crown('disused');
  assert.ok(regular.polished > 0 && regular.rusty > 0, 'a band and rust beside it');
  assert.ok(Math.abs(regular.widest - 0.4 * hw) < 0.003, `band half width 0.4 of the head's (${regular.widest})`);
  assert.ok(heavy.widest > regular.widest + 0.002, 'heavy traffic widens it');
  assert.equal(disused.polished, 0, 'a disused line has none');
  for (const c of [regular, heavy, disused]) assert.deepEqual(c.deepTrack, [], 'the crown check accepts band edges');
  assert.deepEqual(regular.material.extras.masks.g, {
    color: [0.56, 0.57, 0.58],
    roughness: 0.25,
    metalness: 1,
    textured: false,
  });
  assert.throws(() => buildTrack(route, { era: 'us-1880-standard-light', to: 30, traffic: 'busy' }), /traffic must be/);
});

// KB-TRACK-LOOK1: the ballast showed its quarry-clean scan with a whitening fade and a hard grey edge at the toe, and
// declared no medium, so a library sleeper bedded in it read as an overlap.
test('the ballast is a medium the sleepers are bedded in, dusted with fines toward the toe and rust-stained under the rails', () => {
  const b = buildTrack(route, { era: 'us-1880-standard-light', to: 30 });
  const lod0 = b.scene.nodes[0].children[0].children[0].children,
    part = (p) => lod0.find((n) => n.name.endsWith(`_${p}_lod0`));
  assert.equal(part('ballast').extras['margo:medium'], 'ballast');
  assert.equal(part('crib').extras['margo:medium'], 'ballast');
  assert.equal(part('sleepers').extras['margo:embedsIn'], 'ballast');
  assert.ok(part('sleepers').extras['margo:embedDepth'] > 0.1 && part('sleepers').extras['margo:embedDepth'] <= 0.7);
  const ballast = part('ballast').geometry.colors;
  let toe = 0;
  for (let v = 3; v < ballast.length; v += 4) toe = Math.max(toe, ballast[v]);
  assert.equal(toe, 1, 'the skirt meets the ground as soil');
  const { masks, tint } = part('ballast').material.extras;
  assert.ok(
    tint.every((c) => c < 0.7),
    'the clean scan darkened',
  );
  assert.ok(masks.a.color.every((c) => c < 0.3) && masks.a.opacity > 0.8, 'fines, not a whitening fade');
  const crib = part('crib').geometry.colors;
  let stained = 0;
  for (let v = 1; v < crib.length; v += 4) if (crib[v] > 0.3) stained++;
  assert.ok(stained > 0, 'rust stains the stone under the rails');
});
