// Blinking. A spontaneous blink closes the upper lid in 0.10 s and opens it in 0.21 s (Casse, Sauvage, Adenis and
// Robert, "Videonystagmography to assess blinking", Graefe's Archive for Clinical and Experimental Ophthalmology 245(12),
// 2007: 0.10 +/- 0.02 s and 0.21 +/- 0.04 s), at 17 a minute at rest, 26 in conversation and 4.5 while reading
// (Bentivoglio, Bressman, Cassetta, Carretta, Tonali and Albanese, "Analysis of blink rate patterns in normal subjects",
// Movement Disorders 12(6), 1997). The gaps between blinks are drawn from a log-normal of that mean, the shape
// Bentivoglio et al. fitted to blink rates across people, with a spread of 0.5 in log units, from a seeded generator, so
// a blink falls at the same time on every run and a film seeks any frame.
// The lid closes as a cosine ease and opens with an ease out, the shape of the measured lid trace (fast down, a slower
// tail up). A blink is the orbicularis oculi closing the lid (FACS action unit 45, Ekman and Friesen 1978); the skin
// round the eye moves with it, so the blink also lowers the brows, lifts the cheeks and raises the lower lids by small
// shares of their own morph targets (`brows`, `cheeks`, `squint`), the whole face moving as one. Every morph target of
// those names moves, on every mesh that has one: the face, the lashes and the brows alike. What a clip already puts on
// a target stays, and the blink closes the rest of the way: a target's weight w becomes w + (1 - w) b.
import type { Engine } from '@margoengine/core';
import type { PBRModel } from '@margoengine/gltf/pbr-model';

/** Morph target names the blink drives; each is a list, every name the model has is moved. */
export interface BlinkTargets {
  /** The lids closing. Default ARKit's `eyeBlinkLeft`, `eyeBlinkRight` and Character Creator's `Eye_Blink_L`, `Eye_Blink_R`. */
  blink?: readonly string[];
  /** The brows lowering. Default `browDownLeft`, `browDownRight`, `Brow_Drop_L`, `Brow_Drop_R`. */
  brows?: readonly string[];
  /** The cheeks rising. Default `cheekSquintLeft`, `cheekSquintRight`, `Cheek_Raise_L`, `Cheek_Raise_R`. */
  cheeks?: readonly string[];
  /** The lower lids rising. Default `eyeSquintLeft`, `eyeSquintRight`, `Eye_Squint_L`, `Eye_Squint_R`. */
  squint?: readonly string[];
}
/** Options of {@link blinker}. */
export interface BlinkOptions {
  /** Blinks a minute, above 0 and at most 120. Live. Default 17 (at rest; 26 talking, 4.5 reading, Bentivoglio et al. 1997). */
  rate?: number;
  /** Seconds the lid takes to close, above 0 and at most 1. Default 0.1 (Casse et al. 2007). */
  close?: number;
  /** Seconds it takes to open, above 0 and at most 2. Default 0.21 (Casse et al. 2007). */
  open?: number;
  /** Share of the brow-lowering targets at full closure, 0 to 1. Live. Default 0.15. */
  brows?: number;
  /** Share of the cheek-raising targets at full closure, 0 to 1. Live. Default 0.1. */
  cheeks?: number;
  /** Share of the lower-lid targets at full closure, 0 to 1. Live. Default 0.15. */
  squint?: number;
  /** Seed of the blink times; two people with different seeds blink apart. A whole number. Default 1. */
  seed?: number;
  /** The morph target names to drive. Default the ARKit and Character Creator names listed on {@link BlinkTargets}. */
  targets?: BlinkTargets;
  /**
   * Eyes whose lid shading follows the lid (an `@margoengine/materials/eye` feature, or anything with `lidHeight` and
   * `lowerLidHeight`): the upper margin goes down to the lower one as the lid closes. Default none.
   */
  eyes?: readonly { lidHeight: number; lowerLidHeight: number }[];
}
/** What {@link blinker} returns: an engine plugin; add it with `engine.use(blink)`, after the model's Animation. */
export interface Blinker {
  readonly name: string;
  /** Runs after the frame's animation (core's late plugins), so the blink rides on the clip's own weights. */
  readonly late: true;
  setup(engine: Engine): void;
  onPreUpdate(delta: number): void;
  dispose(): void;
  [Symbol.dispose](): void;
  /** Seconds on the blink clock. Setting it moves to that time; the blinks are a pure function of it and the seed. */
  time: number;
  /** Advances with the engine's frames while true. Default true. */
  playing: boolean;
  /** Blinks a minute, as the option. */
  rate: number;
  brows: number;
  cheeks: number;
  squint: number;
  /** How closed the lids are now, 0 open to 1 closed. */
  readonly closure: number;
  /** Starts a blink now, outside the schedule. */
  blink(): void;
}

