// The Fauld crater's walls as the 1944 ground left them (scenes/fauld-dig.ts): the spoil that slid off the walls heaped
// at their feet (the talus of clods and rubble), the slumps' scars round the rim (fauldSlumps) and the beds the walls
// cut (FAULD_STRATA, FAULD_BEDS): the gypsum a pale nodular band in its mudstone.
import assert from 'node:assert/strict';
import test from 'node:test';
import { LOW_SPEED_GROUNDS, settleSpoil } from '@margoengine/physics/crater';
import { resolveEvent, sampleEvent, strataColor } from '@margoengine/terrain/ground-change';
import { FAULD_BLASTS, fauldDig } from '../dist/fauld-blast.js';
import { FAULD_BEDS, FAULD_STRATA, fauldSlumps } from '../dist/fauld-blast.js';

const dig = await fauldDig(FAULD_BLASTS, 9.80665, { height: () => 0 }),
  crater = [resolveEvent(dig.event, 0, 0), resolveEvent(dig.secondaries, 1, 0)],
  out = new Float64Array(16),
  ground = (events) => (x, z) => {
    out.fill(0);
    for (const e of events) sampleEvent(e, x, z, 3600, 0, out);
    return out[0];
  };

test("the settled spoil heaps at the walls' feet as a talus, no column taller than repose lets it stand", () => {
  const settled = settleSpoil(dig.spoil, ground(crater), LOW_SPEED_GROUNDS.wetClay.repose),
    c = dig.event.center,
    { columns, cell, origin } = dig.spoil,
    at = (field, x) =>
      field.mass[Math.floor((c[0] + x - origin[0]) / cell) + Math.floor((c[1] - origin[1]) / cell) * columns];
  // The upper walls shed their spoil; the ground below them, at the foot of the steep wall, gathered it.
  const wall = 0.9 * dig.radius,
    foot = 0.6 * dig.radius;
  assert.ok(at(settled, wall) < 0.1 * at(dig.spoil, wall), 'the upper wall shed its spoil');
  assert.ok(
    at(settled, -foot) > at(dig.spoil, -foot) || at(settled, foot) > at(dig.spoil, foot),
    'the foot gathered it',
  );
  // Heaped at repose: the deepest spoil is metres, not the 50 m column one cell once held.
  const deepest = Math.max(...settled.mass) / settled.bulk;
  assert.ok(deepest < 20, `deepest talus ${deepest} m`);
});

test('six slumps scar the rim: crowned on it, sized by the ring the walls slumped back by, their lobes to the floor', () => {
  const slumps = fauldSlumps(dig),
    c = dig.event.center,
    ring = dig.radius - dig.lip / 1.25;
  assert.equal(slumps.length, 6);
  const angles = [];
  for (const s of slumps) {
    assert.equal(s.kind, 'slide');
    assert.ok(Math.abs(Math.hypot(s.from[0] - c[0], s.from[1] - c[1]) - dig.radius) < 1e-9, 'crowned on the rim');
    assert.ok(Math.hypot(s.to[0] - c[0], s.to[1] - c[1]) < 0.5 * dig.radius, 'its lobe runs to the floor');
    assert.ok(Math.abs(s.width - 2 * ring) < 1e-9 && Math.abs(s.depth - ring / 4) < 1e-9);
    angles.push(Math.atan2(s.from[1] - c[1], s.from[0] - c[0]));
    resolveEvent(s, 0, 0);
  }
  // One in each sixth of the rim, none on top of another.
  angles.sort((a, b) => a - b);
  for (let k = 1; k < angles.length; k++) assert.ok(angles[k] - angles[k - 1] > 0.2);
  // A scar cuts the wall below the rim: the ground there is lower than the crater alone left it.
  const s = slumps[0],
    mid = [s.from[0] + (s.to[0] - s.from[0]) * 0.1, s.from[1] + (s.to[1] - s.from[1]) * 0.1];
  assert.ok(ground([...crater, resolveEvent(s, 2, 0)])(...mid) < ground(crater)(...mid) - 0.5);
});

test('the beds: the gypsum a pale nodular band in its mudstone, not a white line, the beds dipping gently south', () => {
  const soil = [0.3, 0.21, 0.13],
    luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2],
    mudstone = strataColor(FAULD_STRATA, soil, 20),
    band = strataColor(FAULD_STRATA, soil, 31),
    white = [0.78, 0.76, 0.72];
  assert.ok(luma(band) > 1.2 * luma(mudstone), 'paler than the mudstone round it');
  assert.ok(luma(band) < 0.45 * luma(white), 'far from the white line it drew as');
  assert.deepEqual(FAULD_BEDS, { bedDip: 2, bedToward: 0, bedWander: 2, noduleSize: 0.3 });
});
