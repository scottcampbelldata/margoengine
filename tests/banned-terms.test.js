// The banned-terms check catches hashed names in public text and in the text of tracked PDFs, and
// its list never holds them. The words are written here in base64 or character codes, because this file is scanned too.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { hitsInLine, hitsInPath, main, scan, scanRepo, selectFiles, work } from '../scripts/check-banned-terms.mjs';
import { pdfText } from '../scripts/pdf-text.mjs';

const word = (...codes) => String.fromCharCode(...codes);
const b64 = (text) => Buffer.from(text, 'base64').toString('utf8');
const repo = `${word(109, 97, 114, 103, 111)}-${word(99, 97, 100)}-${word(107, 101, 114, 110, 101, 108)}`; // the private repo name
const banned = [
  b64('bWFyZ29lbmdpbmUvc3RhZ2UvY2Fk'), // the removed stage entry
  b64('T3BlbkNhc2NhZGU='), // the CAD kernel the removed importer used
];

test('the repo name, with or without hyphens, is reported', () => {
  assert.equal(hitsInLine(`see ${repo} for more`).length > 0, true);
  assert.equal(hitsInLine(repo.replaceAll('-', '')).length > 0, true);
});

// Scott, 2026-11-13: the kernel and the CAD import package are public again (packages/brep, packages/cad), so their
// names, paths, formats and API pass; the kernel repository's name, the importer's third-party kernel, the package
// that stays out and the removed stage entry and section class are still reported.
test('the public kernel and CAD import names pass', () => {
  const kernel = word(98, 114, 101, 112),
    short = word(99, 97, 100);
  for (const text of [
    `import x from '@margoengine/${kernel}'`,
    `import x from '@margoengine/${short}/stage'`,
    `packages/${kernel}/src`,
    'B-Rep',
    'part.igs',
    'STEP and IGES',
    'Parasolid XT',
    'AP203, AP214 and AP242',
    'loadCAD, parseCAD, parseCADAsync, addCAD, PartInstancer, deduplicateParts and CADImporter',
    'dist/workers/cad-runtime.js and the cad-worker',
  ])
    assert.deepEqual(hitsInLine(text), [], text);
  for (const path of [`packages/${kernel}/src/index.ts`, `packages/${short}/test/pack.test.js`])
    assert.deepEqual(hitsInPath(path), [], path);
});

// Scott, 2026-11-13: "Just put machinery and everything back In public" and "there should be no private packages at
// all now". Machinery and its API, the building-model package and its runtime, the robot planning entries and the CAD
// converter's name pass; the kernel repository's name, the earlier importer's third-party kernel and the removed stage
// entry are still reported.
test('the packages that came back from the kernel repository pass, with their API and runtime names', () => {
  const name = word(105, 102, 99),
    engine = word(109, 97, 114, 103, 111, 101, 110, 103, 105, 110, 101),
    pkg = `${word(107, 105, 110, 101, 109, 97, 116, 105, 99, 115)}-${word(99, 111, 110, 115, 116, 114, 97, 105, 110, 116, 115)}`;
  for (const text of [
    `import x from '@${engine}/machinery/section'`,
    'SectionPlanes, SectionPlanesProps, ExplodedView, AssemblyBVH, AssemblyIndex, TelemetryChannel',
    'industrialMaterial, industrialMaterials, SurfacePhysics, boxSection, measureDistance, measureClearance',
    'EngineeringAnnotations, WorldAnchor, projectAnnotation, VertexAnchor, EdgeAnchor, FaceAnchor, HoleAnchor, snapFeature',
    `@${engine}/${name}`,
    `${engine}/${name}/worker`,
    `web-${name} and web${name}`,
    `margoengine/${pkg}/robot`,
    'cad-cli',
  ])
    assert.deepEqual(hitsInLine(text), [], text);
  assert.deepEqual(hitsInPath('packages/machinery/kernel/src/lib.rs'), []);
});

test('every removed CAD name is reported', () => {
  for (const text of banned) assert.notDeepEqual(hitsInLine(`a line with ${text} in it`), [], text.length);
});

test('ordinary text, IFC files and the kept names pass; binary data is skipped', () => {
  assert.deepEqual(hitsInLine('CAD camera controls, a step function, section planes in prose, featureEdges'), []);
  assert.deepEqual(hitsInLine("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));"), []);
  assert.deepEqual(scan(Buffer.concat([Buffer.from([0]), Buffer.from(repo)])), []);
  assert.equal(scan(Buffer.from(`ok\n${repo}\n`)).at(0).line, 2);
});

