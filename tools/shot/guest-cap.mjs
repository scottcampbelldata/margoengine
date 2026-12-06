// The guest cap: an edit's explainer and graphic spans may run at most 300 s (Scott, 2026-12-05).
import { editSpanSeconds } from './edit-clock.mjs';

/**
 * Seconds of an edit's picture that are not the film itself: spans marked `explainer` or `graphic` (editFile marks them).
 * A span with a `placeholder` counts by its own length, as it plays.
 */
export function guestSeconds(edit) {
  let seconds = 0;
  for (const span of edit.picture)
    if (span.explainer !== undefined || span.graphic) seconds += editSpanSeconds(span, edit.fps);
  return seconds;
}

/**
 * Fails an edit whose explainer and graphic spans run longer than `max` seconds (default 300): the rest of a cut must be
 * the film's own footage. Fails closed: a `max` that is not a positive number, or an edit that cannot be measured, throws.
 * @throws RangeError with the total and the cap.
 */
export function checkGuestSeconds(edit, max = 300) {
  if (typeof max !== 'number' || !(max > 0) || !Number.isFinite(max))
    throw new RangeError('Invalid guest-seconds cap; pass a positive number of seconds');
  const total = guestSeconds(edit);
  if (!(total <= max))
    throw new RangeError(
      `Explainers and graphics run ${total.toFixed(1)} s, over the ${max} s cap; cut them back or raise --max-guest-seconds on purpose`,
    );
  return total;
}
