// An edit compiled from narration and shot lists: each chapter's paragraphs in their slots (a voice and its breath),
// their pieces (film spans of a story clock, graphics and explainers' footage) sharing each slot by weight, cards
// over film, in whole frames end to end (cut-frames.mjs), each chapter's story clock only moving on (story-clock.mjs).
// A production gives its chapters, how to read a piece, the windows of story time its cameras may use and its footage
// names; it gets back the chapters' film spans, the pieces in order, the narration's times and the cards.
import { splitFrames, toFrames } from './cut-frames.mjs';

/**
 * Compiles a cut. `plan`: `chapters` ([{ name, lead?, rows: [[cue, pieces, cards?] | ['tail', seconds, pieces]] }]),
 * `fps`, `slotOf(cue)` (a paragraph's seconds), `lead` (the voice's start into its slot), `cardLead` (a chapter card's
 * own shot), `parse(text)` (a piece: `{kind: 'film', camera, window, weight}`, `{kind: 'graphic', graphic, at, weight}`
 * or `{kind: 'explainer', explainer, at, placeholder, weight}`), `windowOf(spec)` (`{name, key, range}`: the story
 * window a camera uses), `timeless(name)` (a window with no story in it), `isStory(camera)` (the story's own camera,
 * no camera in its span), `footageId(piece)` (a graphic's or explainer's footage), `footage` (the film's own footage
 * name) and `shot(k)` (a chapter shot's name). Each chapter's story only moves on: a piece starts where the chapter's
 * story stands, or later where its window opens, and after its camera's own last use of the window.
 * @throws TypeError for a plan without its functions; RangeError when a camera has no story time left in its window.
 */
