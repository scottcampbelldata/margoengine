import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** A production can place this file at its root to stop picture work before opening the render host. */
export const PICTURE_HOLD = 'picture-hold.json';
export const REJECTED_PICTURE_SOURCES = 'rejected-picture-sources.json';

function jsonIfPresent(file) {
  let body;
  try {
    body = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  return JSON.parse(body);
}

export function checkPictureHold(entry, { source = false } = {}) {
  const path = resolve(entry);
  let directory = dirname(path);
  let digest;
  for (;;) {
    const file = join(directory, PICTURE_HOLD);
    const hold = jsonIfPresent(file);
    if (hold !== undefined) {
      if (hold?.version !== 1 || typeof hold.reason !== 'string' || !hold.reason.trim())
        throw new Error('Invalid picture hold: ' + file);
      throw new Error('Picture render blocked: ' + hold.reason + ' (' + file + ')');
    }
    if (source) {
      const list = join(directory, REJECTED_PICTURE_SOURCES);
      const rejected = jsonIfPresent(list);
      if (rejected !== undefined) {
        if (
          rejected?.version !== 1 ||
          !Array.isArray(rejected.sha256) ||
          !rejected.sha256.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
        )
          throw new Error('Invalid rejected picture source list: ' + list);
        digest ??= createHash('sha256').update(readFileSync(path)).digest('hex');
        if (rejected.sha256.includes(digest)) throw new Error('Rejected picture source: ' + path + ' (' + list + ')');
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}