test('a removed name in a file or folder name is reported; kept names that merely contain the letters pass', () => {
  assert.notDeepEqual(hitsInPath(`packages/${repo}/src/index.ts`), []);
  assert.notDeepEqual(hitsInPath(`examples/${b64('T3BlbkNhc2NhZGU=')}-demo/index.html`), []);
  for (const kept of [
    'tests/modern-facade-isolation.test.js',
    'packages/shadows/src/cascades.ts',
    'packages/decoders/tests/fixtures/Avocado.gltf',
    'examples/package-benchmarks/parts/power.mjs',
    'packages/kernel/src/lib.rs',
  ])
    assert.deepEqual(hitsInPath(kept), [], kept);
});

test('the list file holds hashes only', () => {
  const text = readFileSync(new URL('../scripts/banned-terms.json', import.meta.url), 'utf8').toLowerCase();
  for (const plain of [repo, ...banned]) assert.equal(text.includes(plain.toLowerCase()), false);
});

/** A one-page PDF that shows `text` through a font with a ToUnicode map, written the way Chromium writes text. */
function pdf(text) {
  const glyphs = Buffer.alloc(text.length * 2);
  for (let i = 0; i < text.length; i++) glyphs.writeUInt16BE(text.charCodeAt(i), i * 2);
  const content = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td <${glyphs.toString('hex')}> Tj ET`));
  const cmap = Buffer.from(
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> ' +
      'endcodespacerange 1 beginbfrange <0000> <00FF> <0000> endbfrange endcmap end end',
  );
  const parts = [
    '%PDF-1.4\n1 0 obj\n<</Type /Catalog /Pages 2 0 R>>\nendobj\n',
    '2 0 obj\n<</Type /Pages /Kids [3 0 R] /Count 1>>\nendobj\n',
    '3 0 obj\n<</Type /Page /Parent 2 0 R /Resources <</Font <</F1 4 0 R>>>> /Contents 5 0 R>>\nendobj\n',
    '4 0 obj\n<</Type /Font /Subtype /Type0 /BaseFont /Test /ToUnicode 6 0 R>>\nendobj\n',
  ];
  return Buffer.concat([
    Buffer.from(parts.join(''), 'latin1'),
    Buffer.from(`5 0 obj\n<</Filter /FlateDecode /Length ${content.length}>> stream\n`, 'latin1'),
    content,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
    Buffer.from(`6 0 obj\n<</Length ${cmap.length}>> stream\n`, 'latin1'),
    cmap,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

test('the text a PDF shows is read through its fonts, so a banned name in a printed page is reported', () => {
  assert.equal(pdfText(pdf('Margo Engine whitepaper')), 'Margo Engine whitepaper\nMargo Engine whitepaper');
  assert.notDeepEqual(scan(Buffer.from(pdfText(pdf(`loads ${banned[1]} files`)))), []);
  assert.deepEqual(scan(Buffer.from(pdfText(pdf('loads glTF files')))), []);
  assert.equal(pdfText(Buffer.from('%PDF-1.4\n%%EOF\n')), null);
});

// PR #885 put a demo download on main whose README held a banned name: the zip is binary, so only its copy on disk was
// reported (3eb5f2dd23).
test("a banned name inside a demo's download zip is reported, and an unreadable zip fails", async () => {
  const name = Buffer.from('source/README.md'),
    text = Buffer.from(['one', `see ${banned[1]}`].join(String.fromCharCode(10))),
    data = deflateRawSync(text),
    local = Buffer.alloc(30),
    central = Buffer.alloc(46),
    end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  const zip = Buffer.concat([local, name, data, central, name, end]);
  const found = await scanRepo(() => zip, ['demos/downloads/example.zip']);
  assert.equal(found.length, 1, found.join(' / '));
  assert.ok(found[0].startsWith('demos/downloads/example.zip!source/README.md:2: banned term '), found[0]);
  assert.match((await scanRepo(() => zip.subarray(0, 40), ['demos/downloads/example.zip']))[0], /unreadable zip/);
});

test('no tracked file, and no tracked PDF page, contains a banned term', async () => {
  assert.deepEqual(await scanRepo(), []);
});

test('the name of the block game is reported alone, possessive, and inside a hyphenated compound', () => {
  const game = word(77, 105, 110, 101, 99, 114, 97, 102, 116); // the block game the voxel docs once compared themselves to
  for (const text of [game, game.toLowerCase(), `${game}'s order`, `${game}-like worlds`, `${game}-style game`])
    assert.notDeepEqual(hitsInLine(`a line with ${text} in it`), [], text);
  assert.deepEqual(hitsInLine('a block-world game, a voxel-like grid, a mine-cart and a craft-fair'), []);
  assert.notDeepEqual(hitsInPath(`packages/voxel/${game}-notes.md`), []);
});

