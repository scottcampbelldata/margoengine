// Every error the ragdoll package throws for bad input is a coded MargoError with a help link, never a plain
// TypeError or RangeError (docs/physics-parity-bar.md, Part 1 point 3; DYN-07 point 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { addRagdollMotors } from '../dist/powered.js';
import { ragdollOptions, saveRagdollProfile } from '../dist/profile.js';

const src = new URL('../src/', import.meta.url);

test('no ragdoll source throws a plain Error, TypeError or RangeError', () => {
  const plain = [];
  for (const file of readdirSync(src).filter((name) => name.endsWith('.ts'))) {
    readFileSync(new URL(file, src), 'utf8')
      .split('\n')
      .forEach((line, i) => /new (Range|Type)?Error\(/.test(line) && plain.push(`${file}:${i + 1}`));
  }
  assert.deepEqual(plain, []);
});

test('bad ragdoll input throws a MargoError that links its help entry', () => {
  for (const call of [() => addRagdollMotors({}), () => saveRagdollProfile({}), () => ragdollOptions(null, [])]) {
    assert.throws(
      call,
      (error) => error.name === 'MargoError' && /margoengine\.com\/errors#ragdolls/.test(error.message),
    );
  }
});
