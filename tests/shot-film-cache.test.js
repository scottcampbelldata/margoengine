// A film's shot cache (tools/shot/film.mjs, docs/shots.md "Films: the shot cache"): the film file, each shot's shot file
// (master and draft), the key of everything that can change a shot's pixels and what a change re-renders. Plain data:
// no browser. The renders themselves go through render.mjs's shoot, which tools/shot/test/determinism-check.mjs covers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FILM_DRAFT,
  changedFrames,
  cutFrames,
  editSources,
  footageFiles,
  parseEdit,
  draftStatus,
  filmCache,
  filmShotFile,
  hashInputs,
  loadedFile,
  parseFilm,
  shotKey,
  shotStatus,
} from '../tools/shot/film.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';

const film = {
  format: 'margo-film',
  version: 1,
  id: 'train',
  master: 'examples/showcase-films/last-train-master.shot.json',
  shots: [
    { name: 'viaduct', seconds: 16, query: { shot: 'viaduct-wide' } },
    { name: 'forest', seconds: 12, query: { shot: 'forest-edge-pass' } },
  ],
  cut: [
    { shot: 'viaduct', from: 0, to: 12 },
    { shot: 'forest', from: 2, to: 2.5 },
  ],
};
const master = {
  format: 'margo-cutscene',
  version: 1,
  duration: 10,
  tracks: [],
  shot: {
    format: 'margo-shot',
    version: 1,
    id: 'train-master',
    kind: 'long',
    size: [3840, 2160],
    fps: 24,
    seconds: 10,
    supersample: 1,
    subframes: 8,
    shutter: 180,
    msaa: 4,
    jitter: { filter: 'blackman-harris', width: 2 },
    probes: { a: 1 },
    page: { path: 'examples/showcase-films/last-train.html', query: { capture: 1 }, engine: 'showcase.engine' },
  },
};

test('parseFilm reads a film file and names the first problem', () => {
  assert.equal(parseFilm(film).id, 'train');
  const cases = [
    [{ format: 'film' }, /format/],
    [{ id: 'Train!' }, /id/],
    [{ shots: [] }, /shots/],
    [{ shots: [film.shots[0], film.shots[0]] }, /shots\[1\]\.name/],
    [{ cut: [{ shot: 'nope', from: 0, to: 1 }] }, /cut\[0\]\.shot/],
    [{ cut: [{ shot: 'forest', from: 2, to: 13 }] }, /cut\[0\]/],
    [{ cut: [{ shot: 'forest', from: 3, to: 2 }] }, /cut\[0\]/],
    [{ folder: 'Renders/Last Train' }, /folder/],
  ];
  for (const [change, pattern] of cases) assert.throws(() => parseFilm({ ...film, ...change }), pattern);
});

test("filmShotFile: the master header on the shot's page query from its own 0, no probes; the draft's own fields; a span", () => {
  const shot = film.shots[1],
    m = parseShot(filmShotFile(film, master, shot, 'master')).shot;
  assert.equal(m.id, 'train-forest-master');
  assert.equal(m.seconds, 12);
  assert.equal(m.from, 0);
  assert.deepEqual(m.probes, {});
  assert.deepEqual(m.page.query, { capture: 1, shot: 'forest-edge-pass' });
  assert.deepEqual(m.jitter, master.shot.jitter);
  const d = parseShot(filmShotFile(film, master, shot, 'draft')).shot;
  assert.deepEqual(d.size, [...FILM_DRAFT.size]);
  assert.equal(d.subframes, 1);
  assert.equal('jitter' in d, false, 'a draft is one unjittered sub-frame');
  const own = parseShot(filmShotFile({ ...film, draft: { size: [1280, 720] } }, master, shot, 'draft')).shot;
  assert.deepEqual(own.size, [1280, 720]);
  const span = parseShot(filmShotFile(film, master, shot, 'master', { from: 5, seconds: 1 })).shot;
  assert.equal(span.from, 5);
  assert.equal(span.seconds, 1);
  assert.equal(master.shot.seconds, 10, 'the master file is left as it was');
});

