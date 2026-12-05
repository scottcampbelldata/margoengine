// The Robot Cell takes every collision volume from the meshes it draws (@margoengine/robot-planning), so the film
// source gate accepts it and its modules load and plan the transfer in node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFilmContactSource } from '../tools/shot/film-contact-source.mjs';

test('the robot cell page passes the film source gate', () => {
  assert.ok(checkFilmContactSource('examples/showcase-films/robot-cell.html') >= 3);
});

test('the robot cell builds, plans its gate transfer from the drawn meshes and poses a first frame', async (t) => {
  const context = new Proxy({}, { get: () => () => ({ data: new Uint8ClampedArray(4 * 256 * 256) }), set: () => true });
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  t.after(() => delete globalThis.document);
  const { workshop } = await import('../examples/showcase-films/film.js');
  const { buildCell } = await import('../examples/showcase-films/robot-cell.js');
  const mesh = () => ({
    setPosition() {
      return this;
    },
    setRotation() {
      return this;
    },
  });
  const engine = { createMesh: mesh };
  const film = buildCell(engine, { ...workshop(engine), sign() {} }, { setLights() {} });
  film.apply(0);
  // The same 17-node path as the hand-written hulls gave, and the same tightest gap in the gate (7.29 mm).
  assert.equal(film.inspection.transferNodes, 17);
  const gaps = Array.from({ length: 65 }, (_, i) => film.inspection.clearanceAt(i / 64));
  assert.ok(Math.abs(Math.min(...gaps) - 0.00729) < 2e-5, String(Math.min(...gaps)));
});
