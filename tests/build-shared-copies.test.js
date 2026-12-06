// A package build script that copies packages/shared modules into its dist by hand must copy every module they import
// in turn, or the built package fails to load (KB: 4c5ef65b04 split mesh-triangles.js out of mesh-source.js, and the
// bvh and exporters builds, which copied mesh-source.js alone, broke). packageRuntime (scripts/package-declarations.js)
// copies the whole closure and is the path to prefer; this test holds any hand copy that remains to its closure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const imports = (name) =>
  [
    ...readFileSync(join('packages/shared', name + '.js'), 'utf8').matchAll(
      /(?:from\s*|import\s*\(\s*|^\s*import\s*)['"]\.\/([\w-]+)\.js['"]/gm,
    ),
  ].map((m) => m[1]);

test('every packages/shared module a build script copies by hand has its own imports copied too', () => {
  let scripts = 0;
  const missing = [];
  for (const pkg of readdirSync('packages')) {
    const dir = join('packages', pkg, 'scripts');
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => /^build.*\.m?js$/.test(f))) {
      scripts++;
      const text = readFileSync(join(dir, file), 'utf8'),
        copied = new Set([...text.matchAll(/packages\/shared\/([\w-]+)\.js/g)].map((m) => m[1]));
      // `for (const name of ['a', 'b']) await copyFile(... packages/shared/${name}.js ...)`
      for (const [, list] of text.matchAll(
        /for \(const \w+ of \[([^\]]*)\]\)\s*\n?\s*await copyFile\([^\n]*packages\/shared\/\$\{/g,
      ))
        for (const [, name] of list.matchAll(/'([\w-]+)'/g)) copied.add(name);
      for (const name of copied)
        for (const dep of imports(name))
          if (!copied.has(dep)) missing.push(`${pkg}/scripts/${file}: shared/${name}.js imports ./${dep}.js`);
    }
  }
  assert.ok(scripts > 10, 'no package build scripts found');
  assert.deepEqual(missing, []);
});
