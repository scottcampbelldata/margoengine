// G-b of docs/vehicle-library.md: the no-keyframes gate over films. The asset side (glb animation channels, animation
// pointers) is `assetRuleFindings` of `@margoengine/gltf/asset`, run at the add-on export, at certification
// (tools/asset-rule.mjs) and by `loadLibraryAsset`. This is the film side: a film module that moves a scene part by
// a function of film time (`part.setPosition([.., Math.sin(t * 2), ..])`, `door.setRotation([.., ramp(time, 70, 71)])`)
// or by camera keyframes (`shotAt(shots, time)`) is keyframed motion by another name. A moving part is a joint the
// engine drives from the vehicle's state (a rail, ship or road solver), a camera is a cinematic rig.
//
// Two classes, found per file in every film folder (an examples folder holding a `*.shot.json` or `*.film.json`):
// - `motion`: a transform write (`.position`, `.rotation`, `.scale`, `setPosition(...)`, `rotation.set(...)` ...) on
//   a line that also reads a clock (`t`, `time`, `seconds`, `elapsed`, `phase`, `*Time`, ...), or, by the data-flow
//   pass of scripts/film-flow.mjs, that takes a value derived from the clock through helpers, closures, imports and
//   re-exports (a file that cannot be parsed fails);
// - `camera`: a call of `shotAt(`, film.js's interpolation of keyframed camera shots.
// A hit fails unless scripts/film-keyframes-declared.json declares it for that file and class with its gap row
// (`{ "<file>": { "motion": { "gap": "KB-KEYFRAME-...", "reason": "..." } } }`), and the gap row is an entry of
// docs/known-bugs.md. It also fails when a declaration matches nothing (the list shrinks as films are fixed), when a
// declaration has no gap row or reason, and when no film file was scanned: a gate that checked nothing never passes.
// Research: glTF 2.0 animation channels and KHR_animation_pointer (Khronos); Witkin and Kass 1988 "Spacetime
// constraints" and Hodgins et al. 1995 on why motion comes from a model and its state rather than stored curves.
//   node scripts/check-film-keyframes.mjs [--json]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { clockFlowHits } from './film-flow.mjs';

const root = resolve(import.meta.dirname, '..');
export const DECLARED = 'scripts/film-keyframes-declared.json';

