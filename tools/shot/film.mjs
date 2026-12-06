#!/usr/bin/env node
// A film's shot cache (docs/shots.md, "Films: the shot cache"): every shot of a film renders on its own into a cache
// folder, keyed by everything that can change its pixels, and the master is assembled from the cached shots and encoded
// once. A revision renders only what it changed:
// - plan: which shots a change touches (their key changed), with the files that changed and the time a render takes.
// - render: for each touched shot, a fast draft (`film.draft`, by default 1920 x 1080, one sub-frame) hashes every
//   frame; frames whose draft hash is the one cached are kept, and only the span from the first to the last changed
//   frame renders again at master quality. A key that changed with no pixel changing (a comment, a shared package
//   whose change this shot does not use) costs the draft only.
// - assemble: the cut (spans of shots) from the cached master frames, hard-linked into one sequence and encoded once
//   (encode.mjs, the master's checks); `--draft` assembles the drafts instead, a 1080p review of the whole cut, and
//   `render --draft` renders only the drafts (no master frame), each kept while its draft key stands (draftStatus).
// - edit: the finished cut (an edit file: spans of encoded footage, the film's master and its graphics) joined and
//   encoded with the master's settings and checks (encode.mjs encodeEdit).
// `--audio <mix.wav>` lays the film's mix (the narration and every stem) under the picture of `assemble` or `edit`.
// node tools/shot/film.mjs plan|render|assemble <film.json> [--cache <dir>] [--shots a,b] [--draft] [--out <mp4>] [--audio <wav>] [--native]
// `--native` renders with Margo's native renderer (Node on Dawn, docs/shots.md Native renders) instead of a browser page,
// with the same records, cache and checks; each shot records its renderer, and a shot from the other one is not current.
// node tools/shot/film.mjs edit <edit.json> --footage <folder> --out <mp4> [--audio <wav>] [--draft] [--to <seconds>] [--max-guest-seconds <s>]
// The cache lives with the film's renders, never on the machine's own drive by default: --cache, else
// <MARGO_RENDERS>/<film.folder>/cache (filmCache), MARGO_RENDERS the films' Renders folder on the NAS (a UNC path on
// Windows).
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { frameName, parseShot } from './shot-file.mjs';
import { checkFilmContactSource, recordFilmSources, verifyFilmSources } from './film-contact-source.mjs';
import { pictureFile } from './production-page.mjs';
import { checkPackagePage } from './package-picture.mjs';
import { verifyProductionPreflight } from './production-proof.mjs';
import { runOn } from './render-provenance.mjs';
import { editSpanSeconds } from './edit-clock.mjs';
import { checkGuestSeconds } from './guest-cap.mjs';

const repo = resolve(import.meta.dirname, '../..');
/** What a film file's `draft` leaves out: a 1080p frame of one sub-frame, the tier's own anti-aliasing. */
export const FILM_DRAFT = Object.freeze({
  size: Object.freeze([1920, 1080]),
  supersample: 1,
  subframes: 1,
  jitter: null,
});
/** Seconds a master frame and a draft frame take when a shot has no measured rate yet (RTX A6000, docs/limits.md). */
export const DEFAULT_RATES = Object.freeze({ master: 1.6, draft: 0.25 });

/**
 * Checks and reads a film file: `{ format: 'margo-film', version: 1, id, folder?, master, draft?, shots: [{ name,
 * seconds, query?, proofAt? }], cut: [{ shot, from, to }] }`; `folder` is the film's folder under Renders (default `id`).
 * `master` names the shot file whose header renders every shot (size,
 * sampling, tier, page); each shot is that page with `query` added (a film's `?shot=<name>`), from its own 0 to
 * `seconds`. The cut's spans are in each shot's own seconds; a shot rendered whole gives every cut inside it handles.
 * @throws TypeError naming the first problem.
 */
