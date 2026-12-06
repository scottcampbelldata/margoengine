import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compactJson, cueChanges, cueFile, cueSeconds, retime } from '../tools/shot/cue-sheet.mjs';

const sheet = (seconds) => seconds.map((s, i) => ({ file: cueFile(i), seconds: s }));

test('cueSeconds reads a sheet in paragraph order and refuses one missing a paragraph or a length', () => {
  assert.equal(cueFile(0), 'N001.wav');
  assert.deepEqual(cueSeconds(sheet([4, 5.5, 6]).toReversed(), 3), [4, 5.5, 6]);
  assert.throws(() => cueSeconds(sheet([4, 5.5]), 3), /N003\.wav is not/);
  assert.throws(() => cueSeconds(sheet([4, 0, 6]), 3), /N002\.wav is not/);
  assert.deepEqual(cueSeconds([{ file: 'p1.mp3', seconds: 2 }], 1, { file: (i) => `p${i + 1}.mp3` }), [2]);
});

test('cueChanges names each re-voiced paragraph; compactJson keeps arrays of values on one line', () => {
  assert.deepEqual(cueChanges([4, 5.5, 6], [4, 7, 6]), ['N002 5.5 -> 7 s']);
  assert.deepEqual(cueChanges([4], [4]), []);
  assert.equal(
    compactJson({ a: [1, 2], b: [{ c: [3, 4] }] }),
    '{\n "a": [1, 2],\n "b": [\n  {\n   "c": [3, 4]\n  }\n ]\n}\n',
  );
});

test('retime checks a sheet (exit code 1 when the edit is timed to old lengths) and with --write stores and re-compiles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cue-sheet-')),
    log = console.log,
    exit = process.exitCode;
  console.log = () => {};
  try {
    const cuesFile = join(dir, 'cues.json'),
      sheetFile = join(dir, 'sheet.json'),
      editFile = join(dir, 'edit.json');
    writeFileSync(sheetFile, JSON.stringify(sheet([4, 7])));
    const write = (cues) => ({ files: [[editFile, { seconds: cues.reduce((a, b) => a + b) }]] });
    const checked = await retime({ argv: [`--cues=${sheetFile}`], cues: [4, 5.5], cuesFile, write });
    assert.deepEqual(checked, { changed: ['N002 5.5 -> 7 s'], written: [] });
    assert.equal(process.exitCode, 1);
    const done = await retime({ argv: [`--cues=${sheetFile}`, '--write'], cues: [4, 5.5], cuesFile, write });
    assert.deepEqual(done.written, [cuesFile, editFile]);
    assert.deepEqual(JSON.parse(readFileSync(cuesFile, 'utf8')), [4, 7]);
    assert.deepEqual(JSON.parse(readFileSync(editFile, 'utf8')), { seconds: 11 });
  } finally {
    console.log = log;
    process.exitCode = exit;
    rmSync(dir, { recursive: true, force: true });
  }
});
