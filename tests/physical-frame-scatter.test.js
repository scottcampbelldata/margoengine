// The per-frame contact check of GPU scatters (@margoengine/scatter/contact-check; film contact coverage, section 5),
// through the frame tool (tools/shot/physical-frame.mjs): every drawn instance read back and met with the contact
// terrain, crowns and hero meshes hung on a grounded stem instance; planted defects (a floating, tilted or unbound
// instance, a forged binding, attachment or verifier, zero instances checked while some were drawn) all fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '@margoengine/core';
import { Scatter } from '@margoengine/scatter';
import { GrassScatter, grassBladeRoots } from '@margoengine/scatter/grass';
import {
  CROWN_REACH,
  attachToScatter,
  bindScatterContacts,
  verifyScatterContacts,
} from '@margoengine/scatter/contact-check';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { verifyGLTFSceneContacts } from '@margoengine/gltf/physics';
import { checkPhysicalFrame } from '../tools/shot/physical-frame.mjs';
import { setGroundClaim } from '../packages/shared/ground-claim.js';

globalThis.GPUBufferUsage ??= { COPY_DST: 8, COPY_SRC: 4, MAP_READ: 1, STORAGE: 128, UNIFORM: 64 };
globalThis.GPUMapMode ??= { READ: 1 };
const buffer = (bytes) => ({
  size: bytes.byteLength,
  bytes,
  mapAsync: async () => {},
  getMappedRange: () => bytes.buffer,
  unmap() {},
  destroy() {},
});
const device = {
  createBuffer: ({ size }) => buffer(new Uint8Array(size)),
  createCommandEncoder: () => ({
    copyBufferToBuffer: (from, at, to, into, size) => to.bytes.set(from.bytes.subarray(at, at + size), into),
    finish: () => ({}),
  }),
  queue: { submit() {} },
};
const UP = 2048 * 4096 + 2048; // the packed ground normal straight up
/** A box 1 m wide from local y = 0 to `height`. */
const box = (height = 2, half = 0.5) =>
  new Geometry(
    [-half, 0, -half, half, 0, -half, half, 0, half, -half, 0, half, 0, height, 0],
    [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4],
  );
/**
 * Gives `scatter` a last frame: ring 0 holds `instances` ([x, y, z, scale, yaw, packed normal, fade, fade mode]),
 * drawn as `drawn` (default their count); `align` the scatter's alignToGround.
 */
function drew(scatter, instances, { drawn = instances.length, align = 0 } = {}) {
  const slots = Math.max(4, instances.length),
    words = new Uint32Array(16);
  words[1] = drawn;
  const rings = [0, 1, 2].map((r) => {
    const f = new Float32Array(slots * 8);
    if (!r) instances.forEach((v, k) => f.set(v, k * 8));
    return buffer(new Uint8Array(f.buffer));
  });
  const values = new Float32Array(96);
  values[72] = align;
  const geometries = scatter.velocityParts?.()?.geometries ?? scatter.geometries;
  scatter.velocityParts = () => ({
    values,
    windBefore: new Float32Array(4),
    swayBefore: new Float32Array(4),
    cull: { instances: rings, commands: buffer(new Uint8Array(words.buffer)) },
    geometries,
  });
  return scatter;
}
// Ground at 100 + 0.01 x: 100.1 at x = 10.
const ground = { drawnHeightAt: (x) => 100 + 0.01 * x, drawnHoleAt: () => false };
function world(...scatters) {
  const engine = {
    gpu: device,
    store: { hidden: [], parents: [], tick() {} },
    scene: { meshes: new Map(), plugins: new Map(scatters.map((s, i) => ['scatter' + i, s])) },
    // Looking down -z from the origin: the six planes of a wide box x, y in [-50, 50], z in [-200, -0.1].
    camera: {
      planes: Float32Array.of(1, 0, 0, 50, -1, 0, 0, 50, 0, 1, 0, 50, 0, -1, 0, 150, 0, 0, -1, -0.1, 0, 0, 1, 200),
    },
  };
  return engine;
}
const check = async (engine) => {
  using terrain = bindTerrainContacts(engine, ground);
  void terrain;
  return verifyScatterContacts(engine);
};

