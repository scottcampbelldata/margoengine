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
  const curve = h.resources.find((r) => r.size === 928),
    counts = new Uint32Array(curve.data, 0, 8),
    values = new Float32Array(curve.data);
  assert.deepEqual([...counts], [2, 2, 2, 2, 0, 0, 0, 0]);
  assert.deepEqual([...values.slice(72, 74)], [0, 4]);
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
  for (const v of [
    { speed: [1, 1], expand: true },
    { size: [1, 2], expand: 1 },
  ])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), TypeError);
  const run = (expand) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX({ capacity: 32, overLife: { size: [1, 3], ...(expand ? { expand } : {}) } }, { overLife });
    h.engine.use(effect);
    h.frame();
    const code = h.pipelines
        .filter((p) => p.compute)
        .map((p) => p.compute.module.code)
        .join('|'),
      birth = h.resources.filter((r) => r.size === 32 * 16 || r.size === 32 * 32).map((r) => r.size);
    effect.dispose();
    h.cleanup();
    return { code, birth };
  };
  const on = run(true),
    off = run(false);
  // The offset from the emitter is kept at birth and moved by the size curve's change: a displacement, not a velocity.
  assert.ok(
    on.code.includes('birthOffset=vec4f(p.positionLife.xyz-f.emitterTime.xyz,0);lifeBirth[2u*i+1u]=birthOffset;'),
  );
  assert.ok(
    on.code.includes(
      'p.positionLife.xyz+p.velocitySize.xyz*dt+birthOffset.xyz*(lifeValue(2u,age)-lifeValue(2u,previousAge))',
    ),
  );
  assert.ok(on.birth.includes(32 * 32), 'two vec4s a slot');
  assert.ok(!off.code.includes('birthOffset'), 'left out, the kernel is as before');
  assert.ok(off.code.includes('var birthNow=lifeBirth[i];'));
});

test('overLife follow holds the velocity along the launch to the speed curve, and leaves it free across (KB-VFX-SMOKEROD1)', () => {
  for (const v of [
    { size: [1, 2], follow: 4 },
    { speed: [1, 1], follow: -1 },
    { speed: [1, 1], follow: '4' },
  ])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), /follow/);
  const code = (follow) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX(
      { capacity: 32, overLife: { speed: [1, 0.5], ...(follow ? { follow } : {}) } },
      { overLife },
    );
    h.engine.use(effect);
    h.frame();
    const out = h.pipelines
      .filter((p) => p.compute)
      .map((p) => p.compute.module.code)
      .join('|');
    effect.dispose();
    h.cleanup();
    return out;
  };
  assert.ok(code(4).includes('velocity-=along*dot(velocity-birth.xyz*lifeValue(1u,age),along)*(1.0-exp(-4.0*dt));'));
  assert.ok(!code(0).includes('along'), 'off, the kernel is as before');
  // A steady push along the launch: without follow the velocity runs away, with it the offset settles at a / rate.
  const birth = [0, 5, 0],
    a = [1, 3, 0];
  const free = [0, 5, 0],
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

// KB-VFX-SMOKEGPU1: a rate held over the whole life pulled smoke puffs under a roof toward the speed they met it with,
// against the roof and out of the layer; a curve of rates lets it stop where other forces take over.
test('overLife follow takes a curve of rates over life: channel 6, read by age (KB-VFX-SMOKEGPU1)', () => {
  for (const v of [
    { speed: [1, 1], follow: [4] },
    { speed: [1, 1], follow: [4, -1] },
    { size: [1, 2], follow: [4, 0] },
  ])
    assert.throws(() => new VFX({ overLife: v }, { overLife }), /overLife/);
  assert.doesNotThrow(
    () => new VFX({ overLife: { size: [1, 2], follow: [0, 0] } }, { overLife }),
    'all 0 needs no speed',
  );
  const h = optionalGPU();
  h.engine.stats = { drawCalls: 0 };
  const effect = new VFX({ capacity: 32, overLife: { speed: [1, 0.5], follow: [4, 4, 0] } }, { overLife });
  h.engine.use(effect);
  h.frame();
  const code = h.pipelines
      .filter((p) => p.compute)
      .map((p) => p.compute.module.code)
      .join('|'),
    curve = h.resources.find((r) => r.size === 928),
    counts = new Uint32Array(curve.data, 0, 8),
    values = new Float32Array(curve.data);
  assert.ok(code.includes('struct OverLife {counts:vec4u,more:vec4u,values:array<vec4f,56>}'), 'room for seven curves');
  assert.ok(code.includes('*(1.0-exp(-lifeValue(6u,age)*dt));'), 'the rate is read by age');
  assert.equal(counts[6], 3, 'its count rides in more.z');
  assert.deepEqual([...values.slice(200, 203)], [4, 4, 0], 'channel 6');
  effect.dispose();
  h.cleanup();
});

