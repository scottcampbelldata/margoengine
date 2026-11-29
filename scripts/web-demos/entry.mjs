// The source module a web demo's built page started from (scripts/web-demos/build.mjs).
import fs from 'node:fs';
import path from 'node:path';

/** A Node script kept beside the page (a bake or prepare tool): it imports Node built-ins, so no page starts from it. */
export const nodeTool = (file) => /\bfrom\s*['"]node:|\bimport\(\s*['"]node:/.test(fs.readFileSync(file, 'utf8'));

/** The source module the built page started from: the one no other source module imports. */
export function entryOf(dir) {
  const source = path.join(dir, 'source');
  const files = fs
    .readdirSync(source)
    .filter((f) => /\.(?:m?js|ts)$/.test(f) && !/\.test\./.test(f) && !nodeTool(path.join(source, f)));
  const imported = new Set();
  for (const f of files) {
    const text = fs.readFileSync(path.join(source, f), 'utf8');
    // A worker or asset started by `new URL('./x.js', import.meta.url)` is reached from its page too, so it is no entry.
    for (const m of text.matchAll(/(?:from|import|new URL)\s*\(?\s*['"]\.\/([^'"]+)['"]/g))
      imported.add(m[1].replace(/\?.*$/, ''));
  }
  const roots = files.filter((f) => !imported.has(f) && !imported.has(f.replace(/\.(?:m?js|ts)$/, '')));
  for (const preferred of ['scene.js', 'main.js', 'app.js', 'start.js', 'index.js'])
    if (roots.includes(preferred)) return preferred;
  if (roots.length === 1) return roots[0];
  throw new Error(`${path.basename(dir)}: cannot tell the entry module among ${roots.join(', ') || 'none'}`);
}