test('every drawn instance stands in the drawn ground; floating, tilted, unbound or forged fails', async () => {
  const trunk = drew(new Scatter(box(), { count: 4 }), [[10, 99.8, -4, 1, 0.3, UP, 1, 0]]);
  const engine = world(trunk);
  await assert.rejects(check(engine), /A drawn scatter has no ground contact binding: scatter0/);
  bindScatterContacts(engine, trunk);
  assert.equal(await check(engine), 1);
  await assert.rejects(verifyScatterContacts(engine), /the scene has no contact terrain/);
  // Floating 10 cm, or buried 0.7 m: no instance is placed by a film's sampler, only met with the drawn ground.
  drew(trunk, [
    [10, 99.8, -4, 1, 0, UP, 1, 0],
    [10, 100.2, -4, 1, 0, UP, 1, 0],
  ]);
  await assert.rejects(
    check(engine),
    /Missing embedded contact with the terrain at scatter scatter0 ring 0 instance 1 ground point/,
  );
  drew(trunk, [[10, 99.4, -4, 1, 0, UP, 1, 0]]);
  await assert.rejects(check(engine), /Missing embedded contact/);
  // Laid along a 40 degree slope by alignToGround: not upright.
  drew(trunk, [[10, 99.8, -4, 1, 0, Math.round((0.64 * 0.5 + 0.5) * 4095) + 2048 * 4096, 1, 0]], { align: 1 });
  await assert.rejects(check(engine), /A scatter instance is not upright: scatter0 ring 0 instance 0/);
  // Zero checked while the draw drew one: only the far copy of a fade-band instance in the buffer.
  drew(trunk, [[10, 99.8, -4, 1, 0, UP, 0.5, 2]], { drawn: 1 });
  await assert.rejects(check(engine), /No instances checked while scatter scatter0 drew 1/);
  // A binding written straight into the registry, as a film could not issue it.
  const forged = drew(new Scatter(box(), { count: 4 }), [[10, 99.8, -4, 1, 0, UP, 1, 0]]);
  globalThis[Symbol.for('margoengine.scatter-contacts.v1')].set(forged, Object.freeze({ engine }));
  await assert.rejects(check(world(forged)), /no ground contact binding/);
  assert.throws(() => bindScatterContacts(engine, {}), TypeError);
});

test('a grass clump meets the ground at every blade root the vertex stage builds', async () => {
  const shape = { blades: 6, radius: 0.4, tussock: 0.5 };
  const roots = grassBladeRoots(shape, 1.25);
  assert.equal(roots.length, 18);
  assert.deepEqual(roots, grassBladeRoots(shape, 1.25));
  assert.notDeepEqual(roots, grassBladeRoots(shape, 1.5));
  for (let k = 0; k < 18; k += 3) assert.ok(roots[k + 1] === 0 && Math.hypot(roots[k], roots[k + 2]) <= 0.4);
  const grass = drew(new GrassScatter({ count: 4, grass: shape }), [[10, 100.05, -4, 1, 1.25, UP, 1, 0]]);
  const engine = world(grass);
  bindScatterContacts(engine, grass);
  assert.equal(await check(engine), 1);
  drew(grass, [[10, 100.15, -4, 1, 1.25, UP, 1, 0]]);
  await assert.rejects(
    check(engine),
    /Missing embedded contact with the terrain at scatter scatter0 ring 0 instance 0 ground point/,
  );
});

