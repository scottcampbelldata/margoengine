// A graphics-only shot (a title or chapter card) is declared in the shot file, the trusted configuration outside film
// source, never by film code: without that declaration a frame with no package verifier fails; with it, any world mesh
// drawn fails; and its 0-surface frame evidence is sealed with the declaration, so dropping or adding it breaks the seal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPhysicalFrame } from '../tools/shot/physical-frame.mjs';
import { frameEvidence, verifyFrameEvidence } from '../tools/shot/capture-record.mjs';
import { validateShot } from '../tools/shot/shot-file.mjs';

test('graphics-only frames need the shot declaration and draw nothing in the world', () => {
  const engine = { store: { hidden: [false, false], parents: [-1, -1] }, scene: { meshes: new Map() } };
  assert.throws(() => checkPhysicalFrame(engine), /Missing solver boundary verifier/);
  assert.equal(checkPhysicalFrame(engine, undefined, 0, true), 0);
  // A physical-looking mesh in the world layer of a declared graphics shot.
  engine.scene.meshes.set(0, { id: 0, name: 'rock', geometry: {} });
  assert.throws(() => checkPhysicalFrame(engine, undefined, 0, true), /graphics-only shot draws a world mesh: rock/);
  assert.throws(() => checkPhysicalFrame(engine), /Missing solver boundary verifier/);
  engine.store.hidden[0] = true;
  assert.equal(checkPhysicalFrame(engine, undefined, 0, true), 0);
  // Only a literal true declares it.
  assert.throws(() => checkPhysicalFrame(engine, undefined, 0, 'yes'), /Missing solver boundary verifier/);
});

test('0-surface frame evidence exists only for a declared graphics-only frame, and the seal covers it', () => {
  const authority = {
    seal: (kind, value) => JSON.stringify([kind, value]),
    verify(kind, value, signature) {
      if (JSON.stringify([kind, value]) !== signature)
        throw Error('Missing or invalid render account evidence for ' + kind);
    },
  };
  const frame = { index: 0, sha256: 'a'.repeat(64), physicalSurfaces: 0 };
  assert.throws(() => frameEvidence(authority, 'src', frame), /Missing solver coverage/);
  const card = { ...frame, graphicsOnly: true, file: 'f0.png' };
  card.capture = frameEvidence(authority, 'src', card);
  verifyFrameEvidence(authority, new Set(['src']), card);
  assert.throws(
    () => verifyFrameEvidence(authority, new Set(['src']), { ...card, graphicsOnly: undefined }),
    /Missing solver capture evidence/,
  );
  const physical = { ...frame, physicalSurfaces: 3, file: 'f1.png' };
  physical.capture = frameEvidence(authority, 'src', physical);
  assert.throws(
    () => verifyFrameEvidence(authority, new Set(['src']), { ...physical, graphicsOnly: true }),
    /invalid render account/,
  );
  const issues = validateShot({
    format: 'margo-cutscene',
    version: 1,
    duration: 1,
    tracks: [],
    shot: { format: 'margo-shot', version: 1, id: 'x', graphicsOnly: 'yes' },
  });
  assert.ok(
    issues.some((i) => i.path === 'shot.graphicsOnly'),
    JSON.stringify(issues),
  );
});
