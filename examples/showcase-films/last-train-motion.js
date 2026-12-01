// Last Train graphics timing, kept free of engine imports so it is tested in Node (tests/last-train-motion.test.mjs).
// Scott, 2026-12-01: the whole film moves (no still picture at any moment), and a title or chapter card is never on
// screen longer than 10 seconds (4 to 6 aimed for), over moving footage.

/** The longest any house card may stay on screen, seconds (the count card, a chart, is exempt). */
export const CARD_LIMIT = 10;
/** Cards a film may hold longer than CARD_LIMIT: none but the C21 count card, which carries a chart. */
const UNLIMITED = new Set(['count']);
/** How long a card takes to come in and to go out, seconds; the hold is what is left of its span. */
export const CARD_IN = 0.8,
  CARD_OUT = 0.9;

/**
 * A card's time on screen as the film asked for it, cut to CARD_LIMIT seconds for every card but the count card, so
 * no timeline can keep a title or chapter card up longer.
 * @param {{ card: string, from: number, to: number }} entry
 * @returns {{ from: number, to: number }}
 * @throws RangeError for a span that is not finite or ends before it starts.
 */
export function cardSpan({ card, from, to }) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
    throw new RangeError(`card ${card} needs finite from < to, got ${from} to ${to}`);
  return { from, to: UNLIMITED.has(card) ? to : Math.min(to, from + CARD_LIMIT) };
}

/** A card's opacity at `time`: in over CARD_IN, hold, out over CARD_OUT, 0 outside its (limited) span. */
export function cardFade(entry, time) {
  const { from, to } = cardSpan(entry);
  if (time < from || time > to) return 0;
  const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  return smooth((time - from) / CARD_IN) * smooth((to - time) / CARD_OUT);
}

/**
 * A camera that never stops: a cubic Hermite path through keys [time, position, target, fov] whose velocity is
 * continuous through every key, and after the last key a slow orbit about the target that eases in (`spin` radians a
 * second) with a gentle push in (`push` of the distance a second, no closer than 60 percent), so a graphic held under
 * a longer narration paragraph keeps moving for as long as the film plays it.
 * @param {Array<[number, number[], number[], number]>} keys Increasing times.
 * @returns {(t: number) => { position: number[], target: number[], fov: number }}
 */
export function cameraPath(keys, { spin = 0.012, push = 0.003 } = {}) {
  if (!keys.length || keys.some((k, i) => i && !(k[0] > keys[i - 1][0]))) throw new RangeError('camera keys need increasing times');
  const T = keys.map((k) => k[0]);
  const V = keys.map((k) => [...k[1], ...k[2], k[3]]);
  const last = keys.length - 1, end = V[last];
  // The drift after the last key: rotate (position - target) about the vertical through the target and draw in.
  const drift = (t) => {
    const u = Math.max(0, t - T[last]);
    const angle = spin * u, k = Math.max(0.6, 1 - push * u);
    const rx = end[0] - end[3], ry = end[1] - end[4], rz = end[2] - end[5];
    const c = Math.cos(angle), s = Math.sin(angle);
    return [end[3] + (rx * c + rz * s) * k, end[4] + ry * k, end[5] + (-rx * s + rz * c) * k, end[3], end[4], end[5], end[6]];
  };
  // Tangents: central differences inside, the first segment's slope at the start, the drift's velocity at the end.
  const tangent = (i) => {
    if (i === last) {
      const rx = end[0] - end[3], ry = end[1] - end[4], rz = end[2] - end[5];
      return [spin * rz - push * rx, -push * ry, -spin * rx - push * rz, 0, 0, 0, 0];
    }
    const a = Math.max(0, i - 1), b = i + 1;
    return V[b].map((x, c) => (x - V[a][c]) / (T[b] - T[a]));
  };
  const M = keys.map((_, i) => tangent(i));
  return (t) => {
    let out;
    if (t >= T[last]) out = drift(t);
    else if (t <= T[0]) out = V[0].map((x, c) => x + M[0][c] * (t - T[0]));
    else {
      let i = 0;
      while (T[i + 1] <= t) i++;
      const h = T[i + 1] - T[i], s = (t - T[i]) / h, s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
      out = V[i].map((x, c) => h00 * x + h10 * h * M[i][c] + h01 * V[i + 1][c] + h11 * h * M[i + 1][c]);
    }
    return { position: out.slice(0, 3), target: out.slice(3, 6), fov: out[6] };
  };
}

// ------------------------------------------------------------------ the asset explainers (last-train-explainers.js)

