// Authenticate records kept outside the renderer. The render account and its engine checkout are trusted.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, mkdtempSync, linkSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const accountStore = join(homedir(), '.margo', 'capture');
let policy;
function contactPolicy() {
  if (!policy) {
    const hash = createHash('sha256');
    for (const name of [
      'package-picture.mjs',
      'film-contact-source.mjs',
      'physical-frame.mjs',
      'capture-record.mjs',
      '../../packages/shared/scene-contacts.js',
      '../../packages/shared/contact-witness.js',
      '../../packages/shared/posed-overlap.js',
      '../../packages/gltf/src/collision-surfaces.ts',
      '../../packages/physics/src/kernel.ts',
      '../../packages/physics/src/wasm.ts',
      '../../packages/physics/src/wasm-scalar.ts',
      '../../packages/physics/src/wasm-threads.ts',
    ]) {
      hash.update(name).update(readFileSync(new URL(name, import.meta.url)));
    }
    policy = hash.digest('hex');
  }
  return policy;
}
function accountKey(store, create) {
  const file = join(store, 'v1.key');
  function read() {
    const key = readFileSync(file);
    if (key.length !== 32) throw Error('Invalid render account key');
    return key;
  }
  try {
    return read();
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error;
  }
  mkdirSync(store, { mode: 0o700, recursive: true });
  const tmp = mkdtempSync(join(store, '.new-')),
    path = join(tmp, 'key');
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
    try {
      linkSync(path, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return read();
  } finally {
    try {
      unlinkSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    rmdirSync(tmp);
  }
}
export function captureAuthority(store = accountStore) {
  let key;
  const mac = (kind, value, create) =>
    createHmac('sha256', (key ??= accountKey(store, create)))
      .update(JSON.stringify([1, contactPolicy(), kind, value]))
      .digest();
  return {
    seal(kind, value) {
      return mac(kind, value, true).toString('hex');
    },
    verify(kind, value, signature) {
      if (
        !/^[0-9a-f]{64}$/.test(signature ?? '') ||
        !timingSafeEqual(Buffer.from(signature, 'hex'), mac(kind, value, false))
      )
        throw Error('Missing or invalid render account evidence for ' + kind);
    },
  };
}
export function frameSourceDigest(sources) {
  return createHash('sha256').update(JSON.stringify(sources)).digest('hex');
}
/** Solver coverage of a frame: physical surfaces checked, or 0 only for a frame of a graphics-only shot. */
const covered = (frame) =>
  Number.isSafeInteger(frame.physicalSurfaces) &&
  (frame.physicalSurfaces >= 1 || (frame.physicalSurfaces === 0 && frame.graphicsOnly === true));
/** What a frame's signature covers: a graphics-only frame also seals that declaration. */
const sealed = (source, index, frame) =>
  frame.graphicsOnly === true
    ? [source, index, frame.sha256, frame.physicalSurfaces, 'graphics-only']
    : [source, index, frame.sha256, frame.physicalSurfaces];
export function frameEvidence(authority, source, frame) {
  if (!covered(frame)) throw Error('Missing solver coverage at capture');
  return {
    source,
    index: frame.index,
    signature: authority.seal('frame', sealed(source, frame.index, frame)),
  };
}
export function verifyFrameEvidence(authority, allowed, frame) {
  const proof = frame.capture;
  if (
    !proof ||
    !allowed.has(proof.source) ||
    !Number.isSafeInteger(proof.index) ||
    proof.index < 0 ||
    !covered(frame)
  )
    throw Error('Missing solver capture evidence for ' + frame.file);
  authority.verify('frame', sealed(proof.source, proof.index, frame), proof.signature);
}
export function sealFootage(record) {
  return { ...record, signature: captureAuthority().seal('footage', record) };
}
export function verifyFootageRecord(value) {
  const { signature, ...record } = value;
  captureAuthority().verify('footage', record, signature);
}
