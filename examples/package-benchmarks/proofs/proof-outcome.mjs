// A proof run's result (run.mjs): PASS only when the proof exited 0 by itself. A proof killed by a signal (exit code
// null), one that could not start (a spawn error), any other exit, and a historical one under --current fail
// (AGENTS.md, every mandatory gate fails closed; fail-open audit row 1).
export function proofOutcome({ code, signal = null, spawnError = null, historical = null, current = false }) {
  if (spawnError) return { result: 'FAIL', failure: `could not start: ${spawnError.message}` };
  if (code === null || signal)
    return { result: 'FAIL', failure: `killed by ${signal ?? 'a signal'} before it finished` };
  if (code !== 0) return { result: 'FAIL', failure: null };
  if (historical && current) return { result: 'FAIL', failure: null };
  return { result: historical ? 'HISTORICAL' : 'PASS', failure: null };
}