// KB-BT1 (2026-11-11): an L3b gate saw `check:banned-terms` exit 1 with no output, then pass on a rerun. Problems went
// to stderr only, an error that stopped the scan had no line of the check's own, and a tracked file that could not be
// read (another process writing it) was skipped unscanned. Every non-zero exit now names its reason on both streams.
test('every failure of the check names its reason on stdout and stderr; an unreadable file fails, a deleted one is skipped', async () => {
  const run = async (scanAll) => {
    const log = [],
      error = [];
    const code = await main({ scanAll, log: (line) => log.push(line), error: (line) => error.push(line) });
    return { code, log: log.join('\n'), error: error.join('\n') };
  };
  const clean = await run(() => []);
  assert.deepEqual([clean.code, clean.error], [0, '']);
  assert.match(clean.log, /none in tracked files/);
  const hits = await run(() => ['a.md:3: banned term 0123; remove it']);
  assert.equal(hits.code, 1);
  assert.match(hits.error, /a\.md:3: banned term 0123/);
  assert.match(hits.log, /1 problem\(s\)/);
  const stopped = await run(() => {
    throw Object.assign(new Error('git ls-files: index.lock exists'), { code: 'EGIT' });
  });
  assert.equal(stopped.code, 1);
  assert.match(stopped.log, /could not finish the scan: Error: git ls-files: index\.lock exists/);
  assert.match(stopped.error, /could not finish the scan/);
  const busy = Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }),
    gone = Object.assign(new Error('no such file'), { code: 'ENOENT' });
  const found = await scanRepo(
    (path) => {
      if (/README\.md$/.test(path)) throw busy;
      if (/LICENSE$/.test(path)) throw gone;
      return readFileSync(path);
    },
    ['README.md', 'LICENSE', 'AGENTS.md'],
  );
  assert.deepEqual(found, ['README.md: could not be read (EBUSY); rerun once the process writing it has finished']);
});

// The full run took 211 s because every occurrence of every word was hashed again; minified demo bundles repeat the
// same words millions of times. The count is deterministic: a word or a path pair costs its hashes once.
test('a word and a path pair are hashed once however often they repeat, and every occurrence is still reported', () => {
  // Made at run time: the full scan above reads this file, so a word written out here is already known.
  const tag = `zz${process.pid}n${Date.now().toString(36)}`;
  const line = `${tag}a ${tag}b-${tag}c ${banned[1]} ${tag}d/${tag}e/${tag}f ${banned[0]}`;
  const before = work.hashes;
  const first = hitsInLine(line);
  const once = work.hashes - before;
  assert.ok(once > 0 && first.length >= 2, `${once} hashes, ${first.length} hits`);
  for (let i = 0; i < 1000; i++) assert.deepEqual(hitsInLine(line), first);
  assert.equal(work.hashes - before, once);
  assert.equal(hitsInLine(line.toUpperCase()).length, first.length);
  assert.equal(work.hashes - before, once);
});

test('a path pair is found after a long run, after another path and next to punctuation', () => {
  const alone = hitsInLine(banned[0]);
  assert.notDeepEqual(alone, []);
  const long = 'x'.repeat(200_000);
  for (const text of [
    `${long} ${banned[0]}`,
    `a/b ${banned[0]}`,
    `"${banned[0]}":`,
    `_${banned[0]}`,
    `x//${banned[0]}`,
  ])
    assert.deepEqual(hitsInLine(text), alone, text.slice(-60));
});

test('--files and --changed select the files to scan; a named file with a banned name is reported', async () => {
  assert.equal(selectFiles([]), undefined);
  assert.deepEqual(selectFiles(['--files', 'a.md', 'b.md']), ['a.md', 'b.md']);
  assert.deepEqual(
    selectFiles(['--changed'], () => ['c.md']),
    ['c.md'],
  );
  assert.deepEqual(
    selectFiles(['--changed', '--files', 'a.md'], () => ['a.md', 'c.md']),
    ['a.md', 'c.md'],
  );
  assert.throws(() => selectFiles(['--files']), /at least one path/);
  assert.deepEqual(await scanRepo(undefined, ['package.json']), []);
  assert.notDeepEqual(
    await scanRepo(
      () =>
        Buffer.from(`about ${repo}
`),
      ['docs/x.md'],
    ),
    [],
  );
});