const DEFAULTS: Required<BlinkTargets> = {
  blink: ['eyeBlinkLeft', 'eyeBlinkRight', 'Eye_Blink_L', 'Eye_Blink_R'],
  brows: ['browDownLeft', 'browDownRight', 'Brow_Drop_L', 'Brow_Drop_R'],
  cheeks: ['cheekSquintLeft', 'cheekSquintRight', 'Cheek_Raise_L', 'Cheek_Raise_R'],
  squint: ['eyeSquintLeft', 'eyeSquintRight', 'Eye_Squint_L', 'Eye_Squint_R'],
};
const within = (v: unknown, low: number, high: number, label: string, open = true) => {
  if (typeof v !== 'number' || !(open ? v > low : v >= low) || !(v <= high))
    throw new RangeError(
      `blink ${label} must be ${open ? 'above' : 'from'} ${low} ${open ? 'and at most' : 'to'} ${high}`,
    );
  return v;
};
// A seeded generator (mulberry32), so the blink times repeat exactly.
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/**
 * The lid's closure, 0 to 1, `t` seconds after a blink starts: a cosine ease down over `close`, then an ease out up
 * over `open` (fast at first, slow to settle). 0 before and after.
 */
export function blinkCurve(t: number, close = 0.1, open = 0.21): number {
  if (!(t > 0) || t >= close + open) return 0;
  if (t <= close) return 0.5 - 0.5 * Math.cos((Math.PI * t) / close);
  const u = (t - close) / open;
  return (1 - u) * (1 - u);
}

let count = 0;
/**
 * Natural blinking for a loaded person: the lids close and open on a measured schedule, and the brows, cheeks and lower
 * lids move with them, on every mesh with those morph targets (face, lashes, brows). `@margoengine/humans` `addPerson`
 * adds one by default.
 */
