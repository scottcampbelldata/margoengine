// Fail-open audit row 2 and P2 helper 4 (docs/fail-open-gates.md): check:wasm-repro printed "not rebuilt here" and exited
// 0 on a machine without the pinned Rust toolchain, so verify counted the blueprint proof as passed. It now exits NOT RUN
// (77), which no gate reads as a pass; with the toolchain it rebuilds and compares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_RUN } from '../scripts/support/not-run.mjs';
import { whereToolchain } from '../scripts/wasm-blueprints.mjs';

test('without the pinned toolchain the wasm proof is NOT RUN, never a pass; with it, it rebuilds', () => {
  const lines = [];
  const before = process.exitCode;
  try {
    assert.equal(
      whereToolchain([], {
        pinned: () => ({ channel: null, reason: 'no rustup' }),
        build: () => assert.fail('no rebuild'),
        log: (l) => lines.push(l),
      }),
      NOT_RUN,
    );
    assert.equal(process.exitCode, NOT_RUN);
    assert.match(lines[0], /^NOT RUN: wasm blueprints not rebuilt: no rustup/);
  } finally {
    process.exitCode = before;
  }
  let built = 0;
  assert.equal(
    whereToolchain(['x'], {
      pinned: () => ({ channel: '1.91.0' }),
      build: (e, compare) => (built += e.length + (compare ? 1 : 0)),
    }),
    0,
  );
  assert.equal(built, 2);
});