export function parseFilm(input) {
  const film = typeof input === 'string' ? JSON.parse(input) : structuredClone(input);
  const fail = (path, message) => {
    throw new TypeError(`Invalid film file; fix ${path}: ${message}`);
  };
  if (film?.format !== 'margo-film') fail('format', "must be 'margo-film'");
  if (film.version !== 1) fail('version', 'must be 1');
  if (typeof film.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(film.id)) fail('id', 'must be a lower-case name');
  if (typeof film.master !== 'string') fail('master', 'must name the shot file every shot renders with');
  if (
    film.folder !== undefined &&
    (typeof film.folder !== 'string' || !film.folder.trim() || /[\\/:*?"<>|]/.test(film.folder))
  )
    fail('folder', "must be the film's folder name under Renders, with no slashes");
  if (film.draft !== undefined && (typeof film.draft !== 'object' || film.draft === null || Array.isArray(film.draft)))
    fail('draft', 'must be shot header fields the draft overrides');
  if (!Array.isArray(film.shots) || !film.shots.length) fail('shots', 'must list the shots');
  const names = new Set();
  film.shots.forEach((shot, i) => {
    if (typeof shot?.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(shot.name) || names.has(shot.name))
      fail(`shots[${i}].name`, 'must be a lower-case name, once');
    names.add(shot.name);
    if (!(Number.isFinite(shot.seconds) && shot.seconds > 0)) fail(`shots[${i}].seconds`, 'must be above 0');
    if (shot.query !== undefined && (typeof shot.query !== 'object' || shot.query === null))
      fail(`shots[${i}].query`, 'must be page query values');
    if (
      shot.proofAt !== undefined &&
      !(Number.isFinite(shot.proofAt) && shot.proofAt >= 0 && shot.proofAt < shot.seconds)
    )
      fail(`shots[${i}].proofAt`, 'must be a time inside the shot');
  });
  if (
    film.library !== undefined &&
    (!Array.isArray(film.library) ||
      !film.library.length ||
      film.library.some(
        (p) => typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\\') || p.split('/').includes('..'),
      ))
  )
    fail('library', "must list the asset library's files (and folders, ending in /) the page loads, as library paths");
  if (!Array.isArray(film.cut)) fail('cut', 'must list the spans of the edit');
  film.cut.forEach((span, i) => {
    const shot = film.shots.find((s) => s.name === span?.shot);
    if (!shot) fail(`cut[${i}].shot`, 'must name a shot of the film');
    if (!(span.from >= 0 && span.to > span.from && span.to <= shot.seconds + 1e-9))
      fail(`cut[${i}]`, `from and to must lie inside the shot's 0 to ${shot.seconds} s, from before to`);
  });
  return film;
}

/**
 * The shot file (JSON) of one of a film's shots: the master's header with the shot's page query, its own length from
 * 0, no probes (a film's look checks run on its cut, not here), and with `kind` 'draft' the film's draft fields.
 * `from` and `seconds` (a span of the shot, seconds) render part of it; the frames before `from` are drawn as pre-roll.
 */
export function filmShotFile(film, master, shot, kind, { from = 0, seconds = shot.seconds - from } = {}) {
  const json = structuredClone(master),
    header = json.shot;
  json.duration = Math.max(json.duration ?? 0, shot.seconds);
  json.tracks = json.tracks ?? [];
  Object.assign(header, {
    id: `${film.id}-${shot.name}-${kind}`,
    from,
    seconds,
    probes: {},
    ...(kind === 'draft' ? { ...FILM_DRAFT, ...(film.draft ?? {}) } : {}),
  });
  for (const key of ['probePool', 'probeLookBounds', 'moving']) delete header[key];
  if (header.jitter === null) delete header.jitter;
  header.page = { ...header.page, query: { ...header.page.query, ...(shot.query ?? {}) } };
  return json;
}

/**
 * The file on disk a URL path the page loaded names: the asset library's (`/asset-library/`), an absolute one
 * (`/@fs/`), or the repository's; null for the dev server's own modules (`/@vite/`, `/@id/`), which no file holds.
 */
export function loadedFile(path, { root = repo, library } = {}) {
  if (path.startsWith('/@vite/') || path.startsWith('/@id/') || path.startsWith('/@react-refresh')) return null;
  if (path.startsWith('/asset-library/')) return library ? join(library, path.slice('/asset-library/'.length)) : null;
  if (path.startsWith('/@fs/')) return path.slice('/@fs/'.length).replace(/^\/?([A-Za-z]:)/, '$1');
  return join(root, path);
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The film's declared library files (`library`) that the asset library at `library` lacks: a file entry must be a
 * file, a folder entry (ending in /) a folder. Checked before a render takes any GPU time, so a page that would 404
 * on a missing asset never starts.
 */
export function missingLibraryFiles(film, library) {
  return (film.library ?? []).filter((entry) => {
    const file = join(library, entry);
    if (!existsSync(file)) return true;
    return entry.endsWith('/') ? !statSync(file).isDirectory() : !statSync(file).isFile();
  });
}

/** The library files a render loaded (URL paths) that the film's `library` list leaves out: the list stays whole. */
export function undeclaredLibraryFiles(film, loaded) {
  if (!film.library) return [];
  const prefix = '/asset-library/';
  return [...loaded]
    .filter((path) => path.startsWith(prefix))
    .map((path) => decodeURIComponent(path.slice(prefix.length)))
    .filter((path) => !film.library.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry)));
}

/** Throws when a shot's render loaded a library file the film's `library` list leaves out. */
function requireDeclared(film, loaded, name) {
  const extra = undeclaredLibraryFiles(film, loaded);
  if (extra.length)
    throw new Error(`${name} loaded library files the film's library list leaves out; add them: ${extra.join(', ')}`);
}

/** Each loaded file's SHA-256 now: `missing` for one that is gone, `server` for a dev server module. */
export function hashInputs(loaded, options) {
  return Object.fromEntries(
    [...loaded].sort().map((path) => {
      const file = loadedFile(path, options);
      if (!file) return [path, 'server'];
      return [path, existsSync(file) ? sha(readFileSync(file)) : 'missing'];
    }),
  );
}

/** The shot tool's files that draw, sum and resolve a frame: a change to one may change any frame. */
export const PIXEL_TOOL_FILES = Object.freeze([
  'driver.js',
  'film-contact-source.mjs',
  'package-picture.mjs',
  'physical-frame.mjs',
  'capture-record.mjs',
  'verify-delivery.mjs',
  'pixel-script.mjs',
  'pixels.js',
  'platform.mjs',
  'production-page.mjs',
  'render.mjs',
  'render-provenance.mjs',
  'scene-settings.mjs',
  'shot-file.mjs',
  'work-count.js',
]);

/** A SHA-256 of the shot tool's pixel code (PIXEL_TOOL_FILES). */
export function toolStamp(dir = import.meta.dirname) {
  const hash = createHash('sha256');
  for (const name of PIXEL_TOOL_FILES)
    hash
      .update(`${name}\0`)
      .update(readFileSync(join(dir, name)))
      .update('\0');
  return hash.digest('hex');
}

/** A shot's key: its shot file, the bytes of every file its page loads, the shot tool and the browser. */
export const shotKey = ({ shotFile, inputs, tool, browser }) =>
  sha(JSON.stringify({ shotFile, inputs, tool, browser }));

/**
 * Where a shot stands against the cache: `new` (never rendered), `cached` (its key is the cached one) or `changed`,
 * with the loaded files whose bytes changed and whether the shot file, the shot tool or the renderer did. `renderer`
 * is `browser` (default; a record without one was rendered in a browser) or `native` (docs/shots.md, Native renders):
 * a film's shots come from one renderer, never a mix.
 */
export function shotStatus(state, { shotFile, inputs, tool, renderer = 'browser' }) {
  if (!state?.master) return { status: 'new', changed: [] };
  const changed = Object.keys({ ...state.inputs, ...inputs }).filter((path) => state.inputs[path] !== inputs[path]);
  if (JSON.stringify(state.shotFile) !== JSON.stringify(shotFile)) changed.unshift('(the shot file)');
  if (state.tool !== tool) changed.unshift('(the shot tool)');
  if ((state.renderer ?? 'browser') !== renderer)
    changed.unshift(`(the renderer: ${state.renderer ?? 'browser'}, not ${renderer})`);
  if (state.key === shotKey({ shotFile, inputs, tool, browser: state.browser }) && !changed.length)
    return { status: 'cached', changed };
  return { status: 'changed', changed };
}

/**
 * Where a shot's draft stands against the cache, for `render --draft` (the 1080p review renders, no master): `new`,
 * `cached` (the same draft shot file, shot tool, renderer and loaded files' bytes as the draft cached) or `changed`.
 */
export function draftStatus(state, { shotFile, inputs, tool, renderer = 'browser' }) {
  const draft = state?.draft;
  if (!draft) return 'new';
  const same =
    draft.tool === tool &&
    (draft.renderer ?? 'browser') === renderer &&
    JSON.stringify(draft.shotFile) === JSON.stringify(shotFile) &&
    Object.keys({ ...draft.inputs, ...inputs }).every((path) => draft.inputs[path] === inputs[path]);
  return same ? 'cached' : 'changed';
}

/**
 * Which of the cut's shots were rendered from inputs that have changed since (Scott, 2026-12-02: never assemble or
 * send a cut whose shots were rendered before a fix that touches them): each shot of `film.cut` whose `kind`
 * ('draft' or 'master') is not `cached` against the files, shot file and shot tool as they are now, with its status
 * and the changed paths. `readState(shot)` reads a shot's state.json (null when never rendered); `now(shot, state,
 * kind)` gives `{ shotFile, inputs, tool }` now (the inputs hashed over the paths the state recorded).
 * @returns {Array<{ shot: string, status: string, changed: string[] }>} empty when every shot is current.
 */
export function staleShots(film, kind, readState, now) {
  const stale = [];
  for (const name of new Set(film.cut.map((span) => span.shot))) {
    const shot = film.shots.find((s) => s.name === name),
      state = readState(shot),
      current = now(shot, state, kind);
    if (kind === 'draft') {
      const status = draftStatus(state, current);
      if (status !== 'cached') {
        const recorded = state?.draft?.inputs ?? {};
        const changed = Object.keys({ ...recorded, ...current.inputs }).filter(
          (path) => recorded[path] !== current.inputs[path],
        );
        if (state?.draft && JSON.stringify(state.draft.shotFile) !== JSON.stringify(current.shotFile))
          changed.unshift('(the shot file)');
        if (state?.draft && state.draft.tool !== current.tool) changed.unshift('(the shot tool)');
        if (state?.draft && (state.draft.renderer ?? 'browser') !== (current.renderer ?? 'browser'))
          changed.unshift(`(the renderer: ${state.draft.renderer ?? 'browser'}, not ${current.renderer ?? 'browser'})`);
        stale.push({ shot: name, status, changed });
      }
    } else {
      const { status, changed } = shotStatus(state, current);
      if (status !== 'cached') stale.push({ shot: name, status, changed });
    }
  }
  return stale;
}

/**
 * Which footage files an edit would join were rendered from inputs that have changed since: each file's record,
 * `<file>.inputs.json` (`{ inputs: { path: sha256 }, tool }`, written by its encode from the render's manifest), against
 * the same paths hashed now and the shot tool now. Footage with no record (rendered before records were kept) is stale.
 * @param {Map<string, string>} files Footage id to its .mp4 path (only the ones the edit plays).
 * @param {(paths: string[]) => Record<string, string>} hash The paths' SHA-256 now (hashInputs).
 * @param {string} tool The shot tool's stamp now (toolStamp).
 * @returns {Array<{ footage: string, status: 'unrecorded' | 'changed', changed: string[] }>}
 */
export function staleFootage(files, hash, tool) {
  const stale = [];
  for (const [footage, file] of files) {
    const record = existsSync(`${file}.inputs.json`) ? JSON.parse(readFileSync(`${file}.inputs.json`, 'utf8')) : null;
    if (!record?.inputs) {
      stale.push({ footage, status: 'unrecorded', changed: [] });
      continue;
    }
    const now = hash(Object.keys(record.inputs)),
      changed = Object.keys(record.inputs).filter((path) => record.inputs[path] !== now[path]);
    if (record.tool !== tool) changed.unshift('(the shot tool)');
    if (changed.length) stale.push({ footage, status: 'changed', changed });
  }
  return stale;
}

/** The refusal: each stale shot or footage with its status and up to three of its changed files. */
export function staleMessage(what, stale) {
  const lines = stale.map(({ shot, footage, status, changed }) => {
    const more = changed.length > 3 ? ` and ${changed.length - 3} more` : '';
    return `  ${shot ?? footage}: ${status}${changed.length ? `, ${changed.slice(0, 3).join(', ')}${more}` : ''}`;
  });
  return `${what} were rendered from inputs that changed since (or never recorded them); render them again first:\n${lines.join('\n')}`;
}

/** Fails closed: a render that kept no frame is no render, whatever its exit (AGENTS.md, gates fail closed). */
export function requireFrames(render, name) {
  if (!(render?.frames > 0)) throw Object.assign(new Error(`${name}: the render kept no frame`), { code: 'NO_FRAMES' });
}

export { runOn };

/**
 * The refusal of a cut whose shots were rendered on different baselines, or null: a film is assembled from one approved
 * baseline (AGENTS.md, Production and development run side by side). A shot rendered before baselines were recorded
 * counts as its own, unknown, baseline. With `expected` (the job's own baseline) the shots must have been rendered on it.
 */
export function mixedBaselines(film, kind, readState, expected = process.env.MARGO_BASELINE) {
  const by = new Map();
  for (const name of new Set(film.cut.map((span) => span.shot))) {
    const state = readState(film.shots.find((s) => s.name === name)),
      record = kind === 'draft' ? state?.draft : state,
      baseline = record?.baseline ?? '(unrecorded)';
    by.set(baseline, [...(by.get(baseline) ?? []), name]);
  }
  // The job's own baseline (the runner's MARGO_BASELINE), not the film's baseline file: a cut rendered on another
  // commit than the one assembling it is refused, so the record, the reuse checks and the assembly agree.
  const [only] = by.keys(),
    same = (a, b) => a.startsWith(b) || b.startsWith(a);
  if (by.size === 1 && expected && !same(only, expected))
    return `Shots of ${film.id}'s cut were rendered on ${only.slice(0, 10)}, but this job runs on ${expected.slice(0, 10)}; render them on its baseline or run it on theirs`;
  if (by.size < 2) return null;
  return `Shots of ${film.id}'s cut were rendered on ${by.size} baselines; render them on one first: ${[...by].map(([b, names]) => `${b.slice(0, 10)}: ${names.join(', ')}`).join('; ')}`;
}

/** Frames of a span of the film's shots that a draft hash says changed: their indices, in order. */
export function changedFrames(before, after) {
  if (!before || before.length !== after.length) return after.map((_, i) => i);
  return after.flatMap((hash, i) => (hash === before[i] ? [] : [i]));
}

/**
 * Checks and reads an edit file: `{ seconds, size: [w, h], fps, picture: [{ footage, from, to, sourceFps?, placeholder? }] }`, the
 * finished cut as spans of encoded footage (a film's master, its explainer graphics), each `from` to `to` in that
 * footage's own seconds, played back to back. An explicit `sourceFps` keeps each captured frame on the edit clock.
 * A span's `placeholder` (`{ footage, from, to, sourceFps? }` of the same playback length)
 * plays while its own footage is not rendered yet.
 * @throws TypeError naming the first problem.
 */
export function parseEdit(input) {
  const edit = typeof input === 'string' ? JSON.parse(input) : structuredClone(input);
  const fail = (path, message) => {
    throw new TypeError(`Invalid edit file; fix ${path}: ${message}`);
  };
  if (!Array.isArray(edit?.size) || edit.size.length !== 2 || !edit.size.every((v) => Number.isInteger(v) && v > 0))
    fail('size', 'must be [width, height] in pixels');
  if (!Number.isInteger(edit.fps) || edit.fps < 2) fail('fps', 'must be a whole frame rate');
  if (!Array.isArray(edit.picture) || !edit.picture.length) fail('picture', 'must list the spans of the cut');
  let seconds = 0;
  edit.picture.forEach((span, i) => {
    if (typeof span?.footage !== 'string' || !(span.from >= 0 && span.to > span.from))
      fail(`picture[${i}]`, 'must name its footage and run from before to');
    try {
      seconds += editSpanSeconds(span, edit.fps);
    } catch (error) {
      fail(`picture[${i}]`, error.message);
    }
  });
  if (!Number.isFinite(edit.seconds) || Math.abs(seconds - edit.seconds) > 1e-6)
    fail('seconds', `must be the picture's ${seconds} s`);
  return edit;
}

/**
 * The opening `to` seconds of an edit (a preview of its first chapters): its picture spans up to `to`, which must fall
 * on a span boundary so no shot is cut short, and the narration that starts before it. The mix laid under it is cut
 * to the picture (encode.mjs masterArguments).
 * @throws RangeError naming the nearest boundaries when `to` falls inside a span.
 */
export function editUntil(edit, to) {
  if (!(to > 0 && to <= edit.seconds + 1e-6))
    throw new RangeError(`--to must be above 0 and at most the edit's ${edit.seconds} s, not ${to}`);
  let at = 0;
  const picture = [];
  for (const span of edit.picture) {
    if (at >= to - 1e-6) break;
    picture.push(span);
    at += editSpanSeconds(span, edit.fps);
  }
  if (Math.abs(at - to) > 1e-6) {
    const before = at - editSpanSeconds(picture.at(-1), edit.fps);
    throw new RangeError(`--to ${to} s falls inside a span; take ${before} s or ${at} s`);
  }
  return { ...edit, seconds: at, picture, narration: (edit.narration ?? []).filter(([, start]) => start < to) };
}

/**
 * The edit's spans with the footage each plays: its own, else its placeholder's when its own is not rendered.
 * @param {{ fps?: number, picture: Array<{ footage: string, from: number, to: number, sourceFps?: number, placeholder?: object }> }} edit
 * @param {(id: string) => boolean} has Whether footage `id` was rendered.
 * @param {{ suffix?: string }} [options] Appended to every footage id (`-draft` for the drafts).
 * @returns {{ spans: Array<{ footage: string, from: number, to: number, sourceFps?: number }>, placeholders: string[] }}
 * @throws Error naming footage that is missing with no placeholder; RangeError for a placeholder of another length.
 */
export function editSources(edit, has, { suffix = '' } = {}) {
  const placeholders = [];
  const source = ({ footage, from, to, sourceFps }) => ({
    footage: footage + suffix,
    from,
    to,
    ...(sourceFps === undefined ? {} : { sourceFps }),
  });
  const spans = edit.picture.map((span) => {
    const id = span.footage + suffix;
    if (has(id)) return source(span);
    const stand = span.placeholder;
    if (!stand) throw new Error(`No footage ${id}.mp4`);
    const duration = editSpanSeconds(span, edit.fps),
      replacement = editSpanSeconds(stand, edit.fps);
    if (Math.abs(replacement - duration) > 1e-6)
      throw new RangeError(`The placeholder for ${id} at ${span.from} s runs ${replacement} s, not ${duration} s`);
    if (!has(stand.footage + suffix))
      throw new Error(`No footage ${id}.mp4, nor its placeholder ${stand.footage + suffix}.mp4`);
    placeholders.push(`${id} ${span.from}-${span.to} s`);
    return source(stand);
  });
  return { spans, placeholders };
}

/** Every requested `<id>.mp4` under `folder`, rejecting ambiguous ids. */
export function footageFiles(folder, ids) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.mp4')) {
        const id = entry.name.slice(0, -4);
        if (ids && !ids.has(id)) continue;
        const previous = files.get(id);
        if (previous) throw Error(`Ambiguous footage ${id}.mp4: ${previous} and ${path}`);
        files.set(id, path);
      }
    }
  };
  walk(folder);
  return files;
}

