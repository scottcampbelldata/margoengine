import assert from 'node:assert/strict';
import test from 'node:test';
import { SharedLoad } from '../packages/shared/shared-load.js';

const gate = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('concurrent loads share one start, the value is kept and later calls get it without starting again', async () => {
  let starts = 0;
  const g = gate(), shared = new SharedLoad(() => { starts++; return g.promise; });
  const a = shared.load(), b = shared.load({}, new AbortController().signal);
  g.resolve('wasm');
  assert.deepEqual([await a, await b], ['wasm', 'wasm']);
  assert.equal(shared.value, 'wasm');
  assert.equal(await shared.load(), 'wasm');
  assert.equal(starts, 1);
});

test('a failed load rejects every waiter and the next call tries again', async () => {
  let starts = 0;
  const shared = new SharedLoad(async () => { if (++starts === 1) throw new Error('network'); return 'ok'; });
  await assert.rejects(shared.load(), { message: 'network' });
  assert.equal(shared.value, null);
  assert.equal(await shared.load(), 'ok');
  assert.equal(starts, 2);
});

test('a load nobody waits on any more is cancelled; one call without a signal keeps it going', async () => {
  let signalSeen;
  const g = gate(), shared = new SharedLoad((options, signal) => { signalSeen = signal; return g.promise; });
  const one = new AbortController(), two = new AbortController();
  const p1 = shared.load({}, one.signal), p2 = shared.load({}, two.signal);
  one.abort(new Error('first gone'));
  await assert.rejects(p1, { message: 'first gone' });
  assert.equal(signalSeen.aborted, false, 'one waiter is still there');
  two.abort(new Error('second gone'));
  await assert.rejects(p2, { message: 'second gone' });
  assert.equal(signalSeen.aborted, true, 'the last waiter left, so the load is cancelled');
  g.reject(new Error('aborted load'));
  await new Promise((r) => setTimeout(r, 0)); // nobody waits: no unhandled rejection
  const keep = new SharedLoad((options, signal) => { signalSeen = signal; return g2.promise; }), g2 = gate();
  const waiter = new AbortController(), anyone = keep.load({});
  const p = keep.load({}, waiter.signal);
  waiter.abort(new Error('gone'));
  await assert.rejects(p, { message: 'gone' });
  assert.equal(signalSeen.aborted, false, 'a call without a signal keeps the load alive');
  g2.resolve(7);
  assert.equal(await anyone, 7);
});

test('an already aborted signal throws before anything starts, even when a value is held', async () => {
  let starts = 0;
  const shared = new SharedLoad(async () => { starts++; return 1; });
  const c = new AbortController();
  c.abort(new Error('early'));
  await assert.rejects(shared.load({}, c.signal), { message: 'early' });
  assert.equal(starts, 0);
  await shared.load();
  await assert.rejects(shared.load({}, c.signal), { message: 'early' });
});

test('a CSP refusal of WebAssembly comes back as a MargoError that says so', async () => {
  const csp = Object.assign(new Error('WebAssembly.instantiate(): Refused to compile; wasm-unsafe-eval is not allowed by the Content Security Policy'), { name: 'CompileError' });
  const shared = new SharedLoad(async () => { throw csp; });
  await assert.rejects(shared.load(), (e) => e !== csp && e.name === 'MargoError' && e.code === 'failed');
});