test('a crown hangs on a drawn grounded stem instance, a hero mesh on its one-instance stem', async () => {
  const at = [10, 99.8, -4, 1, 0.7, UP, 1, 0];
  // Both declare a reach far past what they draw: the bound is CROWN_REACH times the trunk the verifier read (16 m).
  const trunk = drew(new Scatter(box(8, 0.3), { count: 4, reach: 100 }), [at]);
  const crown = drew(new Scatter(box(3, 2), { count: 4, reach: 100 }), [at]);
  const engine = world(trunk, crown);
  assert.throws(() => bindScatterContacts(engine, crown, { on: trunk }), /bound to the ground/);
  bindScatterContacts(engine, trunk);
  bindScatterContacts(engine, crown, { on: trunk });
  assert.equal(await check(engine), 2);
  // A crown instance where no stem stands.
  drew(crown, [at, [12, 99.8, -4, 1, 0, UP, 1, 0]]);
  await assert.rejects(check(engine), /does not hang inside a drawn grounded stem: scatter1 ring 0 instance 1/);
  drew(crown, [at]);
  // A crown more than CROWN_REACH times its stem: a 3 m crown on a 1 m stem fails; its own size never widens the bound.
  {
    const stub = drew(new Scatter(box(1, 0.3), { count: 4, reach: 100 }), [at]),
      fits = drew(new Scatter(box(1.5, 0.5), { count: 4, reach: 100 }), [at]),
      big = drew(new Scatter(box(3, 2), { count: 4, reach: 100 }), [at]),
      under = world(stub, fits),
      small = world(stub, big);
    bindScatterContacts(under, stub);
    bindScatterContacts(under, fits, { on: stub });
    assert.equal(await check(under), 2); // 1.5 m, inside twice the 1 m stem
    bindScatterContacts(small, stub);
    bindScatterContacts(small, big, { on: stub });
    await assert.rejects(check(small), /does not hang inside a drawn grounded stem: scatter1 ring 0 instance 0/);
  }

  // The hero's twigs: a mesh at the stem instance's own transform, its lowest point inside the stem's reach.
  const m = await (await import('@margoengine/scatter/read')).readScatter(engine, trunk);
  const matrix = m.rings[0].transforms.slice(0, 16);
  const twigs = { id: 0, name: 'Hero twigs', geometry: box(1, 1), matrix: Float32Array.from(matrix) };
  twigs.geometry.vertices.forEach((_, i, v) => i % 6 === 1 && (v[i] += 2)); // from 2 m to 3 m up the stem
  engine.scene.meshes.set(0, twigs);
  engine.store.hidden.push(false);
  engine.store.parents.push(-1);
  // The scene check defers an attached mesh to the scatter verifier, and fails it without an issued attachment.
  {
    using terrain = bindTerrainContacts(engine, ground);
    void terrain;
    assert.throws(() => verifyGLTFSceneContacts(engine), /Missing model-owned collision for drawn mesh Hero twigs/);
    attachToScatter(twigs, trunk);
    assert.throws(() => verifyGLTFSceneContacts(engine), /No physical surfaces verified/);
  }
  assert.equal(await check(engine), 3);
  twigs.matrix[13] += 0.01;
  await assert.rejects(check(engine), /An attached mesh does not stand at its stem instance: Hero twigs/);
  twigs.matrix[13] -= 0.01;
  const fits = twigs.geometry,
    twig = (x, y) => new Geometry([-1, 2, -1, 1, 2, 1, x, y, 0], [0, 1, 0, 0, 1, 0, 0, 1, 0], [0, 1, 2]);
  assert.equal(CROWN_REACH, 2);
  // A twig 17 m out, inside the 100 m declared reach but past twice the 8 m stem.
  twigs.geometry = twig(17, 2);
  await assert.rejects(check(engine), /reaches outside its stem instance: Hero twigs/);
  // Its lowest vertices well inside, one upper vertex out: the whole mesh is bounded, not its lowest point.
  twigs.geometry = twig(0, 17);
  await assert.rejects(check(engine), /reaches outside its stem instance: Hero twigs/);
  // Below the stem's ground line.
  twigs.geometry = twig(0, -0.1);
  await assert.rejects(check(engine), /reaches outside its stem instance: Hero twigs/);
  // Measured by content: a twig that passed, then moved out in place, fails on the next check.
  twigs.geometry = twig(1, 2);
  assert.equal(await check(engine), 3);
  twigs.geometry.vertices[12] = 17;
  await assert.rejects(check(engine), /reaches outside its stem instance: Hero twigs/);
  twigs.geometry = fits;
  assert.equal(await check(engine), 3);
  // The stem culled: a mesh in view fails, one out of view is not in the picture.
  drew(trunk, []);
  drew(crown, []);
  await assert.rejects(check(engine), /An attached mesh is drawn without its stem instance: Hero twigs/);
  twigs.matrix[14] = 50; // behind the camera
  assert.equal(await check(engine), 0);
  // An attachment written straight into the registry.
  globalThis[Symbol.for('margoengine.scatter-attachments.v1')].set(twigs, Object.freeze({ scatter: trunk }));
  await assert.rejects(check(engine), /attachment was not issued by its package/);
});