/** The frames the cut takes, in order: `{ shot, frame }`, frame `round(from * fps)` up to before `round(to * fps)`. */
export function cutFrames(film, fps) {
  return film.cut.flatMap((span) => {
    const first = Math.round(span.from * fps),
      end = Math.round(span.to * fps);
    return Array.from({ length: end - first }, (_, k) => ({ shot: span.shot, frame: first + k }));
  });
}

/** Split the edit on the exact frame clock into minute-long reviews with a shorter last block. */
export function reviewBlocks(film, fps) {
  const length = 60 * fps;
  if (!Number.isSafeInteger(length) || !Number.isSafeInteger(fps) || fps < 1)
    throw new RangeError('Review blocks need a positive whole-number frame rate');
  const blocks = [];
  let cursor = 0;
  for (const span of film.cut) {
    let first = Math.round(span.from * fps);
    const last = Math.round(span.to * fps);
    while (first < last) {
      const index = Math.floor(cursor / length);
      const end = Math.min((index + 1) * length, cursor + last - first);
      const block = (blocks[index] ??= { number: index + 1, from: index * length, to: end, cut: [] });
      const frames = end - cursor;
      block.cut.push({ shot: span.shot, from: first / fps, to: (first + frames) / fps });
      block.to = end;
      cursor = end;
      first += frames;
    }
  }
  return blocks;
}