/**
 * A build order played over [from, to]: each member's progress 0 to 1 at `time`, members starting one after another
 * so the last is in place at `to`, each taking `each` seconds (the explainer drops it the last metre into place).
 * @param {string[]} order Member names, first built first (the asset JSON's `build_order`).
 * @returns {(time: number) => Map<string, number>}
 */
export function buildSchedule(order, from, to, { each = 1.2 } = {}) {
  if (!(to > from)) throw new RangeError('a build needs from < to');
  const n = order.length, step = n > 1 ? Math.max(0, to - from - each) / (n - 1) : 0;
  return (time) => {
    const out = new Map();
    order.forEach((name, k) => {
      const x = (time - (from + k * step)) / each;
      out.set(name, x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
    });
    return out;
  };
}

/**
 * The C17 station clock's hands at `time` seconds into the shot, in radians clockwise from twelve: the second hand
 * sweeps the dial in 58.5 s and waits at the top until the minute impulse, which moves the minute hand on by one
 * minute (Hilfiker's 1944 design as the script describes it, S25); the hour hand creeps with the minutes.
 * @param {number} start The clock's time of day at the shot's 0, seconds after midnight (default 13:58:51).
 */
export function clockHands(time, start = 13 * 3600 + 58 * 60 + 51) {
  const now = start + time, second = ((now % 60) + 60) % 60, minutes = Math.floor(now / 60);
  const turn = 2 * Math.PI;
  return {
    second: second < 58.5 ? (turn * second) / 58.5 : 0,
    minute: (turn * (minutes % 60)) / 60,
    hour: (turn * (minutes % 720)) / 720,
  };
}

/**
 * The catenary masts the C10 gallery shot hides: those whose foot lies on the line between chainage `from` and `to`
 * (the gallery's 100 to 160 m), with `nearest(x, z)` the line's chainage nearest a point.
 * @param {Array<{ name: string, x: number, z: number }>} masts
 */
export function mastsInSpan(masts, nearest, from = 100, to = 160) {
  return masts.filter(({ x, z }) => {
    const c = nearest(x, z);
    return c >= from && c <= to;
  }).map((m) => m.name);
}

/** The names a list of patterns picks out of `names` (each pattern a RegExp), in their order: hide and ghost lists. */
export const picked = (names, patterns) => names.filter((name) => patterns.some((p) => p.test(name)));

/**
 * C9's inrush at the fault, m³/s at `time` seconds of the simulation: 0.8 easing to 0.3 over the first minute (the
 * simulation lane's try 2, LOG 12), then, once the front has laid its sand over the rails (`front`, 60 s), easing over
 * 15 s to a trickle, so the steady current does not carry the sand on out of the heading.
 */
export function inrushDischarge(time, { front = 60, trickle = 0.02 } = {}) {
  if (time < 0) return 0;
  const s = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const main = 0.8 - 0.5 * s(time / 60);
  return main + (trickle - main) * s((time - front) / 15);
}

/**
 * C10's avalanche ground: the terrain grid (`ground`, N x N samples `cell` metres apart from `origin` [x, z], row j at
 * z = origin z + j cell) with the gallery's roof where it stands (`roof(x, z)`, its top height or null) and a gully cut
 * into the slope above it (`gully`: from [x, z] running `length` metres along the unit `dir`, `depth` deep at its axis
 * and `width` its Gaussian half width), which gathers the slide onto the roof (LOG 11: on a plain face the flow spreads
 * past both ends; a 10 m gully keeps the track clear).
 * @returns {Float32Array} A new grid; the input is left as it was.
 */
export function galleryGround({ ground, N, cell, origin }, { roof, gully }) {
  const out = Float32Array.from(ground);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const x = origin[0] + i * cell, z = origin[1] + j * cell, k = j * N + i;
      if (gully) {
        const dx = x - gully.from[0], dz = z - gully.from[1];
        const along = dx * gully.dir[0] + dz * gully.dir[1], across = -dx * gully.dir[1] + dz * gully.dir[0];
        if (along >= 0 && along <= gully.length) {
          const fade = Math.min(1, along / 20, (gully.length - along) / 40);
          out[k] -= gully.depth * fade * Math.exp(-((across / gully.width) ** 2));
        }
      }
      const top = roof?.(x, z);
      if (top != null) out[k] = Math.max(out[k], top);
    }
  return out;
}

/** An asset's root pose from its JSON's `root_gltf` ({translation, rotation}), identity when it has none. */
export const rootPose = (json) => ({ p: [...(json?.root_gltf?.translation ?? [0, 0, 0])], q: [...(json?.root_gltf?.rotation ?? [0, 0, 0, 1])] });
