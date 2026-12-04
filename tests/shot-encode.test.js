// The master encode's parts that need no ffmpeg (tools/shot/encode.mjs, colour.mjs, mp4.mjs): CIEDE2000 against
// Sharma, Wu and Dalal's published test pairs, sRGB to CIELAB, the MP4 box reader on a hand-built file, the ffmpeg
// argument lists (closed GOP of fps/2, 2 B-frames, BT.709 tags set on the frames themselves, moov first, no audio) and the colour
// chart. The encode itself, with ffmpeg, is tools/shot/test/encode-check.mjs (npm run test:shot-encode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { deltaE2000, detailKept, imageDeltaE, srgbToLab } from '../tools/shot/colour.mjs';
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boxes, readMp4, readMp4File, requireComplete, writeAtomically, x264Window } from '../tools/shot/mp4.mjs';
import { B_FRAMES, MASTER_AUDIO, colourChart, editArguments, encodeEdit, encodeTimeout, gopFrames, gopOf, gopPasses, masterArguments, proxyArguments } from '../tools/shot/encode.mjs';
import { sealFootage } from '../tools/shot/capture-record.mjs';
import { recordFilmSources } from '../tools/shot/film-contact-source.mjs';
import { footageDigest } from '../tools/shot/verify-delivery.mjs';

test('CIEDE2000 matches the published test pairs (Sharma, Wu and Dalal 2005, table 1)', () => {
  const pairs = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  ];
  for (const [a, b, want] of pairs) {
    assert.ok(Math.abs(deltaE2000(a, b) - want) < 5e-5, `${a} ${b}: ${deltaE2000(a, b)}, want ${want}`);
    assert.ok(Math.abs(deltaE2000(b, a) - want) < 5e-5, 'symmetric');
  }
  assert.equal(deltaE2000([40, 10, -5], [40, 10, -5]), 0);
});

test('sRGB to CIELAB: white is L 100 with no colour, black is 0, sRGB 119 is L 50', () => {
  const close = (got, want, tol = 0.01) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < tol, `${got} vs ${want}`));
  close(srgbToLab(255, 255, 255), [100, 0, 0]);
  close(srgbToLab(0, 0, 0), [0, 0, 0]);
  close(srgbToLab(119, 119, 119), [50.03, 0, 0], 0.05);
  const same = new Uint8Array([10, 200, 30, 255]);
  assert.deepEqual(imageDeltaE(same, new Uint8Array([10, 200, 30]), { width: 1, height: 1 }), { mean: 0, max: 0 });
  const flat = new Uint8Array(16 * 16 * 3).fill(90);
  assert.equal(detailKept(flat, flat, { width: 16, height: 16 }), 1, 'a flat image keeps all of its (no) detail');
  const specks = flat.slice();
  specks[(8 * 16 + 8) * 3] = specks[(8 * 16 + 8) * 3 + 1] = specks[(8 * 16 + 8) * 3 + 2] = 255;
  assert.equal(detailKept(specks, specks, { width: 16, height: 16 }), 1);
  assert.equal(detailKept(specks, flat, { width: 16, height: 16 }), 0, 'a speck smoothed away is detail lost');
});

// A minimal MP4: ftyp, moov/trak/mdia/minf/stbl/stsd/avc1 with a colr nclx box, then mdat.
function box(type, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}
function mp4({ primaries = 1, transfer = 1, matrix = 1, full = false, moovFirst = true } = {}) {
  const nclx = Buffer.alloc(11);
  nclx.write('nclx', 0, 'latin1');
  nclx.writeUInt16BE(primaries, 4);
  nclx.writeUInt16BE(transfer, 6);
  nclx.writeUInt16BE(matrix, 8);
  nclx[10] = full ? 0x80 : 0;
  const visual = Buffer.alloc(78);
  visual.writeUInt16BE(1080, 24);
  visual.writeUInt16BE(1920, 26);
  const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box('avc1', visual, box('avcC', Buffer.alloc(4)), box('colr', nclx)));
  const moov = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsd)))));
  const ftyp = box('ftyp', 'isom'),
    mdat = box('mdat', Buffer.alloc(16));
  return new Uint8Array(moovFirst ? Buffer.concat([ftyp, moov, mdat]) : Buffer.concat([ftyp, mdat, moov]));
}

