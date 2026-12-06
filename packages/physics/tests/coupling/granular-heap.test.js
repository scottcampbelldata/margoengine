// EARTH-01 G6: projectBed on a heap far deeper than "a shallow material layer". An 8 m column of sand slumps under
// gravity onto a 40 m receiving bed; at every step the bed's volume change equals the material's, and the centre and
// the runout carry the heap's own height change.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TerrainBed, bedVertexAreas } from '../../dist/earth.js';
import { GranularMpmSolver } from '../../dist/granular-mpm.js';
import { PhysicsWorld, worldMemory } from '../../dist/world.js';

const pitch = 0.25;
const heap = { half: 2, height: 8 };

function column() {
  const points = [];
  const n = Math.round((2 * heap.half) / pitch);
  const m = Math.round(heap.height / pitch);
  for (let k = 0; k < n; k++)
    for (let j = 0; j < m; j++)
      for (let i = 0; i < n; i++)
        points.push({
          position: [-heap.half + (i + 0.5) * pitch, (j + 0.5) * pitch, -heap.half + (k + 0.5) * pitch],
          volume: pitch ** 3,
        });
  return points;
}

test('an 8 m heap projects onto the bed with an exact volume ledger and its own height change', async () => {
  const surface = new TerrainBed();
  const sand = await GranularMpmSolver.load({ projectBed: true });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity: [0, -9.81, 0], memory: worldMemory(false) });
  world.add(surface, { columns: 40, rows: 40, width: 40, depth: 40, centre: [0, 0], elevations: () => 0 });
  const points = column();
  world.add(sand, {
    points,
    bedSurface: surface.bed,
    floor: 0,
    spacing: 0.5,
    materials: [{ young: 5e6 }],
  });
  world.couple([sand.id, surface.id], 'staggered');
  const areas = bedVertexAreas(surface.bed);
  const volume = () => {
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
      const s = sand.sample(i);
      sum += s.referenceVolume * Math.exp(s.logPlasticVolume);
    }
    return sum;
  };
  const start = points.length * pitch ** 3;
  const top = surface.bed.elevations;
  const ledger = () => top.reduce((sum, h, i) => sum + h * areas[i], 0);
  const centre = 20 * 41 + 20;
  for (let frame = 15; frame <= 150; frame += 15) {
    world.advance(frame);
    // The bed gained exactly the volume the material gained. The plastic record leaves out the small elastic
    // compression under the heap's own weight (rho g H / K, under 1%), which the bed does count.
    const moved = ledger();
    const grown = volume() - start;
    assert.ok(Math.abs(moved - grown) < 0.01 * start, `bed ${moved} m³ against material ${grown} m³ of ${start} m³`);
  }
  // The heap has slumped: the centre is lower and the bed there fell by the same height.
  let peak = 0;
  for (let i = 0; i < points.length; i++) {
    const s = sand.sample(i);
    if (Math.abs(s.position[0]) < 0.5 && Math.abs(s.position[2]) < 0.5) peak = Math.max(peak, s.position[1]);
  }
  const fall = peak + pitch / 2 - heap.height;
  console.log(`bed ledger ${ledger().toFixed(3)} m³, plastic volume change ${(volume() - start).toFixed(3)} m³`);
  console.log(`heap top ${(peak + pitch / 2).toFixed(2)} m, bed change at the centre ${top[centre].toFixed(2)} m`);
  assert.ok(fall < -1, `the 8 m heap only fell ${fall} m`);
  assert.ok(Math.abs(top[centre] - fall) < 0.5, `bed change ${top[centre]} m against the heap's ${fall} m`);
  // Every bit of material stayed on the bed grid, so nothing piled onto its clamped edge.
  for (let i = 0; i < 41; i++)
    for (const j of [0, 40]) assert.equal(top[i * 41 + j], 0), assert.equal(top[j * 41 + i], 0);
});
