import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreEffect, retireEffect } from '../packages/shared/effect-lifecycle.js';

const effect = (log, engine) => ({ name: 'blur', engine, disposed: false, release: () => log.push('release'), setup(e) { log.push(`setup:${e}`); this.engine = e; } });

test('a device restore releases, forgets the engine and sets up again on the engine it is given', () => {
  const log = [], e = effect(log, 'old');
  restoreEffect(e, 'new');
  assert.deepEqual(log, ['release', 'setup:new']);
  assert.equal(e.engine, 'new');
});

test('retiring leaves the scene, then releases, and tells the caller to go on', () => {
  const log = [], removed = [];
  const engine = { sceneOf: (fx) => (fx.name === 'blur' ? { removePlugin: (n) => { removed.push(n); log.push('removed'); } } : undefined) };
  const e = effect(log, engine);
  assert.equal(retireEffect(e), true);
  assert.deepEqual(log, ['removed', 'release'], 'the scene lets go before the resources are released');
  assert.deepEqual(removed, ['blur']);
  assert.equal(e.disposed, true);
  assert.equal(e.engine, undefined);
});

test('a second retire does nothing and says so; an effect with no engine or no scene still releases', () => {
  const log = [], e = effect(log, undefined);
  assert.equal(retireEffect(e), true);
  assert.equal(retireEffect(e), false);
  assert.deepEqual(log, ['release'], 'released once');
  const orphan = effect(log, { sceneOf: () => undefined });
  assert.equal(retireEffect(orphan), true);
  assert.equal(log.length, 2);
});
