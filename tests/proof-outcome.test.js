// Fail-open audit row 1 (docs/fail-open-gates.md): examples/package-benchmarks/proofs/run.mjs passed a proof killed by
// a signal (exit code null) and had no spawn error handler. Only a proof that exits 0 by itself passes now.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { proofOutcome } from '../examples/package-benchmarks/proofs/proof-outcome.mjs';

test('a killed, unstarted or failing proof fails; a historical one fails under --current', async () => {
  // A real child killed mid-run: its close reports code null and the signal.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  await new Promise((r) => child.once('spawn', r));
  child.kill('SIGKILL');
  const [code, signal] = await new Promise((r) => child.once('close', (c, s) => r([c, s])));
  assert.equal(code, null);
  assert.equal(proofOutcome({ code, signal }).result, 'FAIL');
  assert.match(proofOutcome({ code, signal }).failure, /killed by/);
  assert.equal(proofOutcome({ code: null, spawnError: new Error('ENOENT') }).result, 'FAIL');
  assert.equal(proofOutcome({ code: 1 }).result, 'FAIL');
  assert.equal(proofOutcome({ code: 0, historical: 'old', current: true }).result, 'FAIL');
  assert.equal(proofOutcome({ code: 0, historical: 'old' }).result, 'HISTORICAL');
  assert.equal(proofOutcome({ code: 0 }).result, 'PASS');
});
