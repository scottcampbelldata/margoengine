// KB-GPU-PRECHECKS1: the SSAO GPU check served its page on fixed port 5233, and another worktree's dev server held that
// port for hours, so both runs waited 1,200 s and failed before drawing a frame. It now takes any free port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the SSAO GPU check serves its page on a free port, not a fixed one (KB-GPU-PRECHECKS1)', async () => {
  const text = await readFile(new URL('../scripts/ssao-gpu-check.js', import.meta.url), 'utf8');
  const call = /openBrowser\(\{[^}]*\}\)/.exec(text);
  assert.ok(call, 'the check opens its browser page');
  assert.match(call[0], /port: 'free'/);
  assert.doesNotMatch(call[0], /port: \d+/);
});
