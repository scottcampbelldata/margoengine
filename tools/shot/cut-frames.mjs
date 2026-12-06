// An edit's arithmetic in whole frames: a cut is compiled in integer frames end to end (slots, pieces, cards, chapter
// totals) and only written as seconds, `frames / fps`, so every shot and span is a whole number of frames as the shot
// tool requires (shot-file.mjs: seconds x fps within 1e-6 of a whole number). Rounding each piece to the millisecond
// instead let a chapter total drift off the frame grid (Last Train full-6: 115.167 s, 2,764.008 frames at 24 fps).

/** Seconds as the nearest whole number of frames at `fps`. */
export const toFrames = (seconds, fps) => Math.round(seconds * fps);

/**
 * `frames` split by `weights` into whole frames: each its share rounded down, the last taking what is left, so the
 * parts sum to `frames` exactly.
 * @throws RangeError for frames that are not a whole number from 0, or weights that are not positive.
 */
export function splitFrames(frames, weights) {
  if (!Number.isInteger(frames) || frames < 0)
    throw new RangeError(`splitFrames needs whole frames from 0, not ${frames}`);
  if (!weights.length || !weights.every((w) => w > 0))
    throw new RangeError('splitFrames needs at least one positive weight');
  const total = weights.reduce((a, b) => a + b, 0),
    parts = weights.map((w) => Math.floor((frames * w) / total));
  parts[parts.length - 1] = frames - parts.slice(0, -1).reduce((a, b) => a + b, 0);
  return parts;
}

/** Every value of `seconds` (named by `label`) that is not a whole number of frames at `fps`, one line each. */
export function frameFaults(seconds, fps, label = (i) => `#${i}`) {
  return seconds.flatMap((s, i) =>
    Math.abs(s * fps - Math.round(s * fps)) > 1e-6 ? [`${label(i)}: ${s} s is ${s * fps} frames at ${fps} fps`] : [],
  );
}
