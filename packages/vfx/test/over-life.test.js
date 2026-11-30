import test from 'node:test';
import assert from 'node:assert/strict';
import { VFX } from '../dist/base.js';
import { overLife, followStep } from '../dist/over-life.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
test('over-life validates growth, signed spin, zero speed and animated limits', () => {
  assert.throws(() => new VFX({ overLife: { size: [1, 2] } }), /overLife/);
  for (const v of [
    {},
    { size: [1] },
    { size: [1, -1] },
    { speed: [0, Infinity] },
    { spin: [-1001, 0] },
    { velocityLimit: -1 },
  ])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), /overLife/);
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  const effect = new VFX(
    { capacity: 32, overLife: { size: [0, 4], speed: [0, 2], spin: [-2, 4], velocityLimit: [2, 0] } },
    { overLife },
  );
  h.engine.use(effect);
  h.frame();
  const curve = h.resources.find((r) => r.size === 528),
    counts = new Uint32Array(curve.data, 0, 4),
    values = new Float32Array(curve.data);
  assert.deepEqual([...counts], [2, 2, 2, 2]);
  assert.deepEqual([...values.slice(68, 70)], [0, 4]);
  assert.equal(h.resources.filter((r) => r.size === 512).length, 1);
  effect.dispose();
  assert.ok(h.resources.every((r) => r.destroyed));
  h.cleanup();
});

test('the spin curve turns the drawn billboard and mesh, and the simulation leaves the birth angle alone', async () => {
  const { mesh } = await import('../dist/mesh.js');
  const draw = (options, features) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX({ capacity: 8, initialCount: 8, overLife: { spin: [0, 4] }, ...options }, features);
    h.engine.use(effect);
    h.frame();
    const vertex = h.pipelines.filter((p) => p.vertex).map((p) => p.vertex.module.code),
      simulation = h.pipelines.filter((p) => p.compute).map((p) => p.compute.module.code),
      bound = h.groups.map((g) => g.entries.map((e) => e.binding));
    effect.dispose();
    h.cleanup();
    return { vertex, simulation, bound };
  };
  const billboard = draw({}, { overLife });
  // Ribbons (the record stamp), random atlas frames and mesh tumble axes key on rotation.x, the birth angle.
  assert.ok(billboard.simulation.every((c) => !/particles\[cold\+1\]=vec4f\(rotation\.x\+/.test(c)));
  assert.ok(
    billboard.vertex.some((c) =>
      c.includes(
        'let angle=p.rotation.x+p.rotation.y*(p.rotation.z-p.positionLife.w)+drawnSpin(p.rotation.z,p.positionLife.w);',
      ),
    ),
  );
  assert.ok(
    billboard.bound.some((b) => b.includes(27) && !b.includes(26)),
    'the billboard group binds the curves',
  );
  const meshed = draw({ mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] } }, { overLife, mesh });
  assert.ok(
    meshed.vertex.some(
      (c) => c.includes('meshCorners') && c.includes('let angle=r.x+r.y*(r.z-p.w)+drawnSpin(r.z,p.w);'),
    ),
  );
  assert.ok(
    meshed.bound.some((b) => b.includes(15) && b.includes(27)),
    'the mesh group binds the curves',
  );
});

test('overLife expand carries each birth out from the emitter with the size curve, past wind and drag (KB-VFX-SMOKEROD1)', () => {
  for (const v of [{ speed: [1, 1], expand: true }, { size: [1, 2], expand: 1 }])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), TypeError);
  const run = (expand) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX({ capacity: 32, overLife: { size: [1, 3], ...(expand ? { expand } : {}) } }, { overLife });
    h.engine.use(effect);
    h.frame();
    const code = h.pipelines.filter((p) => p.compute).map((p) => p.compute.module.code).join('|'),
      birth = h.resources.filter((r) => r.size === 32 * 16 || r.size === 32 * 32).map((r) => r.size);
    effect.dispose();
    h.cleanup();
    return { code, birth };
  };
  const on = run(true),
    off = run(false);
  // The offset from the emitter is kept at birth and moved by the size curve's change: a displacement, not a velocity.
  assert.ok(on.code.includes('birthOffset=vec4f(p.positionLife.xyz-f.emitterTime.xyz,0);lifeBirth[2u*i+1u]=birthOffset;'));
  assert.ok(on.code.includes('p.positionLife.xyz+p.velocitySize.xyz*dt+birthOffset.xyz*(lifeValue(2u,age)-lifeValue(2u,previousAge))'));
  assert.ok(on.birth.includes(32 * 32), 'two vec4s a slot');
  assert.ok(!off.code.includes('birthOffset'), 'left out, the kernel is as before');
  assert.ok(off.code.includes('var birthNow=lifeBirth[i];'));
});

test('overLife follow holds the velocity along the launch to the speed curve, and leaves it free across (KB-VFX-SMOKEROD1)', () => {
  for (const v of [{ size: [1, 2], follow: 4 }, { speed: [1, 1], follow: -1 }, { speed: [1, 1], follow: '4' }])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), /follow/);
  const code = (follow) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX({ capacity: 32, overLife: { speed: [1, 0.5], ...(follow ? { follow } : {}) } }, { overLife });
    h.engine.use(effect);
    h.frame();
    const out = h.pipelines.filter((p) => p.compute).map((p) => p.compute.module.code).join('|');
    effect.dispose();
    h.cleanup();
    return out;
  };
  assert.ok(code(4).includes('velocity-=along*dot(velocity-birth.xyz*lifeValue(1u,age),along)*(1.0-exp(-4.0*dt));'));
  assert.ok(!code(0).includes('along'), 'off, the kernel is as before');
  // A steady push along the launch: without follow the velocity runs away, with it the offset settles at a / rate.
  const birth = [0, 5, 0],
    a = [1, 3, 0];
  let free = [0, 5, 0],
    held = [0, 5, 0];
  for (let i = 0; i < 600; i++) {
    for (let k = 0; k < 3; k++) {
      free[k] += a[k] * 0.1;
      held[k] += a[k] * 0.1;
    }
    followStep(held, birth, 0.5, 4, 0.1);
  }
  assert.ok(Math.abs(free[1] - 2.5) > 150, 'the push adds up');
  assert.ok(Math.abs(held[1] - 2.5 - 3 / 4) < 0.25, `held at about a / rate: ${held[1]}`);
  assert.equal(held[0], free[0], 'across the launch the push acts in full');
  assert.deepEqual(followStep([1, 2, 3], [0, 0, 0], 1, 4, 0.1), [1, 2, 3], 'no launch, nothing to follow');
});