export function blinker(model: PBRModel, options: BlinkOptions = {}): Blinker {
  if (!model || !Array.isArray(model.primitives))
    throw new TypeError('blinker needs a loaded gltf/pbr model: blinker(await loadGLTF(engine, url))');
  const close = within(options.close ?? 0.1, 0, 1, 'close'),
    open = within(options.open ?? 0.21, 0, 2, 'open'),
    seed = options.seed ?? 1,
    eyes = options.eyes ?? [];
  if (!Number.isInteger(seed)) throw new RangeError('blink seed must be a whole number');
  if (!Array.isArray(eyes)) throw new TypeError('blink eyes must be an array of eye features');
  const names = { ...DEFAULTS, ...(options.targets ?? {}) };
  for (const [k, list] of Object.entries(names))
    if (!Array.isArray(list) || list.some((n) => typeof n !== 'string'))
      throw new TypeError(`blink targets.${k} must be an array of morph target names`);
  // Each driven weight: its primitive's weights, the target's index, which group, and the clip's own value under it.
  const slots: { weights: Float32Array; index: number; group: 0 | 1 | 2 | 3; base: number; wrote: number }[] = [];
  const groups = [names.blink, names.brows, names.cheeks, names.squint];
  for (const p of model.primitives)
    p.targetNames.forEach((name, index) => {
      const group = groups.findIndex((list) => list.includes(name));
      if (group >= 0 && index < p.weights.length)
        slots.push({ weights: p.weights, index, group: group as 0, base: p.weights[index], wrote: Number.NaN });
    });
  // The eyes' lid shading moves only with lids that close: without a blink target the eyes are left alone.
  const lids = slots.some((slot) => slot.group === 0) ? eyes : [],
    open0 = lids.map((e) => e.lidHeight);
  let time = 0,
    playing = true,
    rate = 17,
    brows = 0.15,
    cheeks = 0.1,
    squint = 0.15,
    closure = 0,
    // Blink start times from the schedule, generated forward as far as needed; `extra` holds blinks asked for.
    starts: number[] = [],
    made = 0,
    draw = random(seed),
    engine: Engine | undefined,
    disposed = false;
  const extra: number[] = [];
  const reschedule = () => {
    starts = [];
    made = 0;
    draw = random(seed);
  };
  // The log-normal gap: mean 60 / rate seconds, sigma 0.5 in log units, so the median is mean e^(-sigma^2 / 2).
  const gap = () => {
    const u1 = Math.max(draw(), 1e-12),
      u2 = draw(),
      z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return Math.max((60 / rate) * Math.exp(0.5 * z - 0.125), close + open);
  };
  const closureAt = (t: number) => {
    while (made <= t) {
      made += gap();
      starts.push(made);
    }
    let c = 0;
    // The blinks that may still be under way at t: those that started within close + open before it.
    for (let k = starts.length - 1; k >= 0 && starts[k] > t - close - open; k--)
      c = Math.max(c, blinkCurve(t - starts[k], close, open));
    for (const s of extra) c = Math.max(c, blinkCurve(t - s, close, open));
    return c;
  };
  const apply = () => {
    closure = closureAt(time);
    const amount = [closure, closure * brows, closure * cheeks, closure * squint];
    for (const slot of slots) {
      const now = slot.weights[slot.index];
      // A value the clip wrote since our last frame is the new base; our own last write means the base is unchanged.
      if (now !== slot.wrote) slot.base = now;
      const b = amount[slot.group];
      slot.weights[slot.index] = slot.wrote = Math.fround(slot.base + (1 - slot.base) * b);
    }
    lids.forEach((e, k) => {
      e.lidHeight = open0[k] + (e.lowerLidHeight - open0[k]) * closure;
    });
  };
  const plugin: Blinker = {
    name: `blink-${++count}`,
    late: true,
    setup(e) {
      if (disposed) throw new RangeError('This blinker is disposed; make a new one');
      engine = e;
      apply();
    },
    onPreUpdate(delta) {
      if (playing && delta > 0 && Number.isFinite(delta)) time += delta;
      apply();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      closure = 0;
      for (const slot of slots) if (slot.weights[slot.index] === slot.wrote) slot.weights[slot.index] = slot.base;
      lids.forEach((e, k) => {
        e.lidHeight = open0[k];
      });
      (engine as unknown as { sceneOf?(p: unknown): { removePlugin(n: string): void } | undefined })
        ?.sceneOf?.(plugin)
        ?.removePlugin(plugin.name);
      engine = undefined;
    },
    [Symbol.dispose]() {
      plugin.dispose();
    },
    get time() {
      return time;
    },
    set time(v: number) {
      within(v, 0, Number.MAX_VALUE, 'time', false);
      if (v < time) extra.length = 0;
      time = v;
      apply();
    },
    get playing() {
      return playing;
    },
    set playing(v: boolean) {
      if (typeof v !== 'boolean') throw new TypeError('blink playing must be true or false');
      playing = v;
    },
    get rate() {
      return rate;
    },
    set rate(v: number) {
      rate = within(v, 0, 120, 'rate');
      // The schedule past now is drawn again at the new rate; blinks already shown stay where they were.
      starts = starts.filter((s) => s <= time);
      made = starts.at(-1) ?? 0;
    },
    get brows() {
      return brows;
    },
    set brows(v: number) {
      brows = within(v, 0, 1, 'brows', false);
    },
    get cheeks() {
      return cheeks;
    },
    set cheeks(v: number) {
      cheeks = within(v, 0, 1, 'cheeks', false);
    },
    get squint() {
      return squint;
    },
    set squint(v: number) {
      squint = within(v, 0, 1, 'squint', false);
    },
    get closure() {
      return closure;
    },
    blink() {
      extra.push(time);
      if (extra.length > 8) extra.shift();
    },
  };
  plugin.rate = options.rate ?? 17;
  plugin.brows = options.brows ?? 0.15;
  plugin.cheeks = options.cheeks ?? 0.1;
  plugin.squint = options.squint ?? 0.15;
  reschedule();
  return plugin;
}
