/** Derive a short capture around an authored moment. The source scene keeps its original clock and pre-roll. */
export function productionProof(input, { at, seconds = 1 } = {}) {
  const file = structuredClone(input);
  const shot = file?.shot;
  const fps = shot?.fps;
  if (!shot || !Number.isSafeInteger(fps) || fps < 1 || !(Number.isFinite(shot.seconds) && shot.seconds > 0))
    throw new TypeError('A production proof needs the source shot frame rate and running time');
  const sourceFrames = Math.round(shot.seconds * fps);
  if (sourceFrames < 3 || !Number.isFinite(seconds) || seconds <= 0)
    throw new RangeError('A production proof needs at least three source frames and a positive window');
  const centre = at ?? shot.seconds / 2;
  if (!Number.isFinite(centre) || centre < 0 || centre >= shot.seconds)
    throw new RangeError('The proof moment must be inside the source shot');
  const count = Math.min(sourceFrames, Math.max(3, Math.round(seconds * fps)));
  const first = Math.max(0, Math.min(sourceFrames - count, Math.round(centre * fps) - Math.floor(count / 2)));
  const absolute = (shot.from ?? 0) + first / fps;
  shot.id += '-proof';
  shot.from = absolute;
  shot.seconds = count / fps;
  shot.probes = { before: 0, during: Math.floor(count / 2) / fps, after: (count - 1) / fps };
  // The source's named probe bounds and comparison frame requests belong to its full cut.
  delete shot.probeLookBounds;
  delete shot.probePool;
  return { file, first, count };
}