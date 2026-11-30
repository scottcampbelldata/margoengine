// Fails when a tracked file's path, a tracked text file, or the text a tracked PDF shows, contains a term from
// scripts/banned-terms.json. CAD file import and CAD formats are fine here. The list
// holds hashes, never the words. To fix a hit: remove the text from the public file (for a
// PDF, from the page it is printed from, then print it again). A new allow entry needs a reason and a review.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { machinePathAllowed, machinePathLines, machinePathTextLines } from './machine-paths.mjs';
import { pdfText } from './pdf-text.mjs';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const LIST = JSON.parse(readFileSync(resolve(root, 'scripts/banned-terms.json'), 'utf8'));
/**
 * Deterministic work counts of this process, for the regression tests: hashes computed, files opened and bytes read by
 * the default reader, bytes decoded as text, and the most reads one scan had in flight at once.
 */
export const work = { hashes: 0, filesRead: 0, bytesRead: 0, bytesDecoded: 0, maxInFlight: 0 };
const hash = (word) => {
  work.hashes++;
  return createHash('sha256').update(`margo-banned:${word}`).digest('hex').slice(0, 24);
};
const TOKENS = new Set(LIST.tokens),
  PAIRS = new Set(LIST.pairs),
  PATH_TOKENS = new Set([...LIST.tokens, ...LIST.pathTokens]);

/** The banned-term ids found in a tracked file's path: every piece between non-alphanumerics and camelCase words. */
export function hitsInPath(path) {
  const found = [];
  const words = path
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/);
  for (const w of words) if (w && PATH_TOKENS.has(hash(w.toLowerCase()))) found.push(hash(w.toLowerCase()));
  return [...found, ...hitsInLine(path)];
}

// A tree repeats the same words millions of times (minified demo bundles above all), and hashing each occurrence took
// most of a 210 s run, so the answer for a word and for a path pair is kept. Memory is bounded: only short keys are
// kept, a full table is emptied, and a key is copied so it does not keep the file it was cut from alive.
const KEPT_LENGTH = 64,
  KEPT_COUNT = 1 << 20;
const WORDS = new Map(),
  PAIR_HITS = new Map();
function kept(table, key, compute) {
  let ids = table.get(key);
  if (ids === undefined) {
    ids = compute(key);
    if (key.length <= KEPT_LENGTH) {
      if (table.size >= KEPT_COUNT) table.clear();
      table.set(Buffer.from(key, 'latin1').toString('latin1'), ids);
    }
  }
  return ids;
}

// As written, hyphens removed, and each piece of a hyphenated compound (`word-like`, `word-style`).
function wordIds(word) {
  const ids = [];
  for (const form of new Set([word, word.replaceAll('-', ''), ...word.split('-')])) {
    const id = hash(form);
    if (TOKENS.has(id)) ids.push(id);
  }
  return ids;
}

function pairIds(pair) {
  const id = hash(pair);
  return PAIRS.has(id) ? [id] : [];
}

/** The banned-term ids found in one line of text (the hash of each hit). Every match is ASCII. */
export function hitsInLine(line) {
  const found = [];
  for (const word of line.match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) ?? [])
    for (const id of kept(WORDS, word.toLowerCase(), wordIds)) found.push(id);
  // Every adjacent pair of a path, so `a/b/c` checks both `a/b` and `b/c`. A match starts only at the start of a run:
  // the same paths, without trying every position inside a long run that no `/` follows.
  if (!line.includes('/')) return found;
  for (const path of line.match(/(?<![a-z0-9-])[a-z0-9-]+(?:\/[a-z0-9-]+)+/gi) ?? []) {
    const parts = path.toLowerCase().split('/');
    for (let i = 0; i + 1 < parts.length; i++)
      for (const id of kept(PAIR_HITS, `${parts[i]}/${parts[i + 1]}`, pairIds)) found.push(id);
  }
  return found;
}

// A buffer with a NUL in its first HEAD bytes is binary: scan() and machinePathLines() look no further into it.
const HEAD = 8192;
const binary = (buffer) => buffer.subarray(0, HEAD).includes(0);

/** Every hit in a text, as `{ line, id }`; empty for a binary buffer. */
export function scan(buffer) {
  return binary(buffer) ? [] : scanText(buffer.toString('utf8'));
}

function scanText(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const id of hitsInLine(line)) hits.push({ line: i + 1, id });
  });
  return hits;
}