test('the MP4 reader finds the box order and the avc1 colr box', () => {
  const file = readMp4(mp4());
  assert.deepEqual(file.order, ['ftyp', 'moov', 'mdat']);
  assert.equal(file.faststart, true);
  assert.deepEqual(file.tracks, [{ codec: 'avc1', width: 1080, height: 1920, colr: { type: 'nclx', primaries: 1, transfer: 1, matrix: 1, fullRange: false } }]);
  assert.equal(readMp4(mp4({ moovFirst: false })).faststart, false, 'moov after mdat');
  assert.deepEqual(readMp4(mp4({ primaries: 2, transfer: 2, full: true })).tracks[0].colr, { type: 'nclx', primaries: 2, transfer: 2, matrix: 1, fullRange: true });
  assert.throws(() => boxes(new Uint8Array([0, 0, 0, 64, 102, 116, 121, 112])), /runs past its parent/);
});

test('a verified edit calls the encoder after checking its render baseline', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'margo-edit-launch-'));
  try {
    const page = join(directory, 'scene.html'), file = join(directory, 'source.mp4'),
      out = join(directory, 'edit.mp4'), ffmpeg = join(directory, 'missing-ffmpeg');
    writeFileSync(page, '<canvas></canvas>');
    writeFileSync(file, mp4({}));
    writeFileSync(file + '.inputs.json', JSON.stringify(sealFootage({
      solverCoverageVersion: 1,
      baseline: process.env.MARGO_BASELINE ?? 'f'.repeat(40),
      inputs: {},
      pictureSources: recordFilmSources([page]),
      footageSha256: await footageDigest(file),
    })));
    await assert.rejects(encodeEdit({ spans: [{ file, from: 0, to: 1 }], size: [64, 64], fps: 24, out, ffmpeg }),
      /missing-ffmpeg did not run:.*ENOENT/);
    assert.equal(existsSync(out), false);
    assert.equal(existsSync(out + '.inputs.json'), false);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test('the master: H.264 High, the YouTube closed GOP of fps/2 and 2 B-frames, BT.709 limited range set on the frames themselves, moov first, no audio', () => {
  const args = masterArguments({ size: [1920, 1080], fps: 60, frames: 480, output: 'a.mp4' });
  const after = (flag) => args[args.indexOf(flag) + 1];
  // By default the engine makes the 4:2:0 picture (KB-LOOK-RAIL-CHROMA1): I420 on standard input, no scaler.
  assert.deepEqual(args.slice(args.indexOf('-f'), args.indexOf('-i') + 2), ['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', '1920x1080', '-framerate', '60', '-i', 'pipe:0']);
  assert.equal(after('-c:v'), 'libx264');
  assert.equal(after('-profile:v'), 'high');
  assert.equal(after('-g'), '30', '60 fps: a keyframe every half second');
  assert.equal(after('-keyint_min'), '30');
  assert.equal(after('-bf'), String(B_FRAMES));
  assert.equal(B_FRAMES, 2);
  assert.equal(after('-sc_threshold'), '0', 'no extra keyframes at scene cuts');
  assert.equal(after('-flags'), '+cgop');
  assert.equal(after('-frames:v'), '480');
  assert.equal(after('-framerate'), '60');
  assert.match(after('-movflags'), /\+faststart/);
  assert.ok(args.includes('-an'));
  // ffmpeg 9 writes the frames' own colour tags over -color_primaries and -color_trc: without setparams the master's
  // primaries and transfer came out unspecified (2) in the bitstream and the colr box.
  assert.equal(after('-vf'), 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv:chroma_location=left');
  for (const [flag, value] of [['-colorspace', 'bt709'], ['-color_primaries', 'bt709'], ['-color_trc', 'bt709'], ['-color_range', 'tv'], ['-chroma_sample_location', 'left']]) assert.equal(after(flag), value);
  // The scaler route stays for comparison: PNGs in, ffmpeg's BT.709 matrix, left-sited chroma tags.
  const scaler = masterArguments({ pattern: 'frames/frame_%04d.png', fps: 60, frames: 480, output: 'a.mp4', chroma: 'scaler' });
  assert.equal(scaler[scaler.indexOf('-i') + 1], 'frames/frame_%04d.png');
  assert.match(scaler[scaler.indexOf('-vf') + 1], /out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv$/);
  assert.throws(() => masterArguments({ size: [2, 2], fps: 60, frames: 1, output: 'a.mp4', chroma: 'nice' }), RangeError);
  const proxy = proxyArguments({ input: 'a.mp4', mbps: 8, output: 'p.mp4' });
  assert.equal(proxy[proxy.indexOf('-b:v') + 1], '8M');
  assert.equal(proxy[proxy.indexOf('-maxrate') + 1], '8M');
});

test("the film's mix under the master and under an edit: AAC-LC 48 kHz stereo at YouTube's 384 kbps, cut to the picture", () => {
  const args = masterArguments({ size: [1920, 1080], fps: 24, frames: 240, output: 'a.mp4', audio: 'mix.wav' });
  const after = (list, flag) => list[list.indexOf(flag) + 1];
  assert.ok(!args.includes('-an'));
  // The frames on standard input are input 0, the mix input 1; one picture and one sound track out.
  assert.deepEqual(args.slice(args.indexOf('pipe:0') + 1, args.indexOf('pipe:0') + 7), ['-i', 'mix.wav', '-map', '0:v:0', '-map', '1:a:0']);
  assert.deepEqual(MASTER_AUDIO, { codec: 'aac', profile: 'LC', sampleRate: 48000, channels: 2, kbps: 384 });
  for (const [flag, value] of [['-c:a', 'aac'], ['-profile:a', 'aac_low'], ['-b:a', '384k'], ['-ar', '48000'], ['-ac', '2'], ['-af', 'apad'], ['-t', '10']])
    assert.equal(after(args, flag), value, flag);
  // An edit: spans of encoded footage by frame, scaled to the edit's size, joined, with the master's own settings.
  const edit = editArguments({
    inputs: ['film.mp4', 'c8.mp4'],
    spans: [{ input: 0, from: 0, to: 4 }, { input: 1, from: 10, to: 16 }, { input: 0, from: 4.5, to: 5 }],
    size: [1920, 1080],
    fps: 24,
    output: 'cut.mp4',
    audio: 'mix.wav',
  });
  assert.deepEqual(edit.filter((_, i) => edit[i - 1] === '-i'), ['film.mp4', 'c8.mp4', 'mix.wav']);
  const graph = after(edit, '-filter_complex');
  assert.match(graph, /^\[0:v\]trim=start_frame=0:end_frame=96,setpts=PTS-STARTPTS,scale=1920:1080:/);
  assert.match(graph, /\[1:v\]trim=start_frame=240:end_frame=384,/);
  assert.match(graph, /\[p0\]\[p1\]\[p2\]concat=n=3:v=1:a=0,setparams=color_primaries=bt709/);
  assert.equal(after(edit, '-frames:v'), String(96 + 144 + 12));
  assert.equal(after(edit, '-t'), String(252 / 24));
  assert.deepEqual(edit.slice(edit.indexOf('[video]') - 1, edit.indexOf('[video]') + 3), ['-map', '[video]', '-map', '2:a:0']);
  for (const flag of ['-g', '-bf', '-flags', '-crf', '-colorspace', '-movflags'])
    assert.equal(after(edit, flag), after(masterArguments({ size: [1920, 1080], fps: 24, frames: 1, output: 'a.mp4' }), flag), flag);
  assert.ok(editArguments({ inputs: ['a.mp4'], spans: [{ input: 0, from: 0, to: 1 }], size: [2, 2], fps: 24, output: 'b.mp4' }).includes('-an'));
  assert.throws(() => editArguments({ inputs: ['a.mp4'], spans: [{ input: 1, from: 0, to: 1 }], size: [2, 2], fps: 24, output: 'b.mp4' }), /input 1/);
});

test("the GOP is half the frame rate and its read-back check fails the old settings (YouTube Help, 'Recommended upload encoding settings')", () => {
  assert.equal(gopFrames(60), 30);
  assert.equal(gopFrames(30), 15);
  assert.throws(() => gopFrames(25), RangeError);
  const argsAt30 = masterArguments({ size: [64, 64], fps: 30, frames: 90, output: 'a.mp4' });
  assert.equal(argsAt30[argsAt30.indexOf('-g') + 1], '15');
  // ffprobe `key_frame,pict_type` lines in display order: I B B P B B P ... with a keyframe every 6 frames
  const lines = (n, every, pattern) => Array.from({ length: n }, (_, i) => (i % every === 0 ? '1,I' : `0,${pattern[(i % every) - 1] ?? 'P'}`));
  const x264 = (bframes, keyint) => Buffer.from(`\0x264 - core 164 r3 - options: cabac=1 open_gop=0 bframes=${bframes} keyint=${keyint} keyint_min=${keyint} scenecut=0\0`);
  const good = gopOf(lines(90, 30, 'BBPBBP'), x264(2, 30));
  assert.equal(good.bRun, 2);
  assert.equal(gopPasses(good, 30), true);
  // the old settings: keyint 30 at 30 fps, and x264's default 3 B-frames
  assert.equal(gopPasses(gopOf(lines(90, 30, 'BBPBBP'), x264(2, 30)), 15), false, 'a GOP of 30 at 30 fps (should be 15)');
  assert.equal(gopPasses(gopOf(lines(90, 15, 'BBPBBP'), x264(3, 15)), 15), false, 'x264 default bframes=3');
  assert.equal(gopPasses(gopOf(lines(90, 15, 'BBBP'), x264(2, 15)), 15), false, 'three B-frames in a row');
  assert.equal(gopPasses(gopOf(lines(90, 15, 'PPPPPP'), x264(2, 15)), 15), false, 'no B-frames at all');
  assert.equal(gopPasses(gopOf(lines(90, 15, 'BBP'), x264(2, 15)), 15), true);
});

test('the colour chart covers the cube corners, mid levels and a grey ramp in flat patches', () => {
  const { rgba, patches } = colourChart(1080, 1920);
  assert.equal(rgba.length, 1080 * 1920 * 4);
  assert.ok(patches.length >= 40);
  const colours = patches.map((p) => p.colour.join(','));
  for (const want of ['0,0,0', '255,255,255', '255,0,0', '0,255,0', '0,0,255', '16,16,16', '235,235,235', '128,128,128']) assert.ok(colours.includes(want), want);
  for (const { colour, x0, y0, w, h } of patches) {
    assert.ok(w >= 100 && h >= 100, 'patches large enough to measure inside their edges');
    const p = ((y0 + (h >> 1)) * 1080 + x0 + (w >> 1)) * 4;
    assert.deepEqual([rgba[p], rgba[p + 1], rgba[p + 2]], colour);
  }
});

test('the GOP and box checks read a master over 512 MiB without loading it (KB: readFileSync + toString crashed)', () => {
  const box = (type, body) => Buffer.concat([Buffer.from([0, 0, 0, 8 + body.length]), Buffer.from(type), body]);
  const sei = Buffer.from(' x264 - core 164 - options: cabac=1 open_gop=0 bframes=2 keyint=30 keyint_min=30 ');
  const head = Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', Buffer.alloc(0))]);
  const dir = mkdtempSync(join(tmpdir(), 'margo-big-')),
    file = join(dir, 'big.mp4');
  try {
    const fd = openSync(file, 'w'),
      size = 600 * 1024 * 1024,
      mdat = Buffer.alloc(16);
    mdat.writeUInt32BE(1, 0);
    mdat.write('mdat', 4, 'latin1');
    mdat.writeBigUInt64BE(BigInt(size - head.length), 8);
    writeSync(fd, head, 0, head.length, 0);
    writeSync(fd, mdat, 0, 16, head.length);
    writeSync(fd, sei, 0, sei.length, head.length + 16);
    ftruncateSync(fd, size);
    closeSync(fd);
    assert.deepEqual(readMp4File(file), { order: ['ftyp', 'moov', 'mdat'], faststart: true, tracks: [] });
    const read = gopOf(['1,I', '0,B', '0,B', '0,P'], x264Window(file));
    assert.deepEqual(read.x264, { bframes: 2, keyint: 30, keyintMin: 30, openGop: 0 });
    // a string split across the scan's chunk boundary is still found
    assert.deepEqual(gopOf([], x264Window(file, 40)).x264.keyint, 30);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('x264Window and readMp4File give the in-memory verdicts on a small file', () => {
  const box = (type, body) => Buffer.concat([Buffer.from([0, 0, 0, 8 + body.length]), Buffer.from(type), body]);
  const sei = Buffer.from(' x264 - core 164 - options: bframes=2 keyint=15 keyint_min=15 open_gop=0 ');
  const bytes = Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', Buffer.alloc(0)), box('mdat', sei)]);
  const dir = mkdtempSync(join(tmpdir(), 'margo-small-')),
    file = join(dir, 'small.mp4');
  try {
    const fd = openSync(file, 'w');
    writeSync(fd, bytes);
    closeSync(fd);
    assert.deepEqual(readMp4File(file), readMp4(bytes));
    assert.deepEqual(gopOf(['1,I'], x264Window(file)), gopOf(['1,I'], bytes));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed or cut-off encode leaves no file at its output (KB: a killed assembly left an mp4 with no moov that the mix opened)', async () => {
  const box = (type, body) => Buffer.concat([Buffer.from([0, 0, 0, 8 + body.length]), Buffer.from(type), body]);
  const finished = Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', Buffer.alloc(0)), box('mdat', Buffer.alloc(8))]);
  // What ffmpeg leaves when stopped mid-film: ftyp, then an mdat whose 64-bit size still points past the end, no moov.
  const mdat = Buffer.alloc(24);
  mdat.writeUInt32BE(1, 0);
  mdat.write('mdat', 4, 'latin1');
  mdat.writeBigUInt64BE(1n << 32n, 8);
  const cutOff = Buffer.concat([box('ftyp', Buffer.from('isom0000')), mdat]);
  const dir = mkdtempSync(join(tmpdir(), 'margo-atomic-')),
    out = join(dir, 'film.mp4');
  try {
    // An older master stands at --out; the new encode fails after writing part of its file.
    writeFileSync(out, finished);
    await assert.rejects(
      writeAtomically(out, (partial) => {
        writeFileSync(partial, cutOff);
        throw new Error('ffmpeg exited 255');
      }),
      /exited 255/,
    );
    assert.deepEqual(readdirSync(dir), [], 'neither the stale master nor the partial file is left');
    // ffmpeg reported success but the file has no moov: refused, nothing left.
    await assert.rejects(
      writeAtomically(out, (partial) => writeFileSync(partial, cutOff)),
      /not a finished MP4/,
    );
    assert.deepEqual(readdirSync(dir), []);
    // A finished file replaces --out whole.
    await writeAtomically(out, (partial) => {
      assert.ok(!existsSync(out), 'nothing stands at --out while the encode runs');
      writeFileSync(partial, finished);
    });
    assert.deepEqual(readdirSync(dir), ['film.mp4']);
    assert.deepEqual(readMp4File(out).order, ['ftyp', 'moov', 'mdat']);
    requireComplete(out);
    writeFileSync(join(dir, 'cut.mp4'), cutOff);
    assert.throws(() => requireComplete(join(dir, 'cut.mp4')), /cut\.mp4 is not a finished MP4 \(box mdat at \d+ runs past its parent/);
    writeFileSync(join(dir, 'nomoov.mp4'), Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(8))]));
    assert.throws(() => requireComplete(join(dir, 'nomoov.mp4')), /no moov box/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an encode may run past an hour when the film is long (KB: a whole-film assembly hit the fixed hour)', () => {
  assert.equal(encodeTimeout(240), 3_600_000);
  // Last Train's full cut: 22,630 frames at 24 fps.
  assert.equal(encodeTimeout(22_630), 45_260_000);
});

test('review block audio seeks the unchanged full mix at the block boundary', () => {
  const args = masterArguments({ size: [1920, 1080], fps: 30, frames: 900, output: 'review.mp4',
    audio: 'full mix.wav', audioFrom: 120 });
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4), ['-ss', '120', '-i', 'full mix.wav']);
  assert.equal(args[args.indexOf('-t') + 1], '30');
  assert.throws(() => masterArguments({ size: [2, 2], fps: 30, frames: 1, output: 'no.mp4', audioFrom: 60 }),
    /audio start/);
});
