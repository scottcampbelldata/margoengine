#!/usr/bin/env node
// Queues a finished file for the NAS from a job (tools/nas, "Margo copy to NAS"): a hard link to it in the outbox under
// the NAS folder it belongs in (a copy when the outbox is on another drive); the copy task copies it, checks its size
// and SHA-256, logs OK and removes the link, and the original stays put. The same as tools/nas/send-to-nas.ps1, in Node,
// so a render job's last step can queue its own output.
//   node tools/shot/outbox.mjs <file> <NAS folder, relative to the NAS root> [--outbox C:\MargoRenders\outbox]
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

/** The default outbox on the render machine. */
export const OUTBOX = 'C:\\MargoRenders\\outbox';

/** Queues `file` for `nasFolder` (relative, no `..`); resolves the outbox path it made. */
export function sendToNas(file, nasFolder, { outbox = OUTBOX } = {}) {
  const folder = nasFolder.replace(/^[\\/]+|[\\/]+$/g, '');
  if (!folder || folder.split(/[\\/]/).includes('..') || /^[A-Za-z]:/.test(folder))
    throw new RangeError(`the NAS folder must be relative to the NAS root, not ${nasFolder}`);
  const source = resolve(file);
  if (!existsSync(source)) throw new Error(`no file at ${source}`);
  const dir = join(outbox, folder),
    link = join(dir, basename(source));
  mkdirSync(dir, { recursive: true });
  rmSync(link, { force: true });
  try {
    linkSync(source, link);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    copyFileSync(source, link); // another drive: a real copy
  }
  return link;
}

if (import.meta.main) {
  const args = process.argv.slice(2),
    at = args.indexOf('--outbox'),
    outbox = at >= 0 ? args.splice(at, 2)[1] : OUTBOX;
  if (args.length !== 2) {
    console.error('usage: node tools/shot/outbox.mjs <file> <NAS folder> [--outbox <dir>]');
    process.exit(2);
  }
  console.log(`queued ${basename(args[0])} -> ${args[1]} (${sendToNas(args[0], args[1], { outbox })})`);
}
