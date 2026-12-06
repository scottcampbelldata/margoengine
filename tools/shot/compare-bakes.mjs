#!/usr/bin/env node
// Two bakes of the same scene, file by file (docs/shots.md, "Baking a film's light"): for each .mglm in both folders,
// whether its bytes are the same and, when not, whether the geometry under it changed (the fingerprint each bake keeps,
// @margoengine/lightmap decodeLightmap) or only the light did. A bake tool change that keeps its output shows every
// file the same; a file whose fingerprint is the same but whose bytes differ is the tool's change, not the model's.
//   node tools/shot/compare-bakes.mjs <before folder> <after folder>   (exit 1 when a same-geometry file differs)
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodeLightmap } from '@margoengine/lightmap/apply';

/**
 * Each file of `after` against `before`: `same` (identical bytes), `geometry` (the model under it changed, so the bytes
 * cannot be compared), `light` (same geometry, other bytes), `new` (no file before) or `gone` (no file after).
 * @returns {Array<{ file: string, status: 'same' | 'geometry' | 'light' | 'new' | 'gone' }>}
 */
export function compareBakes(
  before,
  after,
  { read = (path) => readFileSync(path), fingerprint = (bytes) => decodeLightmap(bytes).fingerprint } = {},
) {
  const list = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.mglm')) : []);
  const names = [...new Set([...list(before), ...list(after)])].sort();
  const old = new Set(list(before)),
    now = new Set(list(after));
  return names.map((file) => {
    if (!old.has(file)) return { file, status: 'new' };
    if (!now.has(file)) return { file, status: 'gone' };
    const a = read(join(before, file)),
      b = read(join(after, file));
    if (Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0) return { file, status: 'same' };
    return { file, status: fingerprint(a) === fingerprint(b) ? 'light' : 'geometry' };
  });
}

if (import.meta.main) {
  const [before, after] = process.argv.slice(2).map((p) => resolve(p));
  if (!before || !after) {
    console.error('usage: node tools/shot/compare-bakes.mjs <before folder> <after folder>');
    process.exit(2);
  }
  const rows = compareBakes(before, after),
    count = (s) => rows.filter((r) => r.status === s).length,
    sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12);
  for (const r of rows)
    console.log(
      `${r.status.padEnd(8)} ${r.file}${r.status === 'light' ? `  ${sha(join(before, r.file))} -> ${sha(join(after, r.file))}` : ''}`,
    );
  console.log(
    `same ${count('same')}, geometry changed ${count('geometry')}, light changed on the same geometry ${count('light')}, new ${count('new')}, gone ${count('gone')}`,
  );
  process.exit(count('light') ? 1 : 0);
}