/** A production starts with the shots the viewer sees first. Unused coverage stays in authored order. */
export function shotsInReviewOrder(film) {
  const order = new Map();
  for (const { shot } of film.cut) if (!order.has(shot)) order.set(shot, order.size);
  return [...film.shots].sort((a, b) => (order.get(a.name) ?? order.size) - (order.get(b.name) ?? order.size));
}

const reviewClock = (frame, fps) => {
  const seconds = Math.floor(frame / fps);
  const milliseconds = Math.round(((frame % fps) * 1000) / fps);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}${milliseconds ? '.' + String(milliseconds).padStart(3, '0') : ''}`;
};

function printProductionWorkflow(blocks, fps) {
  console.log('Film production workflow (tools/shot/README.md)');
  console.log(
    '1. Certify new assets. Read back Blender export tags, check texture samplers and verify contacts in the assembled scene.',
  );
  console.log(
    '2. Check the opening, middle and closing before the full render. Prove critical action in motion at full and phone sizes.',
  );
  console.log(
    '3. Freeze the verified public-main baseline and asset hashes. Fix defects in the owning package and re-render affected shots.',
  );
  console.log(
    '4. Time narration early and deliver each checked review block. Overlap its encode with the next capture.',
  );
  for (const { number, from, to } of blocks)
    console.log(`   --block ${number}  ${reviewClock(from, fps)} to ${reviewClock(to, fps)}  ${to - from} frames`);
}

/**
 * A film's render cache: `<renders>/<film.folder>/cache`, `renders` the folder every film keeps its renders in
 * (MARGO_RENDERS, on the NAS: a UNC path such as `\\nas\share\Renders` reaches it from any machine and any session),
 * `film.folder` the film's own folder name (default its id). Throws without one: a cache of hundreds of gigabytes is
 * never written to a machine's own drive unasked (--cache names a folder).
 */
export function filmCache(film, env = process.env) {
  if (!env.MARGO_RENDERS)
    throw new Error(
      "set MARGO_RENDERS to the films' Renders folder (the cache goes to <Renders>/<folder>/cache) or pass --cache",
    );
  return join(env.MARGO_RENDERS, film.folder ?? film.id, 'cache');
}

/** Seconds a render of `frames` frames takes at a shot's measured rate (or the default), the warm-up left out. */
export const estimate = (frames, rate) => frames * rate;

const fmt = (seconds) =>
  seconds >= 3600
    ? `${(seconds / 3600).toFixed(1)} h`
    : seconds >= 60
      ? `${(seconds / 60).toFixed(0)} min`
      : `${seconds.toFixed(0)} s`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cache: { type: 'string' },
      block: { type: 'string' },
      shots: { type: 'string' },
      draft: { type: 'boolean', default: false },
      out: { type: 'string' },
      audio: { type: 'string' },
      footage: { type: 'string' },
      to: { type: 'string' },
      snapshot: { type: 'string' },
      native: { type: 'boolean', default: false },
      'max-guest-seconds': { type: 'string' },
    },
  });
  const [command, source] = positionals;
  if (
    !['plan', 'render', 'assemble', 'edit', 'affected'].includes(command) ||
    !source ||
    (command === 'edit' && (!values.footage || !values.out)) ||
    (command === 'affected' && !values.snapshot)
  ) {
    console.error(
      'usage: node tools/shot/film.mjs plan|render|assemble <film.json> [--cache <dir>] [--shots a,b] [--block <n>] [--draft] [--out <mp4>] [--audio <mix.wav>]\n' +
        '       node tools/shot/film.mjs edit <edit.json> --footage <folder> --out <mp4> [--audio <mix.wav>] [--draft] [--to <seconds>]\n' +
        '       --native renders (and assembles) with the native renderer, Node on Dawn (docs/shots.md, Native renders)',
    );
    return 2;
  }
  const blockNumber = values.block === undefined ? undefined : Number(values.block);
  if (
    blockNumber !== undefined &&
    (!Number.isSafeInteger(blockNumber) || blockNumber < 1 || !['plan', 'render', 'assemble'].includes(command))
  )
    throw new Error('--block needs a positive review block number and plan, render, or assemble');
  const audio = values.audio ? resolve(values.audio) : undefined;
  if (audio && !existsSync(audio)) throw new Error(`no mix at ${audio}`);
  if (command === 'edit') {
    // The finished cut: spans of encoded footage (the film's master, its graphics) joined with the mix under them.
    const whole = parseEdit(readFileSync(resolve(source), 'utf8')),
      edit = values.to ? editUntil(whole, Number(values.to)) : whole;
    checkGuestSeconds(whole, values['max-guest-seconds'] === undefined ? 300 : Number(values['max-guest-seconds']));
    const suffix = values.draft ? '-draft' : '',
      ids = new Set(
        edit.picture.flatMap(({ footage, placeholder }) =>
          placeholder ? [footage + suffix, placeholder.footage + suffix] : [footage + suffix],
        ),
      ),
      files = footageFiles(resolve(values.footage), ids),
      { spans, placeholders } = editSources(edit, (id) => files.has(id), { suffix });
    for (const p of placeholders) console.log(`placeholder for ${p}`);
    // Only footage rendered from the files as they are now (staleFootage); anything older renders again first.
    const { assetLibraryRoot } = await import(pathToRepoModule('vite.config.mjs')),
      library = assetLibraryRoot(),
      used = new Map(spans.map((s) => [s.footage, files.get(s.footage)])),
      stale = staleFootage(used, (paths) => hashInputs(paths, { library }), toolStamp());
    if (stale.length) throw new Error(staleMessage(`Footage of ${source}`, stale));
    const { encodeEdit } = await import('./encode.mjs');
    const report = await encodeEdit({
      spans: spans.map((s) => ({ ...s, file: files.get(s.footage) })),
      size: edit.size,
      fps: edit.fps,
      out: values.out,
      audio,
    });
    console.log(`${report.master}: ${report.pass ? 'every check passed' : 'a check failed, see its .encode.json'}`);
    return report.pass ? 0 : 1;
  }
  process.chdir(repo);
  // The renderer: a browser page, or the native host (scripts/browser.js opens it for MARGO_BROWSER=native). Recorded
  // with every shot; a shot from the other renderer is not current (shotStatus, draftStatus).
  const renderer = values.native ? 'native' : 'browser';
  if (values.native) process.env.MARGO_BROWSER = 'native';
  const fullFilm = parseFilm(readFileSync(resolve(source), 'utf8')),
    master = JSON.parse(readFileSync(resolve(repo, fullFilm.master), 'utf8')),
    fps = parseShot(master).shot.fps,
    blocks = reviewBlocks(fullFilm, fps),
    block = blockNumber === undefined ? undefined : blocks[blockNumber - 1];
  if (blockNumber !== undefined && !block)
    throw new Error(`Review block ${blockNumber} is outside the ${blocks.length}-block cut`);
  const film = block ? { ...fullFilm, cut: block.cut } : fullFilm,
    cache = resolve(values.cache ?? filmCache(film)),
    inBlock = block ? new Set(block.cut.map(({ shot }) => shot)) : undefined,
    only = values.shots ? new Set(values.shots.split(',')) : null,
    shots = shotsInReviewOrder(film).filter(({ name }) => (!only || only.has(name)) && (!inBlock || inBlock.has(name))),
    { assetLibraryRoot } = await import(pathToRepoModule('vite.config.mjs')),
    library = assetLibraryRoot(),
    tool = toolStamp();
  if (command === 'render' || command === 'assemble') {
    checkFilmContactSource(pictureFile(master.shot.page.path));
    checkPackagePage(master.shot.page);
  }
  if (command === 'render') {
    // Before any GPU time: every library file the film declares is in the library this machine serves.
    const missing = missingLibraryFiles(film, library);
    if (missing.length)
      throw new Error(`${source}: the asset library at ${library} lacks what the film loads: ${missing.join(', ')}`);
  }
  const stateFile = (shot) => join(cache, shot.name, 'state.json'),
    readState = (shot) => (existsSync(stateFile(shot)) ? JSON.parse(readFileSync(stateFile(shot), 'utf8')) : null),
    current = (shot, state) => {
      const shotFile = filmShotFile(film, master, shot, 'master');
      return {
        shotFile,
        inputs: hashInputs(state?.inputs ? Object.keys(state.inputs) : [], { library }),
        tool,
        renderer,
      };
    };

  if (command === 'affected') {
    // Which finished shots a newer baseline changes: each shot's recorded inputs hashed again in that baseline's
    // snapshot (`--snapshot <folder>`, built) and its recorded environment against the snapshot's; the rest are reused.
    const { reusableShots, snapshotEnvironmentRecord } = await import('./snapshot.mjs');
    const kind = values.draft ? 'draft' : 'master',
      root = resolve(values.snapshot),
      records = shots.flatMap((shot) => {
        const state = readState(shot),
          record = kind === 'draft' ? state?.draft : state?.master ? state : null;
        return record?.inputs
          ? [{ shot: shot.name, inputs: record.inputs, environment: record.environment ?? null }]
          : [];
      });
    const { reuse, rerender } = reusableShots(
      records,
      (paths) => hashInputs(paths, { root, library }),
      snapshotEnvironmentRecord(root),
    );
    for (const name of reuse) console.log(`${name.padEnd(28)} reused: every file it loaded is the same`);
    for (const { shot, changed } of rerender)
      console.log(
        `${shot.padEnd(28)} re-render: ${changed.slice(0, 4).join(', ')}${changed.length > 4 ? ` and ${changed.length - 4} more` : ''}`,
      );
    const never = shots.filter((s) => !records.some((r) => r.shot === s.name)).map((s) => s.name);
    if (never.length) console.log(`never rendered (${kind}): ${never.join(', ')}`);
    return 0;
  }
  if (command === 'plan') {
    printProductionWorkflow(block ? [block] : blocks, fps);
    let total = 0;
    for (const shot of shots) {
      const state = readState(shot),
        now = current(shot, state),
        { status, changed } = shotStatus(state, now),
        frames = Math.round(shot.seconds * fps),
        rates = state?.rates ?? DEFAULT_RATES,
        // A changed shot costs its draft for sure, and its master frames only where pixels changed: the most it can take.
        seconds = status === 'cached' ? 0 : estimate(frames, rates.draft) + estimate(frames, rates.master);
      total += seconds;
      console.log(
        `${shot.name.padEnd(28)} ${status.padEnd(8)} ${String(frames).padStart(6)} frames  ${status === 'cached' ? '' : `up to ${fmt(seconds)}`}`,
      );
      for (const path of changed.slice(0, 5)) console.log(`    changed: ${path}`);
      if (changed.length > 5) console.log(`    and ${changed.length - 5} more`);
    }
    console.log(
      `at most ${fmt(total)} on this machine; a shot whose draft shows no changed pixel costs its draft only`,
    );
    return 0;
  }

  const { shoot } = await import('./render.mjs');
  const preflight = async (shot, shotFile, dir) => {
    const { shootStills } = await import('./stills.mjs');
    const { lookShot } = await import('./look.mjs');
    console.log(`${shot.name}: preflight the opening, middle, closing and critical action`);
    await verifyProductionPreflight(parseShot(shotFile), {
      at: shot.proofAt,
      captureStills: (file) => shootStills(parseShot(file), { out: join(dir, 'preflight'), look: true }),
      async captureMotion(file) {
        const out = join(dir, 'preflight-motion');
        const manifest = await shoot(parseShot(file), { out, runs: 2, check: 'probes' });
        return { manifest, look: await lookShot(out, manifest) };
      },
    });
  };
  if (command === 'render' && values.draft) {
    // Drafts only: the whole cut at 1080p for review (`assemble --draft`), no master frame; a draft already cached for
    // the same draft shot file, shot tool and files is kept. The master's state is left as it was.
    for (const shot of shots) {
      const state = readState(shot),
        shotFile = filmShotFile(film, master, shot, 'draft'),
        inputs = hashInputs(state?.draft ? Object.keys(state.draft.inputs) : [], { library });
      if (draftStatus(state, { shotFile, inputs, tool, renderer }) === 'cached') {
        console.log(`${shot.name}: draft cached`);
        continue;
      }
      const dir = join(cache, shot.name);
      mkdirSync(dir, { recursive: true });
      await preflight(shot, filmShotFile(film, master, shot, 'master'), dir);
      const begin = Date.now(),
        draft = await shoot(parseShot(shotFile), { out: join(dir, 'draft'), runs: 1 });
      requireFrames(draft, shot.name);
      requireDeclared(film, draft.loaded, shot.name);
      const record = {
        shotFile,
        inputs: hashInputs(draft.loaded, { library }),
        tool,
        browser: draft.browser?.version ?? null,
        renderer,
        ...runOn(),
      };
      const rates = { ...(state?.rates ?? DEFAULT_RATES), draft: (Date.now() - begin) / 1000 / draft.frames };
      writeFileSync(stateFile(shot), JSON.stringify({ ...(state ?? {}), draft: record, rates }, null, 1) + '\n');
      console.log(`${shot.name}: draft rendered, ${draft.frames} frames`);
    }
    return 0;
  }
  if (command === 'render') {
    for (const shot of shots) {
      const state = readState(shot),
        now = current(shot, state);
      if (shotStatus(state, now).status === 'cached') {
        console.log(`${shot.name}: cached`);
        continue;
      }
      const dir = join(cache, shot.name),
        draftDir = join(dir, 'draft'),
        masterDir = join(dir, 'master');
      mkdirSync(dir, { recursive: true });
      await preflight(shot, now.shotFile, dir);
      // The draft: every frame hashed, the review copy of the shot.
      let begin = Date.now();
      const draft = await shoot(parseShot(filmShotFile(film, master, shot, 'draft')), { out: draftDir, runs: 1 });
      requireDeclared(film, draft.loaded, shot.name);
      const draftRate = (Date.now() - begin) / 1000 / draft.frames,
        fingerprint = draft.files.map((file) => file.sha256),
        inputs = hashInputs(draft.loaded, { library }),
        browser = draft.browser?.version ?? null,
        // A new master header or shot tool changes master frames a draft need not show: the whole shot renders again.
        whole =
          !state?.master ||
          state.tool !== tool ||
          (state.renderer ?? 'browser') !== renderer ||
          JSON.stringify(state.shotFile) !== JSON.stringify(now.shotFile),
        changed = whole ? fingerprint.map((_, i) => i) : changedFrames(state.fingerprint, fingerprint);
      let masterRate = state?.rates?.master ?? DEFAULT_RATES.master;
      if (changed.length) {
        const first = changed[0],
          last = changed.at(-1),
          all = whole || (first === 0 && last === fingerprint.length - 1),
          span = { from: first / fps, seconds: (last - first + 1) / fps },
          out = all ? masterDir : join(dir, 'span');
        console.log(
          `${shot.name}: ${changed.length} of ${fingerprint.length} frames changed; master frames ${first} to ${last}`,
        );
        rmSync(join(dir, 'span'), { recursive: true, force: true });
        begin = Date.now();
        const rendered = await shoot(parseShot(filmShotFile(film, master, shot, 'master', all ? {} : span)), {
          out,
          runs: 1,
        });
        masterRate = (Date.now() - begin) / 1000 / rendered.frames;
        if (!all) {
          // The span's frames replace the cached ones, the master's manifest records their hashes.
          const manifest = JSON.parse(readFileSync(join(masterDir, 'manifest.json'), 'utf8'));
          for (const record of rendered.files) {
            const index = first + record.index;
            copyFileSync(join(out, record.file), join(masterDir, 'frames', frameName(index)));
            manifest.files[index] = {
              ...manifest.files[index],
              sha256: record.sha256,
              physicalSurfaces: record.physicalSurfaces,
              ...(record.graphicsOnly === true ? { graphicsOnly: true } : {}),
              capture: record.capture,
            };
          }
          writeFileSync(join(masterDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
          rmSync(out, { recursive: true, force: true });
        }
      } else console.log(`${shot.name}: no pixel changed in the draft; the cached master stands`);
      const shotFile = now.shotFile;
      writeFileSync(
        stateFile(shot),
        JSON.stringify(
          {
            key: shotKey({ shotFile, inputs, tool, browser }),
            shotFile,
            inputs,
            tool,
            browser,
            renderer,
            master: true,
            ...runOn(),
            fingerprint,
            rates: { master: masterRate, draft: draftRate },
            draft: { shotFile: filmShotFile(film, master, shot, 'draft'), inputs, tool, browser, renderer, ...runOn() },
          },
          null,
          1,
        ) + '\n',
      );
    }
    return 0;
  }

  // assemble: the cut's frames hard-linked into one sequence, then one encode, only from shots that are current.
  const kind = values.draft ? 'draft' : 'master',
    frames = cutFrames(film, fps),
    editName = `${film.id}-${kind}${block ? '-block-' + String(block.number).padStart(2, '0') : ''}`,
    out = join(cache, `assembly-${kind}${block ? '-block-' + block.number : ''}`);
  const stale = staleShots(film, kind, readState, (shot, state, k) => {
    const recorded = k === 'draft' ? state?.draft?.inputs : state?.inputs;
    return {
      shotFile: filmShotFile(film, master, shot, k),
      inputs: hashInputs(recorded ? Object.keys(recorded) : [], { library }),
      tool,
      renderer,
    };
  });
  if (stale.length) throw new Error(staleMessage(`Shots of ${film.id}'s cut`, stale));
  const mixed = mixedBaselines(film, kind, readState);
  if (mixed) throw new Error(mixed);
  // What the assembly was rendered from: every shot's recorded inputs, for the edit's check (staleFootage).
  const inputs = {};
  for (const name of new Set(film.cut.map((span) => span.shot))) {
    const state = readState(film.shots.find((s) => s.name === name));
    Object.assign(inputs, kind === 'draft' ? state.draft.inputs : state.inputs);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'frames'), { recursive: true });
  const manifests = new Map(),
    files = frames.map(({ shot, frame }, index) => {
      const dir = join(cache, shot, kind);
      if (!manifests.has(shot)) {
        if (!existsSync(join(dir, 'manifest.json')))
          throw new Error(`shot ${shot} has no ${kind} render; run render first`);
        manifests.set(shot, JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));
      }
      const record = manifests.get(shot).files[frame];
      if (!record) throw new Error(`shot ${shot} has no ${kind} frame ${frame}`);
      const file = `frames/${frameName(index)}`;
      linkSync(join(dir, record.file), join(out, file));
      return {
        index,
        time: index / fps,
        file,
        sha256: record.sha256,
        physicalSurfaces: record.physicalSurfaces,
        ...(record.graphicsOnly === true ? { graphicsOnly: true } : {}),
        capture: record.capture,
        shot,
        frame,
      };
    }),
    first = manifests.values().next().value;
  const pictureSources = recordFilmSources(
    [...manifests.values()].flatMap((m) => verifyFilmSources(m.pictureSources).entries),
  );
  writeFileSync(
    join(out, 'manifest.json'),
    JSON.stringify(
      {
        ...first,
        pictureSources,
        id: editName,
        frames: files.length,
        seconds: files.length / fps,
        probes: {},
        files,
        inputs,
        tool,
        output: {
          master: `${editName}.mp4`,
          audio: audio ?? false,
          ...(block && audio ? { audioFrom: block.from / fps } : {}),
        },
      },
      null,
      2,
    ) + '\n',
  );
  const { encodeShot } = await import('./encode.mjs');
  const report = await encodeShot(out, { out: values.out, proxy: false });
  console.log(`${report.master}: ${report.pass ? 'every check passed' : 'a check failed, see encode.json'}`);
  return report.pass ? 0 : 1;
}

const pathToRepoModule = (name) => new URL(name, `file:///${repo.replace(/\\/g, '/')}/`).href;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.stack ?? String(error));
      process.exit(1);
    },
  );
