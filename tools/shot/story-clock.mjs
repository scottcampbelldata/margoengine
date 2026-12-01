// A cut's story clock: the spans of a scene's story time an edit plays back to back, `[from, to, camera?, mark?]`.
// Within one sequence the story only moves on: each span starts where the one before it ended or later, so no moment
// of the action is shown twice from two cameras and nothing replays (Scott, 2026-12-01, on preview-02's cold open:
// "jumps all over and seems to be on a loop"). The edit's continuity rule, the match on action: K. Reisz and G. Millar,
// "The Technique of Film Editing", Focal Press, 1953 (2nd ed. 1968), ch. 13 "Smoothness"; W. Murch, "In the Blink of
// an Eye", Silman-James, 2001, on the rule of six (story before rhythm). A span that steps back on purpose carries a
// mark `{ flashback: true }`; one that repeats the end of the last (an action overlap) carries `{ overlap: true }`.
// A span that shows no moment of the story (`{ timeless: true }`: a peak, an empty viaduct, the subject away) or stands
// in for footage still to come (`{ placeholder: true }`: an explainer's place-holding shot) is passed over: the next
// span is held to the last one that showed the story.

const EPSILON = 1e-6;

/**
 * Every place a cut's story clock runs backwards: one line each, `span i (camera): starts at a, before b where span
 * i-1 (camera) ended`. Empty when the story only moves on. A span marked `flashback` may start anywhere; one marked
 * `overlap` may start before the last one ended, but not before it started.
 * @param {ReadonlyArray<readonly [number, number, string?, { flashback?: boolean, overlap?: boolean }?]>} spans
 * @returns {string[]}
 * @throws TypeError for a span whose `to` is not after its `from`.
 */
export function storyClockFaults(spans) {
  const faults = [];
  spans.forEach(([from, to], i) => {
    if (!(Number.isFinite(from) && Number.isFinite(to) && to > from))
      throw new TypeError(`span ${i} must run from a story time to a later one (${from} to ${to})`);
  });
  let last = -1;
  for (let i = 0; i < spans.length; i++) {
    const [from, , camera = 'story', mark = {}] = spans[i];
    if (mark.timeless || mark.placeholder) continue;
    if (last >= 0 && !mark.flashback) {
      const [lastFrom, lastTo, lastCamera = 'story'] = spans[last],
        floor = mark.overlap ? lastFrom : lastTo;
      if (from < floor - EPSILON)
        faults.push(`span ${i} (${camera}): starts at ${from}, before ${floor} where span ${last} (${lastCamera}) ${mark.overlap ? 'started' : 'ended'}`);
    }
    last = i;
  }
  return faults;
}