test('loadedFile maps the URL paths a page loaded to files; hashInputs hashes them, missing and server modules named', () => {
  const root = mkdtempSync(join(tmpdir(), 'film-cache-'));
  try {
    assert.equal(loadedFile('/packages/core/dist/index.js', { root }), join(root, '/packages/core/dist/index.js'));
    assert.equal(loadedFile('/asset-library/a/b.glb', { root, library: 'L' }), join('L', 'a/b.glb'));
    assert.equal(loadedFile('/@vite/client', { root }), null);
    assert.equal(loadedFile('/@fs/C:/x/y.js', { root }), 'C:/x/y.js');
    writeFileSync(join(root, 'a.js'), 'one');
    const inputs = hashInputs(['/b.js', '/a.js', '/@vite/client'], { root });
    assert.deepEqual(Object.keys(inputs), ['/@vite/client', '/a.js', '/b.js']);
    assert.equal(inputs['/b.js'], 'missing');
    assert.equal(inputs['/@vite/client'], 'server');
    assert.match(inputs['/a.js'], /^[0-9a-f]{64}$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shotStatus: new, cached on the same key, changed naming the files, the shot file or the shot tool that changed', () => {
  const shotFile = filmShotFile(film, master, film.shots[0], 'master'),
    inputs = { '/a.js': 'x', '/b.glb': 'y' },
    tool = 't',
    browser = '158',
    state = { master: true, key: shotKey({ shotFile, inputs, tool, browser }), shotFile, inputs, tool, browser };
  assert.equal(shotStatus(null, { shotFile, inputs, tool }).status, 'new');
  assert.deepEqual(shotStatus(state, { shotFile, inputs, tool }), { status: 'cached', changed: [] });
  assert.deepEqual(shotStatus(state, { shotFile, inputs: { ...inputs, '/b.glb': 'z' }, tool }), {
    status: 'changed',
    changed: ['/b.glb'],
  });
  const moved = structuredClone(shotFile);
  moved.shot.subframes = 16;
  assert.deepEqual(shotStatus(state, { shotFile: moved, inputs, tool }).changed, ['(the shot file)']);
  assert.deepEqual(shotStatus(state, { shotFile, inputs, tool: 'u' }).changed, ['(the shot tool)']);
});

test('draftStatus (render --draft): new, cached on the same draft file, tool and files, changed by any of them', () => {
  const shotFile = filmShotFile(film, master, film.shots[0], 'draft'),
    inputs = { '/a.js': 'x' },
    tool = 't',
    state = { draft: { shotFile, inputs, tool, browser: '158' } };
  assert.equal(draftStatus(null, { shotFile, inputs, tool }), 'new');
  assert.equal(draftStatus({ master: true }, { shotFile, inputs, tool }), 'new', 'a master state with no draft record');
  assert.equal(draftStatus(state, { shotFile, inputs, tool }), 'cached');
  assert.equal(draftStatus(state, { shotFile, inputs: { '/a.js': 'y' }, tool }), 'changed');
  assert.equal(draftStatus(state, { shotFile, inputs: { ...inputs, '/b.glb': 'z' }, tool }), 'changed');
  assert.equal(draftStatus(state, { shotFile, inputs, tool: 'u' }), 'changed');
  assert.equal(draftStatus(state, { shotFile: filmShotFile(film, master, film.shots[1], 'draft'), inputs, tool }), 'changed');
});

test('changedFrames: the frames whose draft hash moved, every frame when the length changed; cutFrames: the edit in order', () => {
  assert.deepEqual(changedFrames(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'y']), [1, 3]);
  assert.deepEqual(changedFrames(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(changedFrames(['a'], ['a', 'b']), [0, 1]);
  assert.deepEqual(changedFrames(undefined, ['a']), [0]);
  const frames = cutFrames(parseFilm(film), 24);
  assert.equal(frames.length, 12 * 24 + 12);
  assert.deepEqual(frames[0], { shot: 'viaduct', frame: 0 });
  assert.deepEqual(frames[288], { shot: 'forest', frame: 48 });
  assert.deepEqual(frames.at(-1), { shot: 'forest', frame: 59 });
});

test("filmCache: the film's own folder under the Renders root, never a default on the machine's drive", () => {
  assert.equal(filmCache(film, { MARGO_RENDERS: 'R' }), join('R', 'train', 'cache'));
  assert.equal(filmCache({ ...film, folder: 'Last Train' }, { MARGO_RENDERS: 'R' }), join('R', 'Last Train', 'cache'));
  assert.throws(() => filmCache(film, {}), /MARGO_RENDERS/);
});

test('an edit: parseEdit names the first problem; a span plays its placeholder while its footage is missing, drafts with -draft', () => {
  const edit = {
    seconds: 10,
    size: [1920, 1080],
    fps: 24,
    picture: [
      { footage: 'film', from: 0, to: 4 },
      { footage: 'c8', from: 10, to: 16, placeholder: { footage: 'film', from: 4, to: 10 } },
    ],
  };
  assert.deepEqual(parseEdit(JSON.stringify(edit)), edit);
  assert.throws(() => parseEdit({ ...edit, seconds: 11 }), /fix seconds: must be the picture's 10 s/);
  assert.throws(() => parseEdit({ ...edit, fps: 23.976 }), /fix fps/);
  const drafts = new Set(['film-draft']);
  const { spans, placeholders } = editSources(edit, (id) => drafts.has(id), { suffix: '-draft' });
  assert.deepEqual(spans, [{ footage: 'film-draft', from: 0, to: 4 }, { footage: 'film-draft', from: 4, to: 10 }]);
  assert.deepEqual(placeholders, ['c8-draft 10-16 s']);
  drafts.add('c8-draft');
  assert.deepEqual(editSources(edit, (id) => drafts.has(id), { suffix: '-draft' }).spans[1], { footage: 'c8-draft', from: 10, to: 16 });
  assert.throws(() => editSources({ picture: [{ footage: 'gone', from: 0, to: 1 }] }, () => false), /No footage gone/);
  const short = { picture: [{ footage: 'c8', from: 0, to: 6, placeholder: { footage: 'film', from: 0, to: 5 } }] };
  assert.throws(() => editSources(short, (id) => id === 'film'), RangeError);
  // The footage folder: every <id>.mp4 under it, subfolders included.
  const dir = mkdtempSync(join(tmpdir(), 'margo-footage-'));
  try {
    mkdirSync(join(dir, 'graphics'));
    writeFileSync(join(dir, 'film.mp4'), '');
    writeFileSync(join(dir, 'graphics', 'c8.mp4'), '');
    writeFileSync(join(dir, 'notes.txt'), '');
    const files = footageFiles(dir);
    assert.deepEqual([...files.keys()].sort(), ['c8', 'film']);
    assert.equal(files.get('c8'), join(dir, 'graphics', 'c8.mp4'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
