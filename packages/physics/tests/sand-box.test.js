// A sand box striking a centring (`sandBox`, @margoengine/physics/structure): Beverloo's discharge W = C rho_b sqrt(g)
// (D - k d)^(5/2) (Beverloo, Leniger and van de Velde 1961; C 0.58 and k 1.5 from Nedderman et al. 1982), the plunger's
// drop from the volume run out, grains falling freely from the hole and heaping at the angle of repose.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { masonryArch, sandBox } from '../dist/structure.js';

const close = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol * Math.abs(b), `${what}: ${a} against ${b}`);

test('the discharge is Beverloo’s law: the 5/2 power of the hole less 1.5 grains, the same at any fill', () => {
  const box = sandBox({ orifice: 0.03, grain: 0.0005 }),
    De = 0.03 - 1.5 * 0.0005;
  close(box.rate, 0.58 * 1600 * Math.sqrt(9.81) * De ** 2.5, 1e-12, 'rate');
  const wide = sandBox({ orifice: 2 * De + 1.5 * 0.0005, grain: 0.0005, fill: 0.2 });
  close(wide.rate / box.rate, 2 ** 2.5, 1e-9, 'doubling the effective hole');
  assert.equal(sandBox({ fill: 0.3 }).rate, sandBox({ fill: 0.1 }).rate); // Janssen: the walls carry the column
  close(box.exitSpeed, box.rate / ((1600 * Math.PI * De * De) / 4), 1e-12, 'exit speed');
});

test('the plunger drops by the volume run out over the bore, from the opening until the sand is gone', () => {
  const box = sandBox({ bore: 0.3, fill: 0.15, orifice: 0.03, open: 2 }),
    area = (Math.PI * 0.3 * 0.3) / 4;
  assert.equal(box.drop(1.9), 0);
  for (const t of [3, 10, 20]) close(box.drop(t) * area * 1600, box.discharged(t), 1e-12, `mass at ${t} s`);
  close(box.drop(2 + box.duration), 0.15 - 0.03, 1e-12, 'travel');
  assert.equal(box.drop(2 + box.duration + 50), box.drop(2 + box.duration));
});

test('grains fall freely from the hole and heap at the angle of repose', () => {
  const box = sandBox({ height: 0.5, open: 0, grainsPerSecond: 200, seed: 7 }),
    fall = Math.sqrt((2 * 0.5) / 9.81),
    first = box.grains(0.5 * fall).at(-1); // the oldest grain, emitted at the opening
  assert.equal(first.landed, false);
  assert.ok(Math.abs(first.position[1] - -(9.81 * (0.5 * fall) ** 2) / 2) < 0.016); // within the hole's radius
  const heap = box.heap(10),
    volume = box.discharged(10) / 1600;
  close(heap.height, heap.radius * Math.tan((34 * Math.PI) / 180), 1e-6, 'repose');
  close((Math.PI * heap.radius ** 2 * heap.height) / 3, volume, 1e-6, 'heap volume');
  for (const g of box.grains(10).filter((g) => g.landed)) assert.ok(g.position[1] <= -0.5 + heap.height + 1e-9);
});

test('grains are a function of time alone: any frame in any order gives the same grains', () => {
  const box = sandBox({ seed: 3 }),
    later = box.grains(12),
    earlier = box.grains(4);
  assert.deepEqual(sandBox({ seed: 3 }).grains(4), earlier);
  assert.deepEqual(sandBox({ seed: 3 }).grains(12), later);
  assert.notDeepEqual(sandBox({ seed: 4 }).grains(4), earlier);
});

test('the box lowers an arch’s centring at the rate its sand runs', async () => {
  await Physics.load();
  const physics = new Physics(null, { fidelity: 'high' }),
    box = sandBox({ open: 1, fill: 0.15 }),
    built = masonryArch(physics, { radius: 2, thickness: 0.4, width: 0.6, centring: { lowering: box.drop } });
  for (let s = 0; s < 600; s++) physics.step();
  close(-built.centring.position[1], box.drop(10), 1e-4, 'centring drop at 10 s');
  for (const v of built.voussoirs) assert.ok(v.position[1] > 0); // the thick arch stands as its centring leaves it
});
