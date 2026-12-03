import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyFootageRecord } from './capture-record.mjs';
import { checkPictureHold } from './picture-hold.mjs';

export async function footageDigest(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}
/** Verify the authenticated encoded bytes even after a render worker has cleared its scratch directory. */
export async function verifiedDelivery(file) {
  checkPictureHold(file);
  const record = JSON.parse(readFileSync(file + '.inputs.json', 'utf8'));
  if (record.solverCoverageVersion !== 1) throw Error('Missing current solver coverage in footage record: ' + file);
  verifyFootageRecord(record);
  const entries = record.pictureSources?.entries;
  if (!Array.isArray(entries) || !entries.length || entries.includes('tools/shot/colour.mjs'))
    throw Error('A codec calibration or unknown source cannot be delivered as film footage');
  for (const source of record.pictureSources?.entries ?? [])
    checkPictureHold(resolve(import.meta.dirname, '../..', source));
  if ((await footageDigest(file)) !== record.footageSha256)
    throw Error('Footage does not match its render source record: ' + file);
  return record;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3) throw Error('Expected one rendered movie path');
  await verifiedDelivery(process.argv[2]);
}