/** The entries of a zip archive as `{ name, data }`, or null when it cannot be read (stored and deflated entries). */
export function zipEntries(buffer) {
  try {
    const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) return null;
    const entries = [];
    let at = buffer.readUInt32LE(end + 16);
    for (let i = buffer.readUInt16LE(end + 10); i > 0; i--) {
      if (buffer.readUInt32LE(at) !== 0x02014b50) return null;
      const method = buffer.readUInt16LE(at + 10),
        size = buffer.readUInt32LE(at + 20),
        length = buffer.readUInt16LE(at + 28),
        local = buffer.readUInt32LE(at + 42),
        name = buffer.toString('utf8', at + 46, at + 46 + length),
        start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28),
        raw = buffer.subarray(start, start + size);
      if ((method !== 0 && method !== 8) || raw.length !== size) return null;
      entries.push({ name, data: method ? inflateRawSync(raw) : raw });
      at += 46 + length + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    }
    return entries;
  } catch {
    return null;
  }
}

/** The problems inside a demo's download zip: each entry's name and text, like a tracked file's. */
function zipProblems(file, buffer) {
  const entries = zipEntries(buffer);
  if (!entries) return [`${file}: unreadable zip; the banned-terms check must be able to read every demo download`];
  const out = [];
  for (const { name, data } of entries) {
    for (const id of new Set(hitsInPath(name)))
      out.push(`${file}!${name}: banned term ${id} in the file or folder name; rename it and rebuild the zip`);
    for (const line of machinePathLines(data))
      out.push(`${file}!${name}:${line}: absolute machine path; fix the source and rebuild the zip`);
    for (const { line, id } of scan(data))
      out.push(`${file}!${name}:${line}: banned term ${id}; remove it from the source and rebuild the zip`);
  }
  return out;
}

const allowed = (file) => LIST.allow.some((a) => a.path === file) || file === 'scripts/banned-terms.json';

const tracked = () =>
  execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter(Boolean);

/**
 * Reads one file for the scan. A binary file (a NUL in its first HEAD bytes) is read no further than that head unless
 * `whole` (a PDF or a demo zip, whose contents are scanned): scan() and machinePathLines() find nothing in a binary
 * buffer whatever follows its head.
 */
export async function readForScan(path, whole) {
  const handle = await open(path, 'r');
  try {
    work.filesRead++;
    const head = Buffer.allocUnsafe(HEAD);
    const { bytesRead } = await handle.read(head, 0, HEAD, 0);
    work.bytesRead += bytesRead;
    // A short read of a local file is its end.
    if (bytesRead < HEAD || (!whole && head.includes(0))) return head.subarray(0, bytesRead);
    const data = Buffer.allocUnsafe(Math.max((await handle.stat()).size, HEAD));
    head.copy(data);
    let at = HEAD;
    while (at < data.length) {
      const { bytesRead: n } = await handle.read(data, at, data.length - at, at);
      if (!n) break;
      at += n;
    }
    work.bytesRead += at - HEAD;
    return data.subarray(0, at);
  } finally {
    await handle.close();
  }
}

// On Windows each open of a file costs about 1.5 ms of on-access scanning, so 33,500 opens one after another took 50 s
// of a quiet run and past the 5-minute cap on a loaded one (KB-BT2). The reads overlap; findings keep the file order.
const READS_IN_FLIGHT = 16;

/**
 * Scans `files` (every tracked file by default), read through `read(path, whole)` (sync or async); resolves to
 * `path:line: banned term <id>` messages in file order. With `named`, a file that does not exist is a problem; in a
 * full scan a tracked file deleted in the working tree is skipped.
 */
export async function scanRepo(read = readForScan, files = tracked(), named = false) {
  const results = new Array(files.length);
  let next = 0,
    inFlight = 0;
  const lane = async () => {
    while (next < files.length) {
      const i = next++;
      work.maxInFlight = Math.max(work.maxInFlight, ++inFlight);
      try {
        results[i] = await scanFile(read, files[i], named);
      } finally {
        inFlight--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_IN_FLIGHT, files.length) }, lane));
  return results.flat();
}