test('overLife turbulence and frequency scale the curl churn over life, along the launch by the phase crossed (KB-VFX-SMOKEMEANDER1)', async () => {
  const { nodes } = await import('../dist/nodes.js');
  assert.throws(() => new VFX({ overLife: { turbulence: [1] } }, { overLife }), /overLife/);
  assert.throws(() => new VFX({ overLife: { frequency: [1, -1] } }, { overLife }), /overLife/);
  const run = (overLifeValue, features = { overLife }) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX(
      {
        capacity: 16,
        velocity: [0, 3, 0],
        overLife: overLifeValue,
        ...(features.nodes
          ? {
              nodes: {
                graph: [
                  { op: 'const', value: [0, 1, 0] },
                  { op: 'force', inputs: [0] },
                ],
              },
            }
          : {}),
      },
      features,
    );
    h.engine.use(effect);
    h.frame();
    const simulation = h.pipelines
        .filter((p) => p.compute)
        .map((p) => p.compute.module.code)
        .join('\n'),
      curve = h.resources.find((r) => r.size === 928);
    const out = { simulation, counts: [...new Uint32Array(curve.data, 0, 8)], values: new Float32Array(curve.data) };
    effect.dispose();
    h.cleanup();
    return out;
  };
  // The stock churn is untouched without the curves.
  const plain = run({ size: [1, 2] }, { overLife, nodes });
  assert.ok(plain.simulation.includes('let q=p*frequency+f.emitterTime.w*0.3;'));
  assert.ok(!plain.simulation.includes('churnAt('));
  const churned = run({ speed: [1, 0.5], turbulence: [1, 0.5], frequency: [1, 0.25] }, { overLife, nodes });
  assert.deepEqual(churned.counts, [0, 2, 0, 0, 2, 2, 0, 0]);
  assert.deepEqual([...churned.values.slice(136, 138)], [1, 0.5], 'the turbulence curve is channel 4');
  assert.deepEqual([...churned.values.slice(168, 170)], [1, 0.25], 'the frequency curve is channel 5');
  // Every force line that calls the noise gets the curves (nodes rewrites the force line, not the noise).
  assert.ok(churned.simulation.includes('return curl*f.physics.x*lifeValue(4u,churnAge);'));
  assert.ok(churned.simulation.includes('var frequency=f.physics.y*lifeValue(5u,churnAge);'));
  assert.ok(churned.simulation.includes('(churnBorn*0.3+churnPhase)*pow(k,0.6666667)'));
  const kernels = churned.simulation.split('fn churnAt(').length - 1;
  assert.ok(kernels > 0);
  assert.equal(churned.simulation.split('churnAt(').length - 1, 3 * kernels, 'declared, set at the load and at birth');
  // Turbulence alone scales the strength and keeps the stock field.
  const strength = run({ turbulence: [2, 1] });
  assert.ok(strength.simulation.includes('return curl*f.physics.x*lifeValue(4u,churnAge);'));
  assert.ok(strength.simulation.includes('let q=p*frequency+f.emitterTime.w*0.3;'));
});

// KB-VFX-SMOKELIFE1: a 3,600 s smoke life's 32 even samples were 116 s apart, so a minute-old puff took its whole speed
// and size from one straight segment (Fauld fr058's white columns stood as smooth tubes). `spacing` crowds them toward
// birth: sample k at (k / (n - 1))^spacing of the life.
test('overLife spacing crowds the samples toward birth: the uniform carries it, every lookup and integral follows it (KB-VFX-SMOKELIFE1)', () => {
  for (const bad of [0.5, 9, '2'])
    assert.throws(() => new VFX({ overLife: { size: [1, 2], spacing: bad } }, { overLife }), /spacing/);
  const run = (value) => {
    const h = optionalGPU();
    h.engine.stats = { drawCalls: 0 };
    const effect = new VFX({ capacity: 16, velocity: [0, 3, 0], overLife: value }, { overLife });
    h.engine.use(effect);
    h.frame();
    const simulation = h.pipelines
        .filter((p) => p.compute)
        .map((p) => p.compute.module.code)
        .join('\n'),
      curve = h.resources.find((r) => r.size === 928);
    const out = { simulation, values: new Float32Array(curve.data.slice(0)) };
    effect.dispose();
    h.cleanup();
    return out;
  };
  assert.equal(run({ size: [1, 2] }).values[7], 0, 'unset: 0, read as even');
  const warped = run({ speed: [1, 0.5], frequency: [1, 0.5], spacing: 2.5 });
  assert.equal(warped.values[7], 2.5, 'the fourth more count carries it');
  assert.ok(
    warped.simulation.includes(
      'fn lifeWarp()->f32 {let w=bitcast<f32>(lifeCurves.more.w);return select(1.0,w,w>0.0);}',
    ),
  );
  assert.ok(warped.simulation.includes('let x=pow(clamp(t,0.0,1.0),1.0/lifeWarp())*f32(n-1u);'), 'the lookup');
  assert.ok(warped.simulation.includes('let a=pow(f32(k)/31.0,lifeWarp());'), 'the phase integral');
  // The lookup by hand: at spacing 2.5 the samples [1, 0.5] of a 2-sample curve, at a quarter of the life, read
  // 1 - 0.5 x 0.25^(1/2.5) = 0.7128 (an even lookup reads 0.875).
  const x = 0.25 ** (1 / 2.5);
  assert.ok(Math.abs(1 + (0.5 - 1) * x - 0.7128) < 1e-4);
});
