// An entry measured in a base and a lazy part (scripts/lazy-files.js, LAZY_SPLITS) counts every chunk its `chunk`
// pattern misses as base. @margoengine/physics/soft gained a second kernel blueprint, for shared memory
// (574a3609d9), that `^soft-wasm-` did not match, so the sizes gate and the sizes page billed its 125 kB to the base,
// which an app downloads before it attaches soft bodies, though it never loads that chunk then
// (KB-SIZES-SOFTSPLIT1). Every Wasm blueprint an entry reaches through `import()` belongs to the lazy part.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseSync } from 'rolldown/utils';
import { LAZY_SPLITS } from '../scripts/lazy-files.js';

const root = resolve(import.meta.dirname, '..');

/** The relative runtime imports of a source module: `{ file, dynamic }`. */
function importsOf(file) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (
      (node.type === 'ImportDeclaration' && node.importKind !== 'type') ||
      ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') &&
        node.source &&
        node.exportKind !== 'type')
    )
      found.push({ specifier: node.source.value, dynamic: false });
    if (node.type === 'ImportExpression' && node.source.type === 'Literal')
      found.push({ specifier: node.source.value, dynamic: true });
    for (const [key, value] of Object.entries(node)) if (key !== 'parent') walk(value);
  };
  walk(parseSync(file, readFileSync(file, 'utf8')).program);
  return found
    .filter(({ specifier }) => specifier.startsWith('.'))
    .flatMap(({ specifier, dynamic }) => {
      const base = resolve(dirname(file), specifier);
      const next = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base].find(existsSync);
      return next ? [{ file: next, dynamic }] : [];
    });
}

/** The blueprint modules an entry's source graph loads with `import()`. */
function lazyBlueprints(entry) {
  const seen = new Set(),
    found = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const next of importsOf(file)) {
      if (next.dynamic && /export const wasmBase64\b/.test(readFileSync(next.file, 'utf8'))) found.add(next.file);
      else visit(next.file);
    }
  };
  visit(entry);
  return [...found].map((file) => basename(file, '.ts')).sort();
}

test('every blueprint an entry with a lazy part imports lazily is in the lazy part, not the base', () => {
  const reached = {};
  for (const split of LAZY_SPLITS) {
    const entry = join(root, split.dist.replace('/dist/', '/src/').replace(/\.js$/, '.ts'));
    if (!existsSync(entry)) continue;
    reached[split.specifier] = lazyBlueprints(entry);
    // Rollup names a chunk after its module and a content hash.
    const billed = reached[split.specifier].filter((name) => !split.chunk.test(`${name}-Ab12Cd34.js`));
    assert.deepEqual(billed, [], `${split.specifier}: blueprints counted in the base; widen its chunk pattern`);
  }
  assert.deepEqual(reached['@margoengine/physics/soft'], ['soft-threads-wasm', 'soft-wasm']);
});