const WRITE =
  /\.(?:position|rotation|scale|quaternion|translation|matrix)(?:\.[xyz]|\[\d\])?\s*(?:=(?!=)|\+=|-=)|\.(?:setPosition|setRotation|setScale|setTRS|setTransform|setMatrix|setLocalTransform|setEuler|setPose|setAngle|setOpening|setOpen)\s*\(|\.(?:position|rotation|scale|quaternion)\.(?:set|copy|lerp|fromArray)\s*\(/;
const CLOCK = /\b(?:t|tt|ts|time|elapsed|seconds|clock|phase|\w+Time|\w+Seconds)\b/;
const CAMERA = /(?<!function\s)\bshotAt\s*\((?!shots\s*,\s*time\s*\)\s*\{)/;
const strip = (line) => line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').replace(/'[^'\n]*'|"[^"\n]*"/g, "''");

/** The hits in one source text: line numbers (from 1) per class. Comments and string literals do not count. */
export function scanSource(text) {
  const hits = { motion: [], camera: [] };
  let block = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    let line = raw;
    if (block) {
      const end = line.indexOf('*/');
      if (end < 0) return;
      line = line.slice(end + 2), block = false;
    }
    const open = line.indexOf('/*');
    if (open >= 0 && line.indexOf('*/', open) < 0) line = line.slice(0, open), block = true;
    line = strip(line);
    if (/\bexport\s+function\s+shotAt\b/.test(line)) return;
    if (WRITE.test(line) && CLOCK.test(line)) hits.motion.push(i + 1);
    if (CAMERA.test(line)) hits.camera.push(i + 1);
  });
  return hits;
}

/** Film folders: examples/<name> holding a `*.shot.json` or `*.film.json` (or `shot.json`). */
export function filmFiles(base = root) {
  const examples = join(base, 'examples'), files = [];
  if (!existsSync(examples)) return files;
  for (const name of readdirSync(examples).sort()) {
    const dir = join(examples, name);
    if (!statSync(dir).isDirectory()) continue;
    const entries = readdirSync(dir);
    if (!entries.some((f) => /(?:^|\.)(?:shot|film)\.json$/.test(f))) continue;
    for (const f of entries) if (/\.(?:js|ts)$/.test(f) && !f.endsWith('.d.ts')) files.push(relative(base, join(dir, f)).replaceAll('\\', '/'));
  }
  return files;
}

/**
 * Checks the films under `base` against the declarations. Returns `{ scanned, hits, problems }`; `problems` is empty
 * only when at least one film file was scanned and every hit is declared with a gap row that exists.
 */
export function checkFilmKeyframes(base = root, files = filmFiles(base)) {
  const problems = [], hits = [];
  const declaredPath = join(base, DECLARED);
  let declared = {};
  if (!existsSync(declaredPath)) problems.push(`${DECLARED} is missing`);
  else declared = JSON.parse(readFileSync(declaredPath, 'utf8'));
  const bugsPath = join(base, 'docs/known-bugs.md'), bugs = existsSync(bugsPath) ? readFileSync(bugsPath, 'utf8') : null;
  if (bugs === null) problems.push('docs/known-bugs.md is missing, so no gap row can be checked');
  if (!files.length) problems.push('no film file was scanned: a gate that checked nothing is not a pass');
  const used = new Set();
  let flow = new Map();
  try { flow = clockFlowHits(base, files); } catch (error) { problems.push(`the clock data-flow pass failed closed: ${error?.message ?? error}`); }
  for (const file of files) {
    const found = scanSource(readFileSync(join(base, file), 'utf8'));
    found.motion = [...new Set([...found.motion, ...(flow.get(file) ?? [])])].sort((a, b) => a - b);
    for (const cls of ['motion', 'camera']) {
      if (!found[cls].length) continue;
      hits.push({ file, class: cls, lines: found[cls] });
      const d = declared[file]?.[cls];
      if (!d) problems.push(`${file}:${found[cls].join(',')} ${cls === 'camera' ? 'moves its camera by keyframes (shotAt)' : 'moves a part by film time'}; drive it from a joint or a cinematic rig, or declare it in ${DECLARED} with its gap row`);
      else used.add(`${file} ${cls}`);
    }
  }
  for (const [file, classes] of Object.entries(declared))
    for (const [cls, d] of Object.entries(classes)) {
      if (!['motion', 'camera'].includes(cls)) problems.push(`${DECLARED}: ${file} has an unknown class '${cls}'`);
      else if (!used.has(`${file} ${cls}`)) problems.push(`${DECLARED}: ${file} ${cls} matches nothing; remove it`);
      if (typeof d?.gap !== 'string' || !/^KB-[A-Z0-9-]+$/.test(d.gap) || typeof d.reason !== 'string' || !d.reason.trim())
        problems.push(`${DECLARED}: ${file} ${cls} needs a gap row (KB-...) and a reason`);
      else if (bugs !== null && !bugs.includes(`(${d.gap},`) && !bugs.includes(`(${d.gap})`))
        problems.push(`${DECLARED}: ${file} ${cls} names ${d.gap}, which is no entry of docs/known-bugs.md`);
    }
  return { scanned: files.length, hits, problems };
}

if (import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/').replace(/^\//, '')}`) {
  const { scanned, hits, problems } = checkFilmKeyframes();
  if (process.argv.includes('--json')) console.log(JSON.stringify({ scanned, hits, problems }, null, 1));
  else {
    for (const p of problems) console.log(`FAIL ${p}`);
    console.log(`film-keyframes: ${scanned} film files, ${hits.length} declared or open hits, ${problems.length} problems`);
  }
  if (problems.length) process.exitCode = 1;
}
