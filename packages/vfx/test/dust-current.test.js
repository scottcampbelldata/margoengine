// DustCurrent draws a dusty ground current as cloud puffs: one for each visible patch, standing on the ground as tall as
// the current is deep, its size weighted by the share of light its dust stops, 1 - exp(-tau).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DustCurrent } from '../dist/dust-current.js';

/** A current 20 m deep and optically thick within 40 m of the origin, thin beyond, over ground sloping up to the east. */
const source = {
  shape: { columns: 40, rows: 40, width: 200, depth: 200, centre: [0, 0] },
  sample(x, z, out) {
    const r = Math.hypot(x, z);
    out.depth = r < 60 ? 20 * (1 - r / 60) : 0;
    out.opacity = r < 40 ? 3 : r < 60 ? 0.05 : 0;
    return out;
  },
  ground: (x) => 0.1 * x,
};

test('a puff for each visible patch, on the ground, as tall as the current, sized by what its dust stops', () => {
  const dust = new DustCurrent(source, { stride: 2 }),
    puffs = dust.puffs();
  assert.ok(puffs.length > 0);
  for (const p of puffs) {
    const [x, y, z] = p.centre;
    assert.ok(Math.hypot(x, z) < 45, 'only the thick part is drawn: the thin edge stops under a tenth of the light');
    const deep = source.sample(x, z, { depth: 0, opacity: 0 }).depth;
    assert.ok(
      y >= source.ground(x) && y <= source.ground(x) + 20,
      `puff at ${y} m over ground ${source.ground(x)} (depth ${deep})`,
    );
    // A patch stops the mean of its cells' 1 - exp(-tau): all of the thick core's share inside, less at the thin edge.
    assert.ok(p.visibility <= 1 - Math.exp(-3) + 1e-12 && p.visibility >= 1 - Math.exp(-0.1));
    if (Math.hypot(x, z) < 30) assert.ok(Math.abs(p.visibility - (1 - Math.exp(-3))) < 1e-12);
  }
  // At most `most`: the stride widens rather than drop the current's edge.
  const few = new DustCurrent(source, { stride: 1, most: 20 }).puffs();
  assert.ok(few.length <= 20 && few.length > 0);
});

test('draw adds one cloud and replaces it on every draw, and clears it when the current is gone', () => {
  const added = [],
    removed = [],
    clouds = {
      add(options) {
        const cloud = { options: { ...options }, matrix: new Float32Array(16) };
        added.push(cloud);
        return cloud;
      },
      remove(cloud) {
        removed.push(cloud);
        return true;
      },
    },
    dust = new DustCurrent(source);
  dust.draw(clouds);
  dust.draw(clouds);
  assert.equal(added.length, 1, 'redrawn in place');
  const cloud = added[0];
  // The cloud's opacity is its puffs' mean visibility.
  const puffs = dust.puffs();
  assert.equal(cloud.options.segments, puffs.length);
  assert.ok(Math.abs(cloud.options.opacity - puffs.reduce((a, p) => a + p.visibility, 0) / puffs.length) < 1e-12);
  // Every puff lands inside the cloud's box (-1 to 1 on each axis).
  for (let i = 0; i < cloud.options.segments; i++) {
    const { point, volume } = cloud.options.distribute(i);
    assert.ok(point.every((v) => Math.abs(v) <= 1 + 1e-9) && volume > 0 && volume <= 1);
  }
  const gone = new DustCurrent({ ...source, sample: (_x, _z, out) => Object.assign(out, { depth: 0, opacity: 0 }) });
  gone.draw(clouds);
  assert.equal(added.length, 1, 'nothing visible, nothing added');
  dust.clear();
  assert.deepEqual(removed, [cloud]);
  assert.throws(() => new DustCurrent(source, { stride: 0 }), RangeError);
  assert.throws(() => new DustCurrent({}), TypeError);
});
