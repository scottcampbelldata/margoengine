// KB-UMBRELLA-README1: the margoengine README named a handful of entries by hand, so each new generated alias
// (fsm/events, netcode/lobby, tween/timeline and about forty more) was owed a README line by hand. The entry list is now
// written by scripts/umbrella.mjs between the README's markers, from the same entries the alias files come from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENTRIES_END, ENTRIES_START, README, umbrellaEntries, umbrellaReadme } from '../scripts/umbrella.mjs';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

test('the umbrella README lists every margoengine alias, generated from the exports (KB-UMBRELLA-README1)', () => {
  const entries = umbrellaEntries(root),
    onDisk = readFileSync(`${root}/${README}`, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(
    onDisk,
    umbrellaReadme(root, entries),
    'the README entry list is current; run node scripts/umbrella.mjs',
  );
  const list = onDisk.slice(onDisk.indexOf(ENTRIES_START), onDisk.indexOf(ENTRIES_END));
  for (const { file } of entries) assert.ok(list.includes(`\`${file}\``), `margoengine/${file} is listed`);
  for (const owed of [
    'fsm/events',
    'netcode/lobby',
    'behavior/subtrees',
    'save/opfs',
    'tween/timeline',
    'sprites/slice',
  ])
    assert.ok(list.includes(`\`${owed}\``), `owed alias margoengine/${owed} is listed`);
  assert.match(list, /`physics\/liquid` \(`@margoengine\/water\/liquid`\)/, 'a forwarding alias names its source');
});