export function compileCut(plan) {
  const {
    chapters: CHAPTERS,
    fps = 24,
    slotOf,
    lead: LEAD = 0,
    cardLead: CARD_LEAD = 5,
    parse,
    windowOf,
    timeless: isTimeless = () => false,
    isStory = () => false,
    footageId,
    footage = 'film',
    shot = (k) => `chapter-${k}`,
  } = plan;
  if (
    !Array.isArray(CHAPTERS) ||
    typeof slotOf !== 'function' ||
    typeof parse !== 'function' ||
    typeof windowOf !== 'function' ||
    typeof footageId !== 'function'
  )
    throw new TypeError('compileCut needs chapters, slotOf, parse, windowOf and footageId');
  // Integer frames end to end (tools/shot/cut-frames.mjs); seconds are written as frames / fps.
  const F = (seconds) => toFrames(seconds, fps),
    S = (frames) => frames / fps;
  const cursors = new Map(),
    footageEnd = new Map();
  // Each chapter's story only moves on (tools/shot/story-clock.mjs): a piece starts where the chapter's story stands, or
  // later where its window opens, and after its camera's own last use of the window, so no moment is shown twice. A
  // shot of the free window shows no story (the train is hidden there) and is marked timeless; an explainer's
  // placeholder outside the story's window takes its camera's next unused seconds, marked a placeholder (its footage
  // replaces it).
  let story = -Infinity;
  const take = (spec, frames, placeholder) => {
    const { name, key, range } = windowOf(spec),
      own = cursors.get(key) ?? F(range[0]),
      end = F(range[1]),
      forward = Math.max(own, story),
      timeless = isTimeless(name),
      // A placeholder joins the story only where the story already stands in its window (no jump ahead for it).
      fits = !timeless && forward + frames <= end && !(placeholder && F(range[0]) > story),
      from = fits ? forward : own;
    if (from + frames > end || (!fits && !timeless && !placeholder))
      throw new RangeError(
        `${spec.camera} has no ${S(frames).toFixed(2)} s left in its window ${range.join('-')} after story ${S(story).toFixed(2)} s`,
      );
    cursors.set(key, from + frames);
    if (fits) story = from + frames;
    const span = isStory(spec.camera) ? [S(from), S(from + frames)] : [S(from), S(from + frames), spec.camera];
    if (timeless) span.push({ timeless: true });
    else if (!fits) span.push({ placeholder: true });
    return span;
  };
  const chapters = [],
    pieces = [],
    narration = [],
    filmCards = [];
  // `clock` is the slots' exact seconds; each slot ends on the frame nearest its exact end, so rounding never adds up.
  let time = 0,
    film = 0,
    clock = 0;
  CHAPTERS.forEach((chapter, k) => {
    const spans = [],
      cards = [],
      start = film,
      opened = time;
    story = -Infinity;
    const place = (piece, frames, cue) => {
      const entry = { cue, kind: piece.kind, from: S(time), to: S(time + frames), frames: [time, time + frames] };
      time += frames;
      // A graphic or explainer from its '@' second, or with '@+' on from where its last piece ended.
      const id = piece.kind === 'film' ? null : footageId(piece);
      const at = piece.kind === 'film' ? null : piece.at !== null ? F(piece.at) : (footageEnd.get(id) ?? 0);
      if (piece.kind !== 'film') footageEnd.set(id, at + frames);
      if (piece.kind === 'graphic') Object.assign(entry, { footage: id, at: S(at) });
      else {
        const spec = piece.kind === 'film' ? piece : piece.placeholder;
        spans.push(take(spec, frames, piece.kind === 'explainer'));
        const filmAt = { footage, at: S(film), atFrame: film };
        film += frames;
        if (piece.kind === 'film') Object.assign(entry, filmAt, { camera: spec.camera });
        else
          Object.assign(entry, {
            footage: id,
            at: S(at),
            explainer: piece.explainer,
            placeholder: { ...filmAt, camera: spec.camera },
          });
      }
      pieces.push(entry);
      return entry;
    };
    const fill = (list, seconds, cue) => {
      const parsed = list.map(parse),
        lengths = splitFrames(
          F((clock += seconds)) - time,
          parsed.map((p) => p.weight),
        );
      return parsed.map((p, i) => place(p, lengths[i], cue));
    };
    const card = (placed, [name, index, seconds, extra = {}]) => {
      const piece = placed[index];
      if (piece.kind !== 'film') throw new RangeError(`The ${name} card must sit on film, not ${piece.kind}`);
      const lead = F(extra.at ?? 0.3),
        from = piece.atFrame - start + lead;
      const entry = { card: name, from: S(from), to: S(from + F(seconds)) };
      if (name === 'chapter') entry.number = k;
      if (extra.text) entry.text = extra.text;
      cards.push(entry);
      filmCards.push({ ...entry, edit: [S(piece.frames[0] + lead), S(piece.frames[0] + lead + F(seconds))] });
    };
    if (chapter.lead) card(fill([chapter.lead], CARD_LEAD, null), ['chapter', 0, CARD_LEAD - 0.4]);
    for (const row of chapter.rows) {
      if (row[0] === 'tail') {
        fill(row[2], row[1], null);
        continue;
      }
      const [cue, list, rowCards = []] = row;
      narration.push([`N${String(cue).padStart(3, '0')}.wav`, S(time + F(LEAD))]);
      const placed = fill(list, slotOf(cue), cue);
      for (const c of rowCards) card(placed, c);
    }
    chapters.push({
      name: chapter.name,
      shot: shot(k),
      spans,
      cards,
      seconds: S(film - start),
      from: S(start),
      edit: S(time - opened),
    });
  });
  for (const p of pieces) {
    delete p.frames;
    delete p.atFrame;
    if (p.placeholder) delete p.placeholder.atFrame;
  }
  return { fps, seconds: S(time), filmSeconds: S(film), chapters, pieces, narration, cards: filmCards };
}

/** The edit file (tools/shot/film.mjs edit): consecutive film pieces joined into one span of the film footage. */
export function editFile(cut, { name = 'full', size = [1920, 1080] } = {}) {
  const picture = [];
  for (const p of cut.pieces) {
    const span = {
      footage: p.footage,
      from: p.at,
      to: (Math.round(p.at * cut.fps) + Math.round((p.to - p.from) * cut.fps)) / cut.fps,
    };
    const last = picture.at(-1);
    if (
      p.kind === 'film' &&
      last?.footage === span.footage &&
      Math.abs(last.to - span.from) < 1e-6 &&
      !last.placeholder
    ) {
      last.to = span.to;
      continue;
    }
    if (p.kind === 'graphic') span.graphic = true;
    if (p.kind === 'explainer') {
      span.explainer = p.explainer;
      span.placeholder = {
        footage: p.placeholder.footage,
        from: p.placeholder.at,
        to: (Math.round(p.placeholder.at * cut.fps) + Math.round((p.to - p.from) * cut.fps)) / cut.fps,
      };
    }
    picture.push(span);
  }
  return { cut: name, seconds: cut.seconds, size: [...size], fps: cut.fps, picture, narration: cut.narration };
}
