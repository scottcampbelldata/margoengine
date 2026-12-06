// A tiny library asset for the export gate and import tests: a fixed floor and a box supported on it, as a GLB.
import { joinGLB } from '@margoengine/exporters';

/**
 * A 4 m floor (fixed) and a 1 m box on it (supported by the floor); `lift` raises the box off the floor. `peg` adds a
 * second 1 m box with those tags at [0.5, 0, 0], on the floor and passing halfway into the first.
 */
export function boxOnFloor({ lift = 0, boxName = 'crate_lod0', extra = {}, intent = true, peg } = {}) {
  const bin = new Uint8Array(228);
  new Float32Array(bin.buffer, 0, 12).set([-2, 0, -2, -2, 0, 2, 2, 0, -2, 2, 0, 2]);
  new Uint16Array(bin.buffer, 48, 6).set([0, 1, 2, 1, 3, 2]);
  new Float32Array(bin.buffer, 60, 24).set([
    -0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    0.5,
  ]);
  new Uint16Array(bin.buffer, 156, 36).set([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      [0, 48],
      [48, 12],
      [60, 96],
      [156, 72],
    ].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-2, 0, -2], max: [2, 0, 2] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, 0, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 3, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
      { primitives: [{ attributes: { POSITION: 2 }, indices: 3 }] },
    ],
    nodes: [
      { name: 'yard', children: peg ? [1, 2, 3] : [1, 2] },
      { name: 'floor', mesh: 0, extras: intent ? { 'margo:collider': 'mesh', 'margo:contact': 'fixed' } : {} },
      {
        name: boxName,
        mesh: 1,
        translation: [0, lift, 0],
        extras: {
          ...(intent ? { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'floor' } : {}),
          ...extra,
        },
      },
      ...(peg ? [{ name: 'peg', mesh: 1, translation: [0.5, 0, 0], extras: peg }] : []),
    ],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return joinGLB({ json, bin, chunks: [] });
}
