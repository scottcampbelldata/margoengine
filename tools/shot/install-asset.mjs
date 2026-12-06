#!/usr/bin/env node
// Installs a finished asset file into an asset library folder on the render machine and, with --nas, queues the same
// file for the NAS library (tools/nas copy task: size and SHA-256 checked there). The local copy is written under a
// hidden name, renamed into place and its SHA-256 compared with the source's; a mismatch removes it and fails.
//   node tools/shot/install-asset.mjs <file>... <folder in the library> [--library <dir>] [--nas <NAS library folder>]
// Several files (an asset folder's asset.json, part.json and .glb) go into the one folder together; every file is checked
// to exist before any is copied, so a missing one installs nothing.
// Prints `<sha256>  <installed path>` per file. Exits 1 when a copy does not match, 2 when it cannot run.
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { sendToNas } from './outbox.mjs';
import { assetLibraryRoot } from '../../vite.config.mjs';

/** SHA-256 of a file, hex, streamed. */
export function sha256File(file) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (b) => hash.update(b))
      .on('error', fail)
      .on('end', () => done(hash.digest('hex')));
  });
}

/**
 * Copies `file` to `<library>/<folder>/<its name>` and checks the copy's SHA-256. With `nas` (a folder relative to the
 * NAS root) the source is also queued for the NAS (tools/shot/outbox.mjs). Resolves `{ path, sha256, queued? }`.
 * @throws Error for a missing file, a folder that leaves the library or a copy whose SHA-256 differs.
 */
export async function installAsset(file, folder, { library = assetLibraryRoot(), nas, outbox } = {}) {
  const source = resolve(file);
  if (!existsSync(source)) throw new Error(`no file at ${source}`);
  if (!folder || folder.split(/[\\/]/).includes('..') || /^[A-Za-z]:|^[\\/]/.test(folder))
    throw new RangeError(`the folder must be inside the library, not ${folder}`);
  const dir = join(library, folder),
    path = join(dir, basename(source)),
    hidden = join(dir, `.${basename(source)}.installing`);
  mkdirSync(dir, { recursive: true });
  const want = await sha256File(source);
  copyFileSync(source, hidden);
  const got = await sha256File(hidden);
  if (got !== want) {
    rmSync(hidden, { force: true });
    throw new Error(`the copy of ${source} has SHA-256 ${got}, not ${want}`);
  }
  renameSync(hidden, path);
  return { path, sha256: want, ...(nas ? { queued: sendToNas(source, nas, outbox ? { outbox } : {}) } : {}) };
}

/**
 * Installs every one of `files` into the same library folder ({@link installAsset} each), after checking that all of
 * them exist, so a missing file installs none. Resolves their results in order.
 * @throws Error naming the first missing file, before anything is copied.
 */
export async function installAssets(files, folder, options = {}) {
  if (!Array.isArray(files) || !files.length) throw new Error('no file at (none given)');
  for (const file of files) if (!existsSync(resolve(file))) throw new Error(`no file at ${resolve(file)}`);
  const done = [];
  for (const file of files) done.push(await installAsset(file, folder, options));
  return done;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : undefined;
  };
  const library = option('--library') ?? assetLibraryRoot(),
    nas = option('--nas');
  const folder = args.length > 1 ? args.pop() : undefined,
    files = args;
  if (!files.length || !folder) {
    console.error(
      'usage: node tools/shot/install-asset.mjs <file>... <folder in the library> [--library <dir>] [--nas <NAS folder>]',
    );
    process.exit(2);
  }
  try {
    for (const { path, sha256, queued } of await installAssets(files, folder, { library, nas }))
      console.log(`${sha256}  ${path}${queued ? `\nqueued for the NAS: ${queued}` : ''}`);
  } catch (error) {
    console.error('install-asset: ' + error.message);
    process.exitCode = error instanceof RangeError || /no file at/.test(error.message) ? 2 : 1;
  }
}
