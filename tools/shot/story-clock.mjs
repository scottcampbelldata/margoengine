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
        faults.push(
          `span ${i} (${camera}): starts at ${from}, before ${floor} where span ${last} (${lastCamera}) ${mark.overlap ? 'started' : 'ended'}`,
        );
    }
    last = i;
  }
  return faults;
}

/**
 * Where a cut stands `local` seconds into its playback: the story time, the span's named camera (or null) and seconds
 * into the span. Past the end it holds the last span's end. With no cut (`null`) the story clock is the playback clock.
 * @param {ReadonlyArray<readonly [number, number, (string | null)?, object?]> | null} spans
 * @param {number} local
 * @returns {{ time: number, camera: string | null, u: number }}
 */
export function spanAt(spans, local) {
  if (!spans) return { time: local, camera: null, u: local };
  let t = local;
  for (const [a, b, camera = null] of spans) {
    if (t < b - a) return { time: a + t, camera, u: t };
    t -= b - a;
  }
  const [a, b, camera = null] = spans.at(-1);
  return { time: b, camera, u: b - a };
}

/** A cut's playback seconds: its spans end to end. */
export const cutSeconds = (spans) => spans.reduce((sum, [a, b]) => sum + b - a, 0);

/**
 * A footage file's story spans and cards (in footage seconds), or null when the name is not the production's (a
 * graphic, say). `film`: `{ prefix, cuts, cards, library }`, the production's cuts by name (`{ name: spans }`), their
 * cards (`{ name: [{ from, to, ... }] }`) and its shot library (`[{ name, from, to }]`, in story order). The footage
 * name is the prefix and then: a cut's name; a name whose numbered cuts (`<name>-0`, `<name>-1`, ...) play in order
 * as one film; a library shot's name; or nothing, the whole story from 0 to the library's last shot.
 */
export function footageSpans(name, { prefix = '', cuts = {}, cards = {}, library = [] }) {
  const id = name.startsWith(prefix) ? name.slice(prefix.length).replace(/^-/, '') : null;
  if (id === null) return null;
  if (Object.hasOwn(cuts, id)) return { spans: cuts[id], cards: cards[id] ?? [] };
  const chapters = Object.keys(cuts)
    .filter((key) => key.startsWith(`${id}-`) && /^\d+$/.test(key.slice(id.length + 1)))
    .sort((a, b) => a.slice(id.length + 1) - b.slice(id.length + 1));
  if (chapters.length) {
    let offset = 0;
    const list = [];
    for (const key of chapters) {
      for (const card of cards[key] ?? []) list.push({ ...card, from: card.from + offset, to: card.to + offset });
      offset += cutSeconds(cuts[key]);
    }
    return { spans: chapters.flatMap((key) => cuts[key]), cards: list };
  }
  const shot = library.find((s) => s.name === id);
  if (shot) return { spans: [[shot.from, shot.to]], cards: [] };
  return id === '' && library.length ? { spans: [[0, library.at(-1).to]], cards: [] } : null;
}

/**
 * An edit (tools/shot/film.mjs `parseEdit`: `{ seconds, picture: [{ footage, from, to }] }`) as segments of the story:
 * each piece of the production's footage split at its cut's spans (`kind: 'film'`, with `story` time, `camera` and
 * `u`, seconds into the span), any other footage one `kind: 'graphic'` segment. `at` and `length` are edit seconds.
 * @throws RangeError when the pieces do not add up to the edit's seconds.
 */
export function editSegments(edit, film) {
  const out = [];
  let at = 0;
  for (const piece of edit.picture) {
    const spans = footageSpans(piece.footage, film)?.spans;
    if (!spans) {
      out.push({ at, length: piece.to - piece.from, kind: 'graphic', footage: piece.footage, from: piece.from });
      at += piece.to - piece.from;
      continue;
    }
    // Walk the cut's spans in footage time, keeping the parts inside [from, to].
    let local = 0;
    for (const [a, b, camera = null] of spans) {
      const from = Math.max(piece.from, local),
        to = Math.min(piece.to, local + b - a);
      if (to > from)
        out.push({
          at: at + from - piece.from,
          length: to - from,
          kind: 'film',
          footage: piece.footage,
          story: a + from - local,
          camera,
          u: from - local,
        });
      local += b - a;
    }
    at += piece.to - piece.from;
  }
  if (Math.abs(at - edit.seconds) > 1e-6)
    throw new RangeError(`The edit's pieces run ${at} s, it says ${edit.seconds} s`);
  return out;
}

/** An edit's cards in edit seconds: the edit's own `cards`, else each piece's footage cards moved into the edit. */
export function editCards(edit, film) {
  if (edit.cards) return edit.cards;
  const cards = [];
  let at = 0;
  for (const piece of edit.picture) {
    for (const card of footageSpans(piece.footage, film)?.cards ?? [])
      if (card.to > piece.from && card.from < piece.to)
        cards.push({
          ...card,
          from: at + Math.max(card.from, piece.from) - piece.from,
          to: at + Math.min(card.to, piece.to) - piece.from,
        });
    at += piece.to - piece.from;
  }
  return cards;
}
