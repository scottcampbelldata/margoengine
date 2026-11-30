import assert from 'node:assert/strict';
import test from 'node:test';
import { scanRepo } from '../scripts/check-banned-terms.mjs';
import { hasMachinePath, machinePathAllowed, machinePathLines } from '../scripts/machine-paths.mjs';

const drive = 'C:';

test('absolute machine paths are found in every separator style', () => {
  for (const line of [
    `see ${drive}\\Development\\Projects\\x\\notes.md`,
    `"report": "${drive}\\\\Development\\\\Projects\\\\engine-bench\\\\a.json"`,
    `${drive}/Users/name/x`,
    `d:\\users\\name\\AppData`,
    'cd /c/Development/Projects/x',
    'ls /mnt/c/Users/name',
    // A home folder's 8.3 short name with no drive, as a scripts/bundler-matrix.mjs comment once held one.
    '// The real path, not a Windows 8.3 short one (JSMITH~1): Turbopack loads React twice.',
    'cd ALEXSM~2\\AppData',
  ])
    assert.ok(hasMachinePath(line), line);
});

test('checkout-relative paths, URLs and ordinary words pass', () => {
  for (const line of [
    'see ../engine-bench/batch-160/proof.json',
    '%LOCALAPPDATA%\\ms-playwright\\firefox',
    'https://example.com/c/Users/guide',
    'Users and Development teams',
    'packages/c/Users.ts',
    '~/.cargo/registry',
    'C:\\PROGRA~1\\nodejs',
    'reached through RUNNER~1 or DEVELO~1',
    'git diff HEAD~1',
  ])
    assert.ok(!hasMachinePath(line), line);
});

test('line numbers are reported and binary buffers are skipped', () => {
  assert.deepEqual(machinePathLines(Buffer.from(`a\n${drive}\\Users\\x\nb\n`)), [2]);
  assert.deepEqual(machinePathLines(Buffer.from([0, 67, 58, 92, 85])), []);
  assert.ok(machinePathAllowed('packages/fbx/test/fixtures/real/a.fbx'));
  assert.ok(!machinePathAllowed('docs/limits.md'));
});

test('no tracked file names an absolute machine path, except the allowed ones', async () => {
  const found = (await scanRepo()).filter((line) => line.includes('absolute machine path'));
  assert.deepEqual(found, []);
});

// KB-BT2: a text is matched whole before it is split, so a text with no machine path is not split at all. A path at
// the start or end of a line, with LF or CRLF endings, is still reported on its own line, and lines that pass alone
// still pass side by side.
test('a whole-text pre-check keeps every line-level finding, at line starts and ends, LF and CRLF', () => {
  const found = [`${drive}\\Users\\x`, `${drive}/Development`, '/c/Users/name', 'ALEXSM~2'];
  for (const eol of ['\n', '\r\n'])
    for (const line of found) {
      assert.deepEqual(machinePathLines(Buffer.from(['a', line, 'b'].join(eol))), [2], JSON.stringify(line));
      assert.deepEqual(machinePathLines(Buffer.from(['a', 'b', line].join(eol))), [3], JSON.stringify(line));
    }
  const clean = ['packages/c', 'Users.ts', '%LOCALAPPDATA%~1', 'C:', 'Users', 'git diff HEAD~1', 'c/Users/'];
  for (const eol of ['\n', '\r\n']) assert.deepEqual(machinePathLines(Buffer.from(clean.join(eol))), []);
});
