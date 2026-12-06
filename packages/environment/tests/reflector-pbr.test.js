import test from 'node:test';
import assert from 'node:assert/strict';
import { PBRReflector, reflectorFresnel, reflectorBlurFraction } from '../dist/reflector-pbr.js';
import { Reflector } from '../dist/reflector.js';

test('Fresnel floor follows Schlick endpoints and contact blur follows world distance', () => {
  assert.equal(reflectorFresnel(1), 0.04);
  assert.equal(reflectorFresnel(0), 1);
  assert.equal(reflectorFresnel(0.5), 0.07);
  for (let i = 0; i <= 100; i++) {
    const cosine = i / 100;
    assert.ok(reflectorFresnel(cosine) >= 0.04 && reflectorFresnel(cosine) <= 1);
    assert.equal(reflectorFresnel(cosine, 1), 1);
  }
  assert.equal(reflectorBlurFraction(0), 0);
  assert.equal(reflectorBlurFraction(5), 0.5);
  assert.equal(reflectorBlurFraction(20), 1);
  for (const v of [-1, NaN, Infinity]) {
    assert.throws(() => reflectorFresnel(v));
    assert.throws(() => reflectorBlurFraction(v));
  }
  assert.throws(() => reflectorBlurFraction(1, 0));
  assert.throws(() => reflectorBlurFraction(1, Number.MIN_VALUE));
  assert.throws(() => reflectorBlurFraction(1, Number.MAX_VALUE));
});

test('PBR floor owns the existing capture lifecycle and extends only its surface shader and data', () => {
  const plain = new Reflector(),
    floor = new PBRReflector({ baseColor: [0.2, 0.3, 0.4], ior: 1.33, metalness: 0.5 });
  assert.ok(floor instanceof Reflector);
  assert.equal(plain.surfaceUniformLength, 64);
  assert.equal(floor.surfaceUniformLength, 96);
  assert.doesNotMatch(plain.surfaceShader, /captureDepth|pbrEye/);
  assert.match(floor.surfaceShader, /captureDepth:texture_depth_2d/);
  assert.match(floor.surfaceShader, /pbrInv\*vec4f/);
  const aspects = [];
  floor.target.depth = {
    createView(options) {
      aspects.push(options.aspect);
      return {};
    },
  };
  assert.ok(floor.surfaceDepth);
  assert.ok(floor.surfaceDepth);
  assert.deepEqual(aspects, ['depth-only'], 'sample the depth aspect only, including stencil captures');
  floor.target.depth = undefined;
  assert.match(floor.surfaceShader, /let lod=u.size.z\*clamp\(planeDistance\/u.pbr.z/);
  floor.camera.update(1, true);
  const values = new Float32Array(96);
  floor.surfaceUniforms({ camera: { position: [2, 3, 4] } }, values);
  assert.deepEqual([...values.slice(64, 67)], [2, 3, 4]);
  assert.deepEqual([...values.slice(68, 71)], [...new Float32Array([0.2, 0.3, 0.4])]);
  assert.equal(values[72], 0.5);
  const color = floor.baseColor;
  color[0] = 9;
  assert.equal(floor.baseColor[0], 0.2);
  for (const [key, bad] of [
    ['ior', 0.9],
    ['metalness', 2],
    ['blurDistance', 0],
  ])
    assert.throws(() => (floor[key] = bad));
  for (const distance of [Number.MIN_VALUE, Number.MAX_VALUE])
    assert.throws(() => {
      floor.blurDistance = distance;
    });
  assert.throws(() => {
    floor.baseColor = [1e100, 0, 0];
  });
  floor.dispose();
  plain.dispose();
});

test('planar capture overscan records off-frame rays with the same physical clipping plane', () => {
  class CaptureProbe extends Reflector {
    captureProjection() {
      this.engine = { canvas: { width: 1920, height: 1080 } };
      this.camera.position = [0, 0, -3];
      this.camera.target = [0, 0, 0];
      const main = { fov: 45, near: 0.01, far: 1000 };
      assert.equal(this.clip(main, [0, 0, 1], 0), true);
      const out = new Float64Array(16);
      this.camera.project(out, 16 / 9, true);
      return out;
    }
  }
  const normal = new CaptureProbe().captureProjection();
  const wider = new CaptureProbe({ overscan: 1.2 }).captureProjection();
  assert.ok(Math.abs(normal[0] / wider[0] - 1.2) < 1e-12);
  assert.ok(Math.abs(normal[5] / wider[5] - 1.2) < 1e-12);
  const ndc = (projection, x, y, z) => [
    (x * projection[0] + y * projection[4] + z * projection[8] + projection[12]) / -z,
    (x * projection[1] + y * projection[5] + z * projection[9] + projection[13]) / -z,
    (x * projection[2] + y * projection[6] + z * projection[10] + projection[14]) / -z,
  ];
  const offFrame = [4.4 / normal[0], 4.32 / normal[5], -4];
  assert.ok(
    ndc(normal, ...offFrame)
      .slice(0, 2)
      .every((value) => value > 1),
  );
  assert.ok(
    ndc(wider, ...offFrame)
      .slice(0, 2)
      .every((value) => value < 0.94),
  );
  for (const projection of [normal, wider]) {
    assert.ok(Math.abs(ndc(projection, 0, 0, -3)[2] - 1) < 1e-12, 'the world plane still clips at the same depth');
    assert.ok(ndc(projection, 0, 0, -2.8)[2] > 1);
  }
  for (const overscan of [0.99, 2.01, NaN]) assert.throws(() => new Reflector({ overscan }), /overscan/);
});