test('a file named on the command line that does not exist fails; a tracked file deleted in a full scan is skipped', async () => {
  const gone = () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  };
  assert.deepEqual(await scanRepo(gone, ['docs/deleted.md']), []);
  const named = await scanRepo(gone, ['docs/typo.md'], true);
  assert.equal(named.length, 1);
  assert.match(named[0], /^docs\/typo\.md: no such file/);
});

test('no tracked source file holds a NUL byte (it would make grep and scan() treat the file as binary)', () => {
  const listed = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter(Boolean);
  const files = listed.filter((f) => /\.[cm]?[jt]s$/.test(f));
  assert.ok(files.includes('scripts/check-banned-terms.mjs'));
  assert.deepEqual(
    files.filter((f) => existsSync(f) && readFileSync(f).includes(0)),
    [],
  );
});

// KB-BT2 (2026-11-29): a full scan hit the 5-minute cap on the laptop, so lanes pushed without it. Profiled: 33,541 files
// were opened one after another (about 1.5 ms each on Windows, 50 s of a quiet run), every binary was read whole (690 MB
// of the 1.34 GB read) to look at its first 8 KiB, and every text was decoded twice. The reads now overlap, a binary
// stops at its head, and a text is decoded once. The findings must not change: the default reader against a plain
// whole-file read, on planted text, CRLF, binary, late-NUL, edge-size, PDF and empty files.
test('the overlapped head-first reader finds exactly what a whole-file read finds, reading only the head of a binary', async () => {
  const dir = `test-results/banned-terms-kbbt2-${process.pid}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    const machine = [word(67) + ':', word(85, 115, 101, 114, 115), 'someone'].join(word(92)); // a drive path into a home folder
    const text = (s) => Buffer.from(s);
    const fixtures = {
      'a.md': text(`ok\n${repo}\n`),
      'crlf.txt': text(`one\r\nsee ${banned[0]}\r\nat ${machine}\r\n`),
      'head.bin': Buffer.concat([Buffer.from([0]), Buffer.alloc(1 << 20, 32), text(`\n${repo}\n`)]),
      'late.txt': Buffer.concat([
        text(`x\n${banned[1]}\n`),
        Buffer.alloc(9000, 32),
        Buffer.from([0]),
        text(`\n${repo}`),
      ]),
      'edge.txt': Buffer.concat([Buffer.alloc(8192 - repo.length - 1, 32), text(`\n${repo}`)]),
      'edge-nul.txt': Buffer.concat([Buffer.alloc(8191, 32), Buffer.from([0]), text(`\n${repo}`)]),
      'doc.pdf': pdf(`loads ${banned[1]} files`),
      'empty.md': Buffer.alloc(0),
    };
    for (const [name, data] of Object.entries(fixtures)) writeFileSync(`${dir}/${name}`, data);
    for (let i = 0; i < 40; i++) writeFileSync(`${dir}/many-${i}.md`, `line ${i}\n${i % 7 ? 'fine' : repo}\n`);
    const files = [...Object.keys(fixtures), ...Array.from({ length: 40 }, (_, i) => `many-${i}.md`)].map(
      (name) => `${dir}/${name}`,
    );
    const whole = await scanRepo((path) => readFileSync(path), files, true);
    for (const expected of ['a.md:2: banned', 'crlf.txt:2: banned', 'crlf.txt:3: absolute', 'late.txt:2: banned'])
      assert.ok(
        whole.some((p) => p.includes(expected)),
        `${expected} in ${whole.join(' / ')}`,
      );
    assert.ok(whole.some((p) => p.includes('edge.txt:2: banned')) && !whole.some((p) => p.includes('edge-nul.txt:')));
    assert.ok(whole.some((p) => p.includes('doc.pdf: banned term')) && !whole.some((p) => p.includes('head.bin')));
    work.maxInFlight = 0;
    const read = work.bytesRead;
    assert.deepEqual(await scanRepo(undefined, files, true), whole);
    assert.equal(work.maxInFlight, 16);
    const sizes = Object.entries(fixtures).map(([name, data]) =>
      name === 'head.bin' || name === 'edge-nul.txt' ? 8192 : data.length,
    );
    const many = files.slice(-40).reduce((sum, path) => sum + readFileSync(path).length, 0);
    assert.equal(work.bytesRead - read, sizes.reduce((a, b) => a + b, 0) + many);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
