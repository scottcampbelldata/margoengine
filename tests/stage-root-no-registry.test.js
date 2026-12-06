// The stage root (@margoengine/stage, packages/stage/src/index.ts) holds no @margoengine/math/registry: the stage only
// reads mesh sources (packages/shared/mesh-triangles.js), and the registry's bytes put core + stage over its gzip
// limit (scripts/core-budget.js) once packages/shared/stage-model.js imported it through mesh-source.js. Walks every
// static import the root reaches in the repository; dynamic import() is a feature entry's lazy load and not followed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

test('no static import from the stage root reaches @margoengine/math/registry', () => {
  const seen = new Set(),
    found = [],
    queue = [resolve('packages/stage/src/index.ts')];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const [, spec] of text.matchAll(
      /(?:^|\n)\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g,
    )) {
      if (!spec) continue;
      if (/math\/registry/.test(spec)) found.push(relative('.', file) + ' -> ' + spec);
      if (!spec.startsWith('.')) continue;
      const base = resolve(dirname(file), spec),
        next = [base, base.replace(/\.js$/, '.ts')].find((p) => existsSync(p) && !p.endsWith('.d.ts'));
      assert.ok(next, `unresolved import ${spec} in ${relative('.', file)}`);
      queue.push(next);
    }
  }
  assert.ok(seen.has(resolve('packages/shared/stage-model.js')), 'the walk must reach packages/shared/stage-model.js');
  assert.ok(seen.has(resolve('packages/shared/mesh-triangles.js')), 'the walk must reach the stage read path');
  assert.deepEqual(found, []);
});