test('a ring mesh given new vertices while the check awaits a readback is measured again', async () => {
  const shared = box(),
    first = drew(new Scatter(shared, { count: 4 }), [[10, 99.8, -4, 1, 0, UP, 1, 0]]),
    second = drew(new Scatter(shared, { count: 4 }), [[10, 99.8, -4, 1, 0, UP, 1, 0]]),
    engine = world(first, second);
  bindScatterContacts(engine, first);
  bindScatterContacts(engine, second);
  assert.equal(await check(engine), 2);
  // During the second scatter's readback the shared mesh is lifted 1 m: its ring now floats.
  const lifted = Float32Array.from(shared.vertices, (x, i) => (i % 6 === 1 ? x + 1 : x)),
    submit = device.queue.submit;
  let submits = 0;
  device.queue.submit = (...args) => {
    if (++submits === 2) shared.vertices = lifted;
    return submit.apply(device.queue, args);
  };
  try {
    await assert.rejects(
      check(engine),
      /Missing embedded contact with the terrain at scatter scatter1 ring 0 instance 0/,
    );
  } finally {
    device.queue.submit = submit;
  }
  // The same lift written into the same array in place during the readback: the array keeps its identity.
  shared.vertices = Float32Array.from(lifted, (x, i) => (i % 6 === 1 ? x - 1 : x));
  assert.equal(await check(engine), 2);
  submits = 0;
  device.queue.submit = (...args) => {
    if (++submits === 2) for (let i = 1; i < shared.vertices.length; i += 6) shared.vertices[i] += 1;
    return submit.apply(device.queue, args);
  };
  try {
    await assert.rejects(
      check(engine),
      /Missing embedded contact with the terrain at scatter scatter1 ring 0 instance 0/,
    );
  } finally {
    device.queue.submit = submit;
  }
});

test('two verifier calls in flight at once each measure their own frame', async () => {
  const shared = box(),
    grounded = drew(new Scatter(shared, { count: 4 }), [[10, 99.8, -4, 1, 0, UP, 1, 0]]),
    floating = drew(new Scatter(shared, { count: 4 }), [[10, 100.3, -4, 1, 0, UP, 1, 0]]),
    a = world(grounded),
    b = world(floating);
  bindScatterContacts(a, grounded);
  bindScatterContacts(b, floating);
  const [ok, bad] = await Promise.allSettled([check(a), check(b)]);
  assert.deepEqual(ok, { status: 'fulfilled', value: 1 });
  assert.match(bad.reason?.message, /Missing embedded contact with the terrain at scatter scatter0 ring 0 instance 0/);
  // The mesh lowered 0.6 m in place while both calls await their readbacks: both measure it after their own.
  const submit = device.queue.submit;
  let submits = 0;
  device.queue.submit = (...args) => {
    if (++submits === 2) for (let i = 1; i < shared.vertices.length; i += 6) shared.vertices[i] -= 0.6;
    return submit.apply(device.queue, args);
  };
  try {
    const [deep, sunk] = await Promise.allSettled([check(a), check(b)]);
    assert.match(deep.reason?.message, /Missing embedded contact with the terrain at scatter scatter0/);
    assert.deepEqual(sunk, { status: 'fulfilled', value: 1 }); // its 100.3 m base now 0.4 m into the 100.1 m ground; the other 0.9 m, too deep
  } finally {
    device.queue.submit = submit;
  }
});

test('the frame check runs the scatter verifier it imported itself and refuses a forged one', async () => {
  const trunk = drew(new Scatter(box(), { count: 4 }), [[10, 99.8, -4, 1, 0, UP, 1, 0]]);
  const engine = world(trunk);
  bindScatterContacts(engine, trunk);
  // One rooted scene mesh for the scene check: a ground claim at (10, 99.8, -4).
  const stem = {
    id: 0,
    name: 'Stem',
    geometry: box(),
    matrix: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 99.8, -4, 1),
  };
  engine.scene.meshes.set(0, stem);
  setGroundClaim(stem, '@margoengine/biomes/conifer-stands', [0.3, 0, 0, -0.3, 0, 0, 0, 0, 0.3]);
  const own = { scene: verifyGLTFSceneContacts, scatter: verifyScatterContacts };
  using terrain = bindTerrainContacts(engine, ground);
  void terrain;
  assert.equal(await checkPhysicalFrame(engine, undefined, 0, false, own), 2);
  assert.throws(
    () => checkPhysicalFrame(engine, undefined, 0, false, { scene: own.scene }),
    /Missing the package reference for the verify-scatter-contacts verifier/,
  );
  assert.throws(
    () => checkPhysicalFrame(engine, undefined, 0, false, { scene: own.scene, scatter: async () => 0 }),
    /The installed verify-scatter-contacts verifier is not its package's own/,
  );
  drew(trunk, [[10, 100.3, -4, 1, 0, UP, 1, 0]]);
  await assert.rejects(
    checkPhysicalFrame(engine, undefined, 0, false, own),
    /Missing embedded contact with the terrain at scatter/,
  );
});
