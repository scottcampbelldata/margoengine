// The bytes of a PNG the shot page encoded, as the tool writes them. Firefox's canvas.toBlob adds a `deBG` chunk of
// eight bytes that differ from one encode to the next, so two renders of the same pixels were two different files and a
// still was not the bytes of the full render's probe (KB-FF-PNGDEBG1). It is a private ancillary chunk (PNG, third
// edition, section 5.4: a decoder may ignore it), so it is left out; every other chunk is kept as it came.
/**
 * The PNG in `base64` (or already bytes, as the page sends a frame to the dev server) as bytes, without any `deBG`
 * chunk. Bytes that are no PNG are returned as they are.
 */
export function pngBytes(base64) {
  const png = typeof base64 === 'string' ? Buffer.from(base64, 'base64') : base64;
  if (png.length < 8 || png.toString('latin1', 1, 4) !== 'PNG') return png;
  const kept = [png.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= png.length) {
    const end = at + 12 + png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) !== 'deBG') kept.push(png.subarray(at, end));
    at = end;
  }
  if (at < png.length) kept.push(png.subarray(at));
  return Buffer.concat(kept);
}
