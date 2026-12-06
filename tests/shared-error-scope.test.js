import assert from 'node:assert/strict';
import test from 'node:test';
import { scoped } from '../packages/shared/error-scope.js';

const device = (memory, validation, lost = false) => {
  const log = [];
  return { log, pushErrorScope: (t) => log.push(`push:${t}`), popErrorScope: () => { log.push('pop'); const next = log.filter((l) => l === 'pop').length === 1 ? validation : memory; return lost ? Promise.reject(new Error('lost')) : Promise.resolve(next); } };
};

test('a device with no error scopes gives the value at once and no check', () => {
  assert.deepEqual(scoped({}, () => 42), [42, undefined]);
});

test('the call runs inside out-of-memory and validation scopes, and the check resolves null when neither raised an error', async () => {
  const d = device(null, null);
  const [value, check] = scoped(d, () => { d.log.push('make'); return 'buffer'; });
  assert.equal(value, 'buffer');
  assert.deepEqual(d.log, ['push:out-of-memory', 'push:validation', 'make', 'pop', 'pop']);
  assert.equal(await check, null);
});

test('an out-of-memory error is reported before a validation error it caused', async () => {
  const oom = { message: 'oom' }, bad = { message: 'validation' };
  assert.equal(await scoped(device(oom, bad), () => 1)[1], oom);
  assert.equal(await scoped(device(null, bad), () => 1)[1], bad);
  assert.equal(await scoped(device(oom, null), () => 1)[1], oom);
});

test('a lost device reports nothing; a throw from make closes both scopes and propagates', async () => {
  assert.equal(await scoped(device(null, null, true), () => 1)[1], null);
  const d = device(null, null);
  assert.throws(() => scoped(d, () => { throw new Error('make failed'); }), { message: 'make failed' });
  assert.deepEqual(d.log.filter((l) => l === 'pop').length, 2, 'both scopes were popped');
});
