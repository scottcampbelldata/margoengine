// KB-FILM-CLAMPREF1: film.js changed `const clamp = ...` to `export { clamp } from '@margoengine/math/mathutils'`, but
// its own ease() still called clamp: an `export ... from` makes no binding in the module, so every film page threw
// "ReferenceError: clamp is not defined" at its first eased value (Last Train's 4/7/3 renders, 2026-12-01 23:12).
// The class: a name a module only re-exports, then uses itself. Checked over the films and the production tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Names `source` re-exports with `export { ... } from` and also uses itself without importing or declaring them. */
export function reexportedButUsed(source) {
  // Block comments that open a line (JSDoc) and whole-line comments; a `/*` inside a string ('frames/*.png') stays.
  const code = source.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
  const names = [];
  for (const m of code.matchAll(/export\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"]/g))
    for (const part of m[1].split(','))
      if (part.trim()) names.push(part.trim().split(/\s+as\s+/)[0].trim());
  const rest = code.replace(/export\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '');
  return names.filter((name) => {
    const id = name.replace(/\$/g, String.raw`\$`);
    const word = new RegExp(String.raw`(?<![\w$.])${id}(?![\w$])`);
    if (!word.test(rest)) return false;
    const bound = new RegExp(String.raw`import\s*\{[^}]*(?<![\w$])${id}(?![\w$])[^}]*\}|(?:const|let|var|function\*?|class)\s+${id}(?![\w$])`);
    return !bound.test(rest);
  });
}

test('reexportedButUsed finds a re-exported name the module calls itself, and passes an imported one', () => {
  assert.deepEqual(reexportedButUsed("export { clamp } from 'm';\nexport const ease = (t) => clamp(t);"), ['clamp']);
  assert.deepEqual(reexportedButUsed("import { clamp } from 'm';\nexport { clamp };\nexport const ease = (t) => clamp(t);"), []);
  assert.deepEqual(reexportedButUsed("export { clamp } from 'm';\n// clamp(t) in a comment\nexport const x = 1;"), []);
});

test('no film or production tool module uses a name it only re-exports', () => {
  const folders = ['examples/showcase-films', 'tools/shot'];
  const found = [];
  for (const folder of folders)
    for (const file of readdirSync(folder).filter((f) => /\.(m?js)$/.test(f))) {
      const names = reexportedButUsed(readFileSync(join(folder, file), 'utf8'));
      if (names.length) found.push(`${folder}/${file}: ${names.join(', ')}`);
    }
  assert.deepEqual(found, []);
});
