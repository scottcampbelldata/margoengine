// The `margo:` tag resolver (packages/gltf/src/margo-tags.ts, about 7 kB gzip) is a lazy chunk: `GLTFAsset.decode`
// imports it only for a file whose objects carry flat `margo:` tags (scripts/lazy-files.js, LAZY_SPLITS). The library
// asset rule once lived in the same module, so `@margoengine/gltf/asset` exported it statically and every page or tool
// that only checked an asset (scenes/library, tools/asset-rule.mjs) loaded the whole resolver up front, putting
// gltf/asset at 15,004 B gzip against its 6,608 B budget (2c2ef4672). The rule now lives in asset-rule.ts. This test
// walks the source graph of each entry over static imports only and fails when it reaches the resolver.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseSync } from 'rolldown/utils';

const root = resolve(import.meta.dirname, '..');
const src = join(root, 'packages/gltf/src');
const resolver = join(src, 'margo-tags.ts');

/** The relative runtime imports of a source module: `{ file, dynamic }` (`import type` is erased). */
function importsOf(file) {
  const parsed = parseSync(file, readFileSync(file, 'utf8'));
  assert.deepEqual(parsed.errors, [], file);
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
  walk(parsed.program);
  return found
    .filter(({ specifier }) => specifier.startsWith('.'))
    .map(({ specifier, dynamic }) => {
      const base = resolve(dirname(file), specifier);
      const next = [base.replace(/\.js$/, '.ts'), base].find(existsSync);
      assert.ok(next, `${file}: cannot resolve ${specifier}`);
      return { file: next, dynamic };
    });
}

/** The modules `entry` loads before any `import()` runs, and the first importer of each. */
function staticReach(entry) {
  const seen = new Map();
  const visit = (file, from) => {
    if (seen.has(file)) return;
    seen.set(file, from);
    for (const next of importsOf(file)) if (!next.dynamic) visit(next.file, file);
  };
  visit(entry, null);
  return seen;
}

for (const entry of ['asset-entry.ts', 'pbr.ts'])
  test(`${entry} reaches the margo: tag resolver only through import()`, () => {
    const reached = staticReach(join(src, entry));
    assert.equal(reached.has(resolver), false, `margo-tags.ts loaded statically, from ${reached.get(resolver)}`);
  });

test('the asset rule is its own module, and the resolver is still reached lazily from GLTFAsset.decode', () => {
  assert.equal(staticReach(join(src, 'asset-rule.ts')).has(resolver), false);
  assert.ok(importsOf(join(src, 'asset.ts')).some((i) => i.file === resolver && i.dynamic));
});
