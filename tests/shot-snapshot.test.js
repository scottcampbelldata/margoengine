// Frozen engine snapshots for the render runner (tools/shot/snapshot.mjs, Scott 2026-12-02): a job pinned to a baseline
// runs that commit's code, never main's; at most three snapshots, least recently used removed first, never one a queued
// or running job names; a snapshot whose environment drifted refuses to run; a newer baseline reuses every finished
// shot whose files are unchanged; a cut from mixed baselines is refused. Real git in a temporary repository, no film.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  READY,
  activeBaselines,
  ensureSnapshot,
  environmentDiff,
  listSnapshots,
  reusableShots,
  snapshotDrift,
  snapshotEnvironment,
} from '../tools/shot/snapshot.mjs';
import { runJob } from '../tools/shot/queue.mjs';
import { mixedBaselines } from '../tools/shot/film.mjs';
import { captureAuthority, frameEvidence, verifyFrameEvidence } from '../tools/shot/capture-record.mjs';
import { commonFootageRun, renderSourceDigest, runOn } from '../tools/shot/render-provenance.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** A repository with `n` commits, each writing tools/version.mjs that prints its number; resolves the commits. */
function repoWithCommits(root, n) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  const commits = [];
  for (let i = 1; i <= n; i++) {
    writeFileSync(
      join(repo, 'tools', 'version.mjs'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], 'v${i} ' + process.cwd());\n`,
    );
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `v${i}`);
    commits.push(git(repo, 'rev-parse', 'HEAD'));
  }
  return { repo, commits };
}

const noPrepare = () => {};

test('standalone frame evidence and direct edits retain the rendering baseline', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'margo-shot-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const authority = captureAuthority(root);
  const sources = { entries: ['fixture/physical-room.html'], sources: { 'fixture/physical-room.html': 'hash' } };
  const recorded = runOn({ MARGO_BASELINE: 'a'.repeat(40), MARGO_ENVIRONMENT: '{"driver":"fixture-a"}' });
  const same = structuredClone(recorded);
  const other = { ...recorded, baseline: 'b'.repeat(40) };
  const drifted = { ...recorded, environment: { driver: 'fixture-b' } };
  const frame = { index: 0, file: 'frame_0000.png', physicalSurfaces: 2, sha256: 'test-hash' };
  frame.capture = frameEvidence(authority, renderSourceDigest(sources, recorded), frame);
  verifyFrameEvidence(authority, new Set([renderSourceDigest(sources, same)]), frame);
  for (const different of [other, drifted, {}]) {
    assert.throws(
      () => verifyFrameEvidence(authority, new Set([renderSourceDigest(sources, different)]), frame),
      /Missing solver capture evidence/,
    );
    assert.throws(
      () => commonFootageRun([recorded, different], recorded.baseline),
      /different render baselines or environments/,
    );
  }
  assert.deepEqual(commonFootageRun([recorded, same], recorded.baseline), recorded);
  assert.throws(() => commonFootageRun([recorded], other.baseline), /not rendered on the edit baseline/);
});

test("a job pinned to a baseline runs that commit's code from its snapshot, made once and reused", async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-snap-'));
  try {
    const { repo, commits } = repoWithCommits(root, 3);
    let prepared = 0;
    const snapshots = join(root, 'snapshots');
    const snapshot = (sha) => ensureSnapshot(sha, { root: snapshots, repo, prepare: () => prepared++ });
    const queue = join(root, 'queue'),
      out = join(root, 'out.txt');
    mkdirSync(queue);
    writeFileSync(
      join(queue, 'a.json'),
      JSON.stringify({
        format: 'margo-shot-job',
        version: 1,
        script: 'tools/version.mjs',
        args: [out],
        baseline: commits[0],
      }),
    );
    const record = await runJob(queue, 'a.json', { repo, snapshot });
    assert.equal(record.code, 0);
    assert.match(
      readFileSync(out, 'utf8'),
      new RegExp(`^v1 .*${commits[0]}$`),
      "the first commit's code ran, in its snapshot, while main is at v3",
    );
    writeFileSync(
      join(queue, 'b.json'),
      JSON.stringify({
        format: 'margo-shot-job',
        version: 1,
        script: 'tools/version.mjs',
        args: [out],
        baseline: commits[0].slice(0, 10),
      }),
    );
    assert.equal((await runJob(queue, 'b.json', { repo, snapshot })).code, 0);
    assert.equal(prepared, 1, 'the snapshot is installed and built once, then reused');
    writeFileSync(
      join(queue, 'c.json'),
      JSON.stringify({ format: 'margo-shot-job', version: 1, script: 'tools/version.mjs', args: [out] }),
    );
    assert.match((await runJob(queue, 'c.json', { repo, snapshot })).error, /must name its baseline/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('at most three snapshots stay, the least recently used removed first, never one a queued or running job names', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-snap-'));
  try {
    const { repo, commits } = repoWithCommits(root, 5);
    const snapshots = join(root, 'snapshots');
    const use = (sha, at, protect = new Set()) => {
      const dir = ensureSnapshot(sha, { root: snapshots, repo, prepare: noPrepare, protect });
      utimesSync(join(dir, READY), at, at);
    };
    use(commits[0], new Date(1000));
    use(commits[1], new Date(2000));
    use(commits[2], new Date(3000));
    use(commits[3], new Date(4000));
    assert.deepEqual(
      listSnapshots(snapshots)
        .map((s) => s.sha)
        .sort(),
      [commits[1], commits[2], commits[3]].sort(),
      'the oldest went',
    );
    // Every one of the three named by a waiting job: a fourth baseline removes none of them, and is kept too.
    const queue = join(root, 'queue');
    mkdirSync(join(queue, 'running'), { recursive: true });
    for (const [i, sha] of [commits[1], commits[2]].entries())
      writeFileSync(join(queue, `${i}.json`), JSON.stringify({ baseline: sha.slice(0, 12) }));
    writeFileSync(join(queue, 'running', 'r.json'), JSON.stringify({ baseline: commits[3] }));
    const protect = activeBaselines(queue);
    ensureSnapshot(commits[4], { root: snapshots, repo, prepare: noPrepare, protect });
    assert.deepEqual(
      listSnapshots(snapshots)
        .map((s) => s.sha)
        .sort(),
      [commits[1], commits[2], commits[3], commits[4]].sort(),
    );
    assert.ok(!readdirSync(snapshots).some((n) => n === commits[0]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// KB-SHOT-SNAPPRUNE1: job e0a3bfa6 failed with "no snapshot of 3a551fc809: EPERM" though its own snapshot was made,
// because pruning an old snapshot that something still held threw out of ensureSnapshot. A locked snapshot is now
// left, reported and removed by a later prune. The lock is real: a process whose working folder is inside the snapshot
// (Windows refuses to remove it), or a folder whose entries cannot be removed (POSIX).
test('a snapshot that cannot be removed is kept and reported, the new one is still made, and a later prune removes it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-snap-'));
  const { spawn } = await import('node:child_process');
  const { chmodSync } = await import('node:fs');
  let holder = null;
  let locked = null;
  try {
    const { repo, commits } = repoWithCommits(root, 2);
    const snapshots = join(root, 'snapshots');
    const old = ensureSnapshot(commits[0], { root: snapshots, repo, prepare: noPrepare, keep: 1 });
    utimesSync(join(old, READY), new Date(1000), new Date(1000));
    locked = join(old, 'tools');
    if (process.platform === 'win32') {
      holder = spawn(process.execPath, ['-e', 'process.stdout.write("held\\n"); setInterval(() => {}, 1000)'], {
        cwd: locked,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      await new Promise((ready) => holder.stdout.once('data', ready));
    } else chmodSync(locked, 0o555);
    const said = [];
    const dir = ensureSnapshot(commits[1], {
      root: snapshots,
      repo,
      prepare: noPrepare,
      keep: 1,
      log: (line) => said.push(line),
    });
    assert.ok(existsSync(join(dir, READY)), 'the job gets its snapshot');
    assert.ok(existsSync(old), 'the locked snapshot is still there');
    assert.ok(
      said.some((l) => l.startsWith(`could not remove snapshot ${commits[0].slice(0, 10)}`)),
      said.join('\n'),
    );
    if (holder) {
      const gone = new Promise((done) => holder.once('exit', done));
      holder.kill();
      await gone;
      holder = null;
    } else chmodSync(locked, 0o755);
    ensureSnapshot(commits[1], { root: snapshots, repo, prepare: noPrepare, keep: 1 });
    assert.ok(!existsSync(old), 'the next prune removes it');
  } finally {
    holder?.kill();
    if (locked && process.platform !== 'win32' && existsSync(locked)) chmodSync(locked, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a changed lockfile, wasm binary, tool version or asset makes the environment differ, and the job refuses', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-env-'));
  try {
    const dir = join(root, 'snap'),
      assets = join(root, 'assets');
    mkdirSync(join(dir, 'packages', 'physics', 'dist'), { recursive: true });
    mkdirSync(assets);
    writeFileSync(join(dir, 'package-lock.json'), '{"v":1}');
    writeFileSync(join(dir, 'packages', 'physics', 'dist', 'kernel.wasm'), 'wasm1');
    writeFileSync(join(assets, 'train.glb'), 'glb1');
    const tools = { node: 'v26.12.0', ffmpeg: 'ffmpeg version n9.0', gpu: 'RTX A6000, 581.42' };
    const env = () => snapshotEnvironment(dir, { tools, assets: { 'train.glb': 'x' }, assetRoot: assets });
    const approved = env();
    writeFileSync(join(dir, READY), JSON.stringify({ sha: 'a'.repeat(40), environment: approved }));
    assert.deepEqual(snapshotDrift(dir, env(), approved), []);
    const change = (fn, pattern) => {
      fn();
      const drift = snapshotDrift(dir, env(), approved);
      assert.ok(
        drift.some((line) => pattern.test(line)),
        `${pattern} in ${drift.join('; ')}`,
      );
    };
    change(() => writeFileSync(join(dir, 'package-lock.json'), '{"v":2}'), /^lockfile /);
    change(
      () => writeFileSync(join(dir, 'packages', 'physics', 'dist', 'kernel.wasm'), 'wasm2'),
      /^wasm physics\/dist\/kernel\.wasm/,
    );
    change(() => (tools.ffmpeg = 'ffmpeg version n9.1'), /^tool ffmpeg: ffmpeg version n9\.0 -> ffmpeg version n9\.1/);
    change(() => writeFileSync(join(assets, 'train.glb'), 'glb2'), /^asset train\.glb/);
    assert.deepEqual(
      environmentDiff({ tools: { node: 'v1' } }, { tools: { node: 'v1' }, lockfile: 'z' }),
      [],
      'a part the baseline does not record is not compared',
    );
    // Job shot-21272cb2: a snapshot made for a script job before its commit became a film's baseline recorded no
    // assets; once the baseline listed 228, every one read as "none -> <hash>" and the job refused. An asset the
    // recorded side never listed is not compared; one it lists that changed or went missing still is.
    assert.deepEqual(environmentDiff({ assets: {} }, { assets: { 'train.glb': 'h1' } }), []);
    assert.deepEqual(environmentDiff({ assets: { 'a.glb': 'h1' } }, { assets: { 'a.glb': 'h1', 'b.glb': 'h2' } }), []);
    assert.match(environmentDiff({ assets: { 'a.glb': 'h1' } }, { assets: { 'a.glb': 'missing' } }).join(), /^asset a\.glb/);
    assert.match(environmentDiff({ assets: { 'a.glb': 'h1' } }, { assets: {} }).join(), /a\.glb: h1 -> none/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a snapshot made before a baseline named its commit runs that baseline\'s jobs, and the baseline\'s assets still hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-env-'));
  try {
    const dir = join(root, 'snap'),
      assets = join(root, 'assets');
    mkdirSync(dir, { recursive: true });
    mkdirSync(assets);
    writeFileSync(join(assets, 'line.gltf'), 'gltf1');
    const env = (listed) => snapshotEnvironment(dir, { tools: { node: 'v26' }, assets: listed, assetRoot: assets });
    // Made for another lane's job while no baseline named the commit: no assets recorded.
    writeFileSync(join(dir, READY), JSON.stringify({ sha: 'b'.repeat(40), environment: env({}) }));
    // A film's baseline then adopts the commit with its approved assets.
    const approved = { assets: env({ 'line.gltf': 'x' }).assets };
    assert.deepEqual(snapshotDrift(dir, env({ 'line.gltf': 'x' }), approved), []);
    // A baseline that moves on leaves the snapshot's other jobs free to run.
    writeFileSync(join(dir, READY), JSON.stringify({ sha: 'b'.repeat(40), environment: env({ 'line.gltf': 'x' }) }));
    assert.deepEqual(snapshotDrift(dir, env({}), null), []);
    // The approved checksums still bind: a changed file refuses.
    writeFileSync(join(assets, 'line.gltf'), 'gltf2');
    assert.ok(snapshotDrift(dir, env({ 'line.gltf': 'x' }), approved).some((l) => /^asset line\.gltf/.test(l)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promoting a baseline that changes one package reuses a shot that never loaded it and re-renders one that did', () => {
  const recorded = { '/packages/gltf/dist/index.js': 'g1', '/examples/film/scene.js': 's1' };
  const records = [
    { shot: 'full-4', inputs: { '/examples/film/scene.js': 's1' } },
    { shot: 'full-5', inputs: recorded },
  ];
  // The new baseline changes the glTF package only.
  const now = { '/packages/gltf/dist/index.js': 'g2', '/examples/film/scene.js': 's1' };
  const hashNow = (paths) => Object.fromEntries(paths.map((p) => [p, now[p]]));
  assert.deepEqual(reusableShots(records, hashNow, {}), {
    reuse: ['full-4'],
    rerender: [{ shot: 'full-5', changed: ['/packages/gltf/dist/index.js'] }],
  });
  // An environment part a shot used (its ffmpeg) changed: it re-renders too.
  const withEnv = [
    { shot: 'full-6', inputs: { '/examples/film/scene.js': 's1' }, environment: { tools: { ffmpeg: 'n9.0' } } },
  ];
  assert.match(reusableShots(withEnv, hashNow, { tools: { ffmpeg: 'n9.1' } }).rerender[0].changed[0], /^tool ffmpeg/);
});

test('a cut whose shots were rendered on different baselines is refused', () => {
  const film = {
    id: 'harbour',
    shots: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
    cut: [{ shot: 'a' }, { shot: 'b' }, { shot: 'c' }],
  };
  const states = {
    a: { draft: { baseline: 'aaaaaaaaaa1' } },
    b: { draft: { baseline: 'aaaaaaaaaa1' } },
    c: { draft: { baseline: 'bbbbbbbbbb2' } },
  };
  assert.match(
    mixedBaselines(film, 'draft', (s) => states[s.name]),
    /rendered on 2 baselines.*aaaaaaaaaa: a, b; bbbbbbbbbb: c/,
  );
  states.c.draft.baseline = 'aaaaaaaaaa1';
  assert.equal(
    mixedBaselines(film, 'draft', (s) => states[s.name]),
    null,
  );
  delete states.c.draft.baseline;
  assert.match(
    mixedBaselines(film, 'draft', (s) => states[s.name]),
    /\(unrecorde: c/,
  );
  assert.ok(existsSync('tools/shot/snapshot.mjs'));
});

// Every mandatory gate fails closed (AGENTS.md, Scott 2026-12-02): a snapshot that fails to install or build fails the
// job and is never marked ready; a render that kept no frame fails; a bake that baked nothing fails.
import { requireFrames } from '../tools/shot/film.mjs';
import { checkBake } from '../tools/shot/bake.mjs';
import { prepareSnapshot } from '../tools/shot/snapshot.mjs';

test('a snapshot whose build fails fails the job, never marked ready; empty renders and bakes fail', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-snap-'));
  try {
    const { repo, commits } = repoWithCommits(root, 1);
    const snapshots = join(root, 'snapshots');
    const failingBuild = (dir) =>
      prepareSnapshot(dir, {
        run: (program, args) => {
          if (args.includes('scripts/build-modern.js')) throw new Error('build-modern.js failed (1)');
        },
      });
    assert.throws(
      () => ensureSnapshot(commits[0], { root: snapshots, repo, prepare: failingBuild }),
      /build-modern\.js failed/,
    );
    assert.ok(!existsSync(join(snapshots, commits[0], READY)), 'a failed build is not marked ready');
    assert.throws(
      () => requireFrames({ frames: 0 }, 'full-4'),
      (e) => e.code === 'NO_FRAMES',
    );
    requireFrames({ frames: 4704 }, 'full-4');
    assert.throws(() => checkBake({ files: {}, manifest: { entries: [] } }), /baked no lightmap/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Draft 02's baseline file once named another commit than its jobs (45a88c07b0 against 5be7322ac4): an assembly checks
// its cut against its own job's baseline, not the file, and refuses a cut rendered on another commit.
test("an assembly refuses a cut rendered on another commit than its own job's baseline", () => {
  const film = { id: 'harbour', shots: [{ name: 'a' }, { name: 'b' }], cut: [{ shot: 'a' }, { shot: 'b' }] },
    states = { a: { draft: { baseline: '5be7322ac4f0ede0' } }, b: { draft: { baseline: '5be7322ac4f0ede0' } } },
    read = (s) => states[s.name];
  assert.equal(mixedBaselines(film, 'draft', read, '5be7322ac4'), null);
  assert.match(
    mixedBaselines(film, 'draft', read, '45a88c07b03e14e8'),
    /rendered on 5be7322ac4, but this job runs on 45a88c07b0/,
  );
  assert.equal(mixedBaselines(film, 'draft', read, undefined), null);
});

// The probe of 2026-12-05 rendered a stale asset copy: the runner hashed baseline assets under MARGO_ASSET_LIBRARY
// (unset on the dev PC, so against nothing) while the page served the vite.config.mjs default library.
test('a baseline that lists assets fails closed without the library the page serves, and the runner uses that library', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo-env-root-'));
  try {
    const assets = { 'train.glb': 'x' };
    assert.throws(
      () => snapshotEnvironment(root, { assets }),
      /lists 1 asset but no asset library resolves \(no root\)/,
    );
    assert.throws(
      () => snapshotEnvironment(root, { assets, assetRoot: join(root, 'absent') }),
      /no asset library resolves .*absent/,
    );
    assert.deepEqual(
      snapshotEnvironment(root, { assets: {} }).assets,
      {},
      'a baseline with no assets needs no library',
    );
    writeFileSync(join(root, 'train.glb'), 'glb');
    assert.notEqual(snapshotEnvironment(root, { assets, assetRoot: root }).assets['train.glb'], 'missing');
    const runner = readFileSync(new URL('../tools/shot/runner.mjs', import.meta.url), 'utf8');
    assert.match(runner, /import \{ assetLibraryRoot \} from '\.\.\/\.\.\/vite\.config\.mjs'/);
    assert.match(runner, /assetRoot: assetLibraryRoot\(process\.env, dir\)/);
    assert.doesNotMatch(runner, /MARGO_ASSET_LIBRARY \?\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verified reuse hashes library inputs in the default library the page serves, so a changed asset re-renders', async () => {
  const { currentOutput } = await import('../tools/shot/queue.mjs');
  const { toolStamp, PIXEL_TOOL_FILES } = await import('../tools/shot/film.mjs');
  const { copyFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'margo-reuse-'));
  const saved = process.env.MARGO_ASSET_LIBRARY;
  delete process.env.MARGO_ASSET_LIBRARY;
  try {
    // vite.config.mjs default: <main checkout>/../../Assets/blender-library.
    const cwd = join(root, 'Development', 'Projects', 'runner'),
      library = join(root, 'Development', 'Assets', 'blender-library');
    mkdirSync(join(cwd, 'tools', 'shot'), { recursive: true });
    for (const file of PIXEL_TOOL_FILES)
      copyFileSync(new URL(`../tools/shot/${file}`, import.meta.url), join(cwd, 'tools', 'shot', file));
    mkdirSync(library, { recursive: true });
    writeFileSync(join(library, 'train.glb'), 'v1');
    const output = join(root, 'shot.mp4');
    writeFileSync(output, 'mp4');
    const sha = (text) =>
      execFileSync(
        process.execPath,
        [
          '-e',
          `process.stdout.write(require('crypto').createHash('sha256').update(${JSON.stringify(text)}).digest('hex'))`,
        ],
        { encoding: 'utf8' },
      );
    writeFileSync(
      `${output}.inputs.json`,
      JSON.stringify({
        inputs: { '/asset-library/train.glb': sha('v1') },
        tool: toolStamp(join(cwd, 'tools', 'shot')),
      }),
    );
    assert.equal(await currentOutput(output, cwd), true);
    writeFileSync(join(library, 'train.glb'), 'v2');
    assert.equal(await currentOutput(output, cwd), false, 'the changed library file makes the shot stale');
  } finally {
    if (saved === undefined) delete process.env.MARGO_ASSET_LIBRARY;
    else process.env.MARGO_ASSET_LIBRARY = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
