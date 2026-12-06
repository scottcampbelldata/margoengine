// Fail-open audit rows 5 and P2 helper 3 (docs/fail-open-gates.md): a check that needs an external tool fails when it is
// missing, naming it and how to install it, instead of returning early as a pass (`if (!python) return;`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { requireTool } from '../scripts/support/require-tool.mjs';

test('requireTool returns what was found and fails, named, when nothing was', () => {
  assert.equal(requireTool('C:/Python312/python.exe', 'Python 3', 'install Python 3'), 'C:/Python312/python.exe');
  for (const missing of [null, undefined, '', false])
    assert.throws(
      () => requireTool(missing, 'the C# compiler (csc)', 'install the .NET SDK'),
      (e) => e.code === 'TOOL_MISSING' && /the C# compiler \(csc\) is required.*install the \.NET SDK/.test(e.message),
    );
});
