// The rail bake cache key (tools/shot/rail-bake.mjs), browser-safe: a film page computes the key of the bake it reads
// from /film-cache/rail/<key>.railbake with the same function the bake job wrote it under. Web Crypto's SHA-256
// (`crypto.subtle.digest`, W3C Web Cryptography API; FIPS 180-4), present in browsers and in Node 20+ as globalThis.crypto.

/**
 * The cache key: SHA-256 (first 32 hex digits) of the track's content key, the spec and schedule as JSON and the
 * engine commit, as UTF-8. Resolves the key.
 * @throws TypeError (rejects) for a part that is missing, or with no Web Crypto.
 */
export async function railBakeKey({ track, spec, schedule, commit }) {
  if (typeof track?.key !== 'string') throw new TypeError('railBakeKey needs the RailTrack (its content key)');
  if (spec === undefined || schedule === undefined)
    throw new TypeError('railBakeKey needs the consist spec and the schedule');
  if (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(commit))
    throw new TypeError('railBakeKey needs the engine commit (hex)');
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new TypeError('railBakeKey needs Web Crypto (crypto.subtle), a secure context in a browser');
  const digest = new Uint8Array(
    await subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([track.key, spec, schedule, commit]))),
  );
  return Array.from(digest.subarray(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}
