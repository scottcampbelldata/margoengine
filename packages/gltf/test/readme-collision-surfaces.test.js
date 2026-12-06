// The "Model-authored collision surfaces" README examples run as pasted: each one declares every name it uses (two of them
// once used a `model` and an `engine` they never made, and check:readme-run failed on them with a ReferenceError), and
// each file it loads is a tracked fixture whose tags are the ones the example's comment names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  README_BINDING,
  README_GLOBALS,
  README_PROJECT,
  compile,
  readmeEntries,
  readmeScratch,
} from '../../../scripts/support/readme-types.mjs';
import { resolveMargoTags } from '../dist/model-entry.js';

const folder = fileURLToPath(new URL('..', import.meta.url));
const examples = readmeEntries(readFileSync(join(folder, 'README.md'), 'utf8')).filter(
  ({ heading }) => heading === 'Model-authored collision surfaces',
);

test('the collision-surface README examples type-check on their own', () => {
  assert.ok(examples.length >= 4, `found ${examples.length} examples under the heading`);
  const scratch = readmeScratch(folder);
  try {
    mkdirSync(join(scratch, 'gltf'));
    examples.forEach(({ code }, i) => writeFileSync(join(scratch, 'gltf', `collision-${i}.tsx`), code));
    writeFileSync(join(scratch, 'readme-binding.d.ts'), README_BINDING);
    writeFileSync(join(scratch, 'readme-globals.d.ts'), README_GLOBALS);
    writeFileSync(
      join(scratch, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: README_PROJECT, include: ['**/*.tsx', 'readme-globals.d.ts'] }),
    );
    assert.deepEqual(compile(scratch), []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

const tracked = new Set(
  execFileSync('git', ['ls-files', 'test/fixtures'], { cwd: folder, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean),
);
const positions = (doc) => (mesh) =>
  doc.meshes[mesh].primitives.map(({ attributes }) => {
    const accessor = doc.accessors[attributes.POSITION],
      view = doc.bufferViews[accessor.bufferView],
      bytes = Buffer.from(doc.buffers[view.buffer].uri.split(',')[1], 'base64');
    return {
      vertices: Array.from(new Float32Array(bytes.buffer, bytes.byteOffset + view.byteOffset, accessor.count * 3)),
      stride: 3,
    };
  });
const loaded = (name) => {
  const doc = JSON.parse(readFileSync(join(folder, 'test/fixtures', name), 'utf8'));
  resolveMargoTags(doc, positions(doc));
  return doc.nodes[0].extensions.KHR_physics_rigid_bodies;
};

test('every file a collision-surface example loads is a tracked fixture', () => {
  const files = examples.flatMap(({ code }) => [...code.matchAll(/loadGLTF\(engine,\s*'\/([^']+)'/g)].map((m) => m[1]));
  assert.deepEqual(files.sort(), ['crate.gltf', 'floor-slab.gltf', 'floor-slab.gltf', 'rigid-tool.gltf']);
  for (const file of files) assert.ok(tracked.has(`test/fixtures/${file}`), `${file} is tracked`);
});

test('the slab is a fixed own-mesh surface and the tool a dynamic CCD hull, as the examples say', () => {
  const slab = loaded('floor-slab.gltf');
  assert.equal(slab.collider.geometry.mesh, 0);
  assert.equal(slab.collider.geometry.convexHull, undefined);
  assert.equal(slab.motion, undefined);
  const tool = loaded('rigid-tool.gltf');
  assert.equal(tool.collider.geometry.mesh, 0);
  assert.equal(tool.collider.geometry.convexHull, true);
  assert.equal(tool.motion.isKinematic ?? false, false);
  assert.equal(tool.motion.extras.margo.ccd, true);
});