async function scanFile(read, file, named) {
  const out = [];
  for (const id of new Set(hitsInPath(file)))
    out.push(`${file}: banned term ${id} in the file or folder name; rename or remove it`);
  const termsAllowed = allowed(file),
    pathsAllowed = machinePathAllowed(file);
  if (termsAllowed && pathsAllowed) return out;
  const zip = file.startsWith('demos/') && file.endsWith('.zip'),
    pdf = file.endsWith('.pdf');
  let data;
  try {
    data = await read(resolve(root, file), zip || pdf);
  } catch (error) {
    // A tracked file deleted in the working tree has nothing to scan. Any other read failure (a file another process
    // holds open mid-write, EBUSY or EPERM on Windows) would skip a file unscanned, so it fails, naming the reason.
    if (error?.code === 'ENOENT' && !named) return out;
    if (error?.code === 'ENOENT') {
      out.push(`${file}: no such file; a file named on the command line must exist, fix the path`);
      return out;
    }
    out.push(`${file}: could not be read (${error?.code ?? error}); rerun once the process writing it has finished`);
    return out;
  }
  if (zip) {
    if (!termsAllowed) out.push(...zipProblems(file, data));
    return out;
  }
  if (pdf) {
    if (termsAllowed) return out;
    const text = pdfText(data);
    if (text === null) out.push(`${file}: no readable text; the banned-terms check must be able to read every PDF`);
    else
      for (const { id } of scan(Buffer.from(text)))
        out.push(`${file}: banned term ${id} in the printed text; remove it from the page it is printed from`);
    return out;
  }
  if (binary(data)) return out;
  // Decoded once for both scans (each used to decode it again).
  work.bytesDecoded += data.length;
  const text = data.toString('utf8');
  if (!pathsAllowed)
    for (const line of machinePathTextLines(text))
      out.push(
        `${file}:${line}: absolute machine path; name a sibling checkout as ../name, a tool cache by its environment variable (see scripts/machine-paths.mjs)`,
      );
  if (termsAllowed) return out;
  for (const { line, id } of scanText(text))
    out.push(`${file}:${line}: banned term ${id}; remove it from this public file (see scripts/banned-terms.json)`);
  return out;
}

/**
 * Runs the check and returns its exit code. Every failure names its reason on both streams (KB-BT1: a gate once saw
 * exit 1 and nothing else): the problems on stderr with a summary line on stdout and stderr, or the error that stopped
 * the scan (git ls-files failing on a locked index, say). The exit code is set, never `process.exit`, so nothing
 * written is cut off.
 */
export async function main({ scanAll = scanRepo, log = console.log, error = console.error } = {}) {
  let problems;
  try {
    problems = await scanAll();
  } catch (failure) {
    const reason = `check:banned-terms could not finish the scan: ${failure?.stack ?? failure}`;
    error(reason);
    log(reason.split('\n')[0]);
    return 1;
  }
  if (problems.length) {
    const summary = `check:banned-terms: ${problems.length} problem(s) in tracked files`;
    error(`${problems.join('\n')}\n${summary}`);
    log(`${summary}; the list is on stderr`);
    return 1;
  }
  log('banned terms: none in tracked files');
  return 0;
}

/** Files that differ from origin/main (committed, staged, edited, or new and untracked), skipping deleted ones. */
export function changedFiles(git = (args) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28 }).toString()) {
  const names = (args) => git(args).split('\0').filter(Boolean);
  return [
    ...new Set([
      ...names(['diff', '--name-only', '-z', '--diff-filter=d', 'origin/main']),
      ...names(['ls-files', '-z', '--others', '--exclude-standard']),
    ]),
  ];
}

/** The files the command line selects: `--files a b` (every argument after it), `--changed`, or undefined for all tracked files. */
export function selectFiles(args, changed = changedFiles) {
  const i = args.indexOf('--files');
  if (i >= 0 && i === args.length - 1) throw new Error('--files needs at least one path');
  if (i < 0 && !args.includes('--changed')) return undefined;
  const named = i < 0 ? [] : args.slice(i + 1);
  return [...new Set([...named, ...(args.includes('--changed') ? changed() : [])])];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let files, usage;
  try {
    files = selectFiles(process.argv.slice(2));
  } catch (failure) {
    usage = failure;
  }
  // A usage error ends with code 2 by the event loop, as every check does (KB-OWN-EXIT2).
  if (usage) {
    console.error(`check:banned-terms: ${usage.message}`);
    process.exitCode = 2;
  } else process.exitCode = await main({ scanAll: () => scanRepo(undefined, files, files !== undefined) });
}
