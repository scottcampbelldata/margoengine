// Reads what the master encode's checks need from an MP4 file's boxes (ISO/IEC 14496-12, the ISO base media file
// format; ISO/IEC 14496-15 for avc1): the order of the top-level boxes (moov before mdat for a file that plays while it
// downloads) and the video sample entry's `colr` box (nclx: primaries, transfer, matrix, full range; ISO/IEC 23091-2
// code points, 1 = BT.709).

/** The boxes of `bytes` from `start` to `end`: [{type, start, size, header}], one level. */
export function boxes(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    out = [];
  for (let at = start; at + 8 <= end; ) {
    let size = view.getUint32(at),
      header = 8;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) throw new RangeError(`box ${type} at ${at} runs past its parent`);
    out.push({ type, start: at, size, header });
    at += size;
  }
  return out;
}

/** The first box of a path of types (`['moov', 'trak', ...]`), or null. */
export function findBox(bytes, path, start = 0, end = bytes.length) {
  let range = [start, end],
    found = null;
  for (const type of path) {
    found = boxes(bytes, ...range).find((box) => box.type === type) ?? null;
    if (!found) return null;
    range = [found.start + found.header, found.start + found.size];
  }
  return found;
}

import { closeSync, fstatSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

/**
 * What the checks read from an MP4: `order` (top-level box types), `faststart` (moov before mdat) and, per video
 * track, the avc1 sample entry's size and `colr` box: {type, primaries, transfer, matrix, fullRange}, or null.
 */
export function readMp4(bytes) {
  const top = boxes(bytes),
    order = top.map((box) => box.type),
    moov = top.find((box) => box.type === 'moov');
  const tracks = [];
  if (moov)
    for (const trak of boxes(bytes, moov.start + moov.header, moov.start + moov.size).filter(
      (box) => box.type === 'trak',
    )) {
      const stsd = findBox(bytes, ['mdia', 'minf', 'stbl', 'stsd'], trak.start + trak.header, trak.start + trak.size);
      if (!stsd) continue;
      // stsd: version and flags (4 bytes), entry count (4), then the sample entries.
      for (const entry of boxes(bytes, stsd.start + stsd.header + 8, stsd.start + stsd.size)) {
        if (!['avc1', 'avc3'].includes(entry.type)) continue;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          // A visual sample entry: 8 bytes of SampleEntry, then 70 bytes of VisualSampleEntry before its boxes.
          body = entry.start + entry.header,
          width = view.getUint16(body + 24),
          height = view.getUint16(body + 26);
        let colr = null;
        for (const child of boxes(bytes, body + 78, entry.start + entry.size)) {
          if (child.type !== 'colr') continue;
          const at = child.start + child.header,
            kind = String.fromCharCode(...bytes.subarray(at, at + 4));
          colr =
            kind === 'nclx'
              ? {
                  type: kind,
                  primaries: view.getUint16(at + 4),
                  transfer: view.getUint16(at + 6),
                  matrix: view.getUint16(at + 8),
                  fullRange: (bytes[at + 10] & 0x80) !== 0,
                }
              : { type: kind };
        }
        tracks.push({ codec: entry.type, width, height, colr });
      }
    }
  return { order, faststart: order.indexOf('moov') >= 0 && order.indexOf('moov') < order.indexOf('mdat'), tracks };
}

/**
 * readMp4 on a file by path, reading only the top-level box headers and the moov box (never the mdat), so a master of
 * many GB (past Node's Buffer limit) reads in a few MB. Same result as readMp4(readFileSync(file)).
 */
export function readMp4File(file) {
  const fd = openSync(file, 'r'),
    head = Buffer.alloc(16),
    order = [];
  try {
    const length = fstatSync(fd).size;
    let moov = null;
    for (let at = 0; at + 8 <= length; ) {
      readSync(fd, head, 0, 16, at);
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (size === 1) size = Number(head.readBigUInt64BE(8));
      else if (size === 0) size = length - at;
      if (size < 8 || at + size > length) throw new RangeError(`box ${type} at ${at} runs past its parent`);
      order.push(type);
      if (type === 'moov' && !moov) (moov = Buffer.alloc(size)), readSync(fd, moov, 0, size, at);
      at += size;
    }
    const tracks = moov ? readMp4(moov).tracks : [];
    return { order, faststart: order.indexOf('moov') >= 0 && order.indexOf('moov') < order.indexOf('mdat'), tracks };
  } finally {
    closeSync(fd);
  }
}

/**
 * The bytes of the x264 settings string (from `x264 - core` to its NUL) in a file, read in bounded chunks so a
 * multi-GB master never becomes one Buffer or string (Node refuses a string over about 512 MiB). The encoder writes
 * the string in the first frame's SEI, so the scan stops there; an empty Buffer when the file has none.
 */
export function x264Window(file, chunk = 1 << 24) {
  const fd = openSync(file, 'r'),
    needle = Buffer.from('x264 - core'),
    buffer = Buffer.alloc(chunk + needle.length);
  try {
    for (let at = 0, kept = 0; ; ) {
      const n = readSync(fd, buffer, kept, chunk, at);
      if (n <= 0) return Buffer.alloc(0);
      const hit = buffer.subarray(0, kept + n).indexOf(needle);
      if (hit >= 0) {
        const tail = Buffer.alloc(4096),
          m = readSync(fd, tail, 0, tail.length, at - kept + hit),
          nul = tail.subarray(0, m).indexOf(0);
        return tail.subarray(0, nul < 0 ? m : nul + 1);
      }
      const total = kept + n,
        keep = Math.min(needle.length - 1, total);
      buffer.copy(buffer, 0, total - keep, total);
      kept = keep;
      at += n;
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Throws unless `file` is a finished MP4: its top-level boxes run to the end and one is a moov. An encode that was
 * killed or failed leaves an mdat with no moov (or one whose size runs past the end), which no player or tool can open.
 */
export function requireComplete(file) {
  let order;
  try {
    ({ order } = readMp4File(file));
  } catch (error) {
    throw new Error(`${file} is not a finished MP4 (${error.message}); encode it again`, { cause: error });
  }
  if (!order.includes('moov'))
    throw new Error(`${file} is not a finished MP4 (no moov box: its encode was cut off); encode it again`);
}

/**
 * Writes `output` all or nothing: `write(partial)` writes a file beside it (`.<name>.partial<ext>`, the same folder
 * and extension, so ffmpeg picks the same muxer and the rename stays on one drive), which replaces `output` only once
 * `write` resolves and, for an .mp4, the file is finished (requireComplete). An older `output` is removed first, so
 * after a failed, killed or cut-off write nothing stands at `output` for a later step to pick up as current.
 * @param {string} output
 * @param {(partial: string) => unknown} write
 */
export async function writeAtomically(output, write) {
  const partial = join(dirname(output), `.${basename(output, extname(output))}.partial${extname(output)}`);
  rmSync(output, { force: true });
  rmSync(partial, { force: true });
  try {
    await write(partial);
    if (extname(output).toLowerCase() === '.mp4') requireComplete(partial);
    renameSync(partial, output);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}
