import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Run the exact private entry approved on this workstation, inside the queue's engine snapshot. */
export async function runPrivateProduction(
  name,
  digest,
  { records = join(homedir(), '.margo', 'productions'), snapshot = resolve(import.meta.dirname, '../..') } = {},
) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name ?? '') || !/^[0-9a-f]{64}$/.test(digest ?? ''))
    throw new Error('Expected a production name and a lowercase SHA-256 digest');
  const record = JSON.parse(await readFile(join(records, name + '.json'), 'utf8'));
  if (record.sha256 !== digest || !isAbsolute(record.entry)) throw new Error('Unapproved production entry');
  const bytes = await readFile(record.entry);
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Production entry changed');
  const entry = await import('data:text/javascript;base64,' + bytes.toString('base64'));
  if (typeof entry.run !== 'function') throw new Error('Production entry must export run');
  return entry.run({ directory: dirname(record.entry), snapshot });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw new Error('Usage: private-production.mjs <name> <sha256>');
  await runPrivateProduction(process.argv[2], process.argv[3]);
}
