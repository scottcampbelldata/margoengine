// Whether a camera can see its subject: the ground between them, and the things standing near the sight lines (trees,
// hedges, posts) as upright cylinders. CPU only and deterministic; for placing shot cameras before rendering them.
//
// Method: rays through a regular grid of frame points and rays at points on the subject. Each ray is marched over the
// height field and cut by each cylinder (the quadratic in the ground plane, then the height range inside it). A cylinder
// passes `1 - opacity` of what crosses it, so a bare winter crown hides part of what is behind it and a trunk all of it.
// Viewpoint quality by the visible share of the subject: D. Vazquez, M. Feixas, M. Sbert and W. Heidrich, "Viewpoint
// selection using viewpoint entropy", VMV 2001, https://www.cs.ubc.ca/labs/imager/tr/2001/vazquez2001a/ ; occlusion
// of a target tested by rays to points on it, as camera controllers do: M. Christie, P. Olivier and J.-M. Normand,
// "Camera control in computer graphics", Computer Graphics Forum 27(8), 2008, https://doi.org/10.1111/j.1467-8659.2008.01181.x
import type { Vec3 } from '@margoengine/core/extension';
import { rangeError } from '../../shared/errors.js';

/** An upright cylinder in the way of a view: a trunk, a crown, a hedge bush or a post. Metres, y up. */
export interface Occluder {
  readonly x: number;
  readonly z: number;
  /** Its lowest and highest y (world heights, not heights above the ground). */
  readonly bottom: number;
  readonly top: number;
  readonly radius: number;
  /** The share of a crossing ray it stops, 0 to 1. Default 1 (solid). */
  readonly opacity?: number;
}

/**
 * A thin thing in the way of a view at any slope: a wire, a cross-arm, a signal's post or a mast's boom, as a capsule
 * (every point within `radius` of the segment from `a` to `b`). Metres, y up.
 */
export interface ThinOccluder {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly radius: number;
  /** The share of a crossing ray it stops, 0 to 1. Default 1 (solid). */
  readonly opacity?: number;
}

/** What can stand between a camera and its subject. */
export interface SightScene {
  /** Ground height at `(x, z)`. Default none (nothing is below ground). */
  readonly ground?: (x: number, z: number) => number;
  readonly occluders?: readonly Occluder[];
  /** Wires, arms, posts and booms (catenary, signals, fences), as capsules. Default none. */
  readonly thin?: readonly ThinOccluder[];
}

/** A camera and what it films, world coordinates. */
export interface SightView {
  readonly position: Vec3;
  readonly target: Vec3;
  /** Vertical field of view, degrees. */
  readonly fov: number;
  /** Width over height. Default 16 / 9. */
  readonly aspect?: number;
  /** The subject: its foot `centre`, `width` across and `height`, metres. Default a 1 m box centred on `target`. */
  readonly subject?: { readonly centre: Vec3; readonly width: number; readonly height: number };
  /** The camera's up, for its roll. Default level (world +y), a horizon with no tilt. */
  readonly up?: Vec3;
}

/** What {@link sightClearance} accepts as clear. */
export interface ClearanceLimits {
  /** Least share of the subject seen, 0 to 1. Default 0.5. */
  readonly subject?: number;
  /** Foreground: nearer than this share of the distance to the subject, 0 to 1. Default 0.4. */
  readonly near?: number;
  /** Most of the frame the foreground occluders may cover, 0 to 1. Default 0.15. */
  readonly foreground?: number;
  /** Most of the frame's middle (half its width and height) they may cover, 0 to 1. Default 0.05. */
  readonly centre?: number;
  /** No occluder in frame nearer the lens than this, metres. Default 4. */
  readonly lens?: number;
  /**
   * Least share of the subject's points inside the frame, 0 to 1. Default 0 (not checked: a subject wider than the
   * frame, a crater under a long lens, leaves some outside); a moving shot of a train wants 0.6 or more.
   */
  readonly onScreen?: number;
  /** Least height of the lens over the ground, metres. Default 0.3. */
  readonly height?: number;
  /** Most horizon tilt (roll), degrees. Default 1. */
  readonly tilt?: number;
}

/** The measures of one view. */
export interface Clearance {
  /** Share of the subject seen past the ground and the occluders, 0 to 1. */
  readonly subject: number;
  /** Share of the frame covered by foreground occluders, 0 to 1. */
  readonly foreground: number;
  /** The same for the frame's middle. */
  readonly centre: number;
  /** Distance to the nearest occluder in frame within the foreground or the lens limit, metres (`Infinity` for none). */
  readonly lens: number;
  /** Share of the subject's points inside the frame, seen or not, 0 to 1. */
  readonly onScreen: number;
  /** Height of the lens over the ground, metres (negative under it, `Infinity` with no ground). */
  readonly height: number;
  /** Horizon tilt: the camera's roll off level, degrees, 0 to 90. */
  readonly tilt: number;
  /** Whether every measure is within the limits. */
  readonly clear: boolean;
  /** How far outside the limits the view is: 0 when clear, larger when worse. */
  readonly penalty: number;
}

/** A thin occluder counts against the lens limit when its radius over its distance passes this: a degree across. */
const THIN_LENS = Math.tan(Math.PI / 360);
const COLUMNS = 32,
  ROWS = 18;

/** A mutable three-vector for the working rays. */
type V3 = [number, number, number];

const check = (ok: boolean, what: string) => {
  if (!ok) throw rangeError(`Camera clearance: ${what}`, 'camera-clearance');
};

const finite3 = (v: Vec3) => v?.length === 3 && [v[0], v[1], v[2]].every(Number.isFinite);

/** Where a ray `o + t d` (unit `d`) first enters a cylinder, or `Infinity`. 0 when it starts inside. */
function enter(o: Vec3, d: Vec3, c: Occluder): number {
  const px = o[0] - c.x,
    pz = o[2] - c.z,
    a = d[0] * d[0] + d[2] * d[2],
    b = px * d[0] + pz * d[2],
    k = px * px + pz * pz - c.radius * c.radius;
  let from = 0,
    to = Infinity;
  if (a < 1e-12) {
    if (k > 0) return Infinity;
  } else {
    const disc = b * b - a * k;
    if (disc <= 0) return Infinity;
    const root = Math.sqrt(disc);
    from = Math.max(0, (-b - root) / a);
    to = (-b + root) / a;
  }
  if (Math.abs(d[1]) < 1e-12) {
    if (o[1] < c.bottom || o[1] > c.top) return Infinity;
  } else {
    const u = (c.bottom - o[1]) / d[1],
      v = (c.top - o[1]) / d[1];
    from = Math.max(from, Math.min(u, v));
    to = Math.min(to, Math.max(u, v));
  }
  return from < to ? from : Infinity;
}

/**
 * Where a ray `o + t d` (unit `d`) first comes within a capsule's radius, or `Infinity`: the closest approach of the ray
 * and the segment (C. Ericson, "Real-Time Collision Detection", 2005, 5.1.9, closest points of two segments), then back
 * along the ray to the radius.
 */
function enterThin(o: Vec3, d: Vec3, c: ThinOccluder): number {
  const ex = c.b[0] - c.a[0],
    ey = c.b[1] - c.a[1],
    ez = c.b[2] - c.a[2],
    rx = o[0] - c.a[0],
    ry = o[1] - c.a[1],
    rz = o[2] - c.a[2],
    ee = ex * ex + ey * ey + ez * ez,
    de = d[0] * ex + d[1] * ey + d[2] * ez,
    dr = d[0] * rx + d[1] * ry + d[2] * rz,
    er = ex * rx + ey * ry + ez * rz,
    denom = ee - de * de;
  // The ray's parameter t and the segment's u at closest approach (a ray parallel to the segment takes u = 0).
  let u = denom > 1e-12 ? (er - de * dr) / denom : 0;
  u = Math.min(1, Math.max(0, ee > 1e-12 ? u : 0));
  const t = Math.max(0, de * u - dr);
  // With t clamped to the ray's start, the segment's nearest point moves too.
  if (ee > 1e-12) u = Math.min(1, Math.max(0, (er + t * de) / ee));
  const px = rx + d[0] * t - ex * u,
    py = ry + d[1] * t - ey * u,
    pz = rz + d[2] * t - ez * u,
    gap = px * px + py * py + pz * pz,
    r2 = c.radius * c.radius;
  if (gap > r2) return Infinity;
  return Math.max(0, t - Math.sqrt(r2 - gap));
}

/** Whether the ground rises over the ray before `end`: steps grow with distance (0.5 m near, 1% of the way far out). */
function underground(o: Vec3, d: Vec3, end: number, ground: (x: number, z: number) => number): boolean {
  for (let t = 0.5; t < end; t += Math.max(0.5, t * 0.01))
    if (o[1] + d[1] * t < ground(o[0] + d[0] * t, o[2] + d[2] * t)) return true;
  return false;
}

/**
 * Measures what a camera sees of its subject past the ground and the occluders, and whether something covers the lens or
 * the foreground. A long lens low over rising ground scores `subject` 0; a trunk a few metres off raises `centre`.
 * @throws RangeError for a view with no direction, a field of view outside (0, 180) or an
 *   occluder with a radius or height range that is not positive.
 * @example
 * const seen = sightClearance(
 *   { position: [0, 2, 100], target: [0, 2, 0], fov: 20 },
 *   { ground: () => 0, occluders: [{ x: 0, z: 92, bottom: 0, top: 15, radius: 0.6 }] },
 * );
 * if (!seen.clear) console.log(seen.centre, seen.subject);
 */
export function sightClearance(view: SightView, scene: SightScene = {}, limits: ClearanceLimits = {}): Clearance {
  const { position: o, target, fov, aspect = 16 / 9 } = view;
  check(finite3(o) && finite3(target), 'position and target must be three finite numbers');
  check(fov > 0 && fov < 180 && aspect > 0, 'fov must be inside (0, 180) degrees and aspect above 0');
  const want = {
    subject: limits.subject ?? 0.5,
    near: limits.near ?? 0.4,
    foreground: limits.foreground ?? 0.15,
    centre: limits.centre ?? 0.05,
    lens: limits.lens ?? 4,
    onScreen: limits.onScreen ?? 0,
    height: limits.height ?? 0.3,
    tilt: limits.tilt ?? 1,
  };
  const f: V3 = [target[0] - o[0], target[1] - o[1], target[2] - o[2]],
    reach = Math.hypot(f[0], f[1], f[2]),
    flat = Math.hypot(f[0], f[2]);
  check(flat > 1e-6, 'the view must not be empty or straight up or down');
  f[0] /= reach;
  f[1] /= reach;
  f[2] /= reach;
  // Right is level; up completes the frame.
  const r: V3 = [-f[2] * (reach / flat), 0, f[0] * (reach / flat)],
    u: V3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]],
    th = Math.tan((fov * Math.PI) / 360),
    tw = th * aspect;
  const subject = view.subject ?? { centre: [target[0], target[1] - 0.5, target[2]] as Vec3, width: 1, height: 1 },
    away = Math.hypot(subject.centre[0] - o[0], subject.centre[2] - o[2]),
    // What stands inside the subject's own footprint is the subject, not something in front of it.
    stop = Math.max(0, away - subject.width / 2);
  // Only cylinders that can cross a ray in frame: ahead of the lens and inside the horizontal field.
  const half = Math.atan(tw),
    hx = f[0] * (reach / flat),
    hz = f[2] * (reach / flat),
    seen: Occluder[] = [];
  const thin = scene.thin ?? [];
  for (const c of thin)
    check(
      finite3(c.a) && finite3(c.b) && c.radius > 0,
      'a thin occluder needs two finite end points and a radius above 0',
    );
  for (const c of scene.occluders ?? []) {
    check(c.radius > 0 && c.top > c.bottom, 'an occluder needs a radius above 0 and top above bottom');
    const dx = c.x - o[0],
      dz = c.z - o[2],
      distance = Math.hypot(dx, dz);
    if (distance - c.radius > Math.max(reach, away) + subject.width) continue;
    if (distance > c.radius) {
      const angle = Math.abs(Math.atan2(dx * hz - dz * hx, dx * hx + dz * hz));
      if (angle > half + Math.asin(c.radius / distance) + 0.02) continue;
    }
    seen.push(c);
  }
  // The frame: foreground cover and the nearest thing to the lens.
  const nearEnd = want.near * away,
    // Only what stands in the foreground or by the lens can cover the frame.
    close = Math.max(nearEnd, want.lens),
    front = seen.filter((c) => Math.hypot(c.x - o[0], c.z - o[2]) - c.radius < close);
  let covered = 0,
    middle = 0,
    middleRays = 0,
    lens = Infinity;
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLUMNS; i++) {
      const sx = (((i + 0.5) / COLUMNS) * 2 - 1) * tw,
        sy = (((j + 0.5) / ROWS) * 2 - 1) * th,
        d: V3 = [f[0] + r[0] * sx + u[0] * sy, f[1] + r[1] * sx + u[1] * sy, f[2] + r[2] * sx + u[2] * sy],
        l = Math.hypot(d[0], d[1], d[2]);
      d[0] /= l;
      d[1] /= l;
      d[2] /= l;
      let pass = 1;
      for (const c of [...front, ...thin]) {
        const t = 'a' in c ? enterThin(o, d, c) : enter(o, d, c);
        if (t >= close) continue;
        // What is under the ground hides nothing.
        if (scene.ground && t < lens && underground(o, d, t, scene.ground)) continue;
        // A thin thing blocks the lens only when it looks thick there: wider than a degree across (a mast a few
        // metres off), not a wire the subject is seen past.
        if (!('a' in c) || c.radius / Math.max(t, 1e-3) > THIN_LENS) lens = Math.min(lens, t);
        if (t < nearEnd) pass *= 1 - (c.opacity ?? 1);
      }
      covered += 1 - pass;
      if (Math.abs((i + 0.5) / COLUMNS - 0.5) < 0.25 && Math.abs((j + 0.5) / ROWS - 0.5) < 0.25) {
        middle += 1 - pass;
        middleRays++;
      }
    }
  // The subject: 5 points across by 3 up, the lowest at its foot (a bank that hides the foot shows).
  const across: V3 = [r[0], 0, r[2]];
  let visible = 0,
    points = 0,
    framed = 0;
  for (const h of [0.05, 0.5, 0.95])
    for (const w of [-0.4, -0.2, 0, 0.2, 0.4]) {
      const x = subject.centre[0] + across[0] * w * subject.width,
        z = subject.centre[2] + across[2] * w * subject.width,
        // Each point stands on the ground under it, or on the subject's foot where that is higher.
        foot = Math.max(subject.centre[1], scene.ground?.(x, z) ?? subject.centre[1]),
        d: V3 = [x - o[0], foot + h * subject.height - o[1], z - o[2]],
        l = Math.hypot(d[0], d[1], d[2]);
      points++;
      if (l < 1e-6) continue;
      d[0] /= l;
      d[1] /= l;
      d[2] /= l;
      // In frame: ahead of the lens and inside the field both ways.
      const ahead = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
      if (
        ahead > 1e-6 &&
        Math.abs(d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) <= tw * ahead &&
        Math.abs(d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) <= th * ahead
      )
        framed++;
      // The ground counts all the way to the point; occluders only up to the subject's footprint.
      if (scene.ground && underground(o, d, l - Math.max(1, l * 0.01), scene.ground)) continue;
      const end = (l * stop) / Math.max(away, 1e-6);
      let pass = 1;
      for (const c of seen) if (enter(o, d, c) < end) pass *= 1 - (c.opacity ?? 1);
      for (const c of thin) if (enterThin(o, d, c) < end) pass *= 1 - (c.opacity ?? 1);
      visible += pass;
    }
  // The roll: how far the camera's right leaves the level plane (its up given; a look-at camera is level).
  let tilt = 0;
  if (view.up) {
    check(finite3(view.up), 'up must be three finite numbers');
    const up = view.up,
      rx = f[1] * up[2] - f[2] * up[1],
      ry = f[2] * up[0] - f[0] * up[2],
      rz = f[0] * up[1] - f[1] * up[0],
      rl = Math.hypot(rx, ry, rz);
    check(rl > 1e-9, 'up must not lie along the view');
    tilt = (Math.asin(Math.min(1, Math.abs(ry) / rl)) * 180) / Math.PI;
  }
  const share = visible / points,
    onScreen = framed / points,
    height = scene.ground ? o[1] - scene.ground(o[0], o[2]) : Infinity,
    foreground = covered / (COLUMNS * ROWS),
    centre = middle / middleRays,
    penalty =
      Math.max(0, want.subject - share) * 4 +
      Math.max(0, want.onScreen - onScreen) * 4 +
      Math.max(0, foreground - want.foreground) * 2 +
      Math.max(0, centre - want.centre) * 4 +
      (lens < want.lens ? 1 + (want.lens - lens) / want.lens : 0) +
      (height < want.height ? 1 + (want.height - height) / Math.max(want.height, 0.1) : 0) +
      Math.max(0, tilt - want.tilt) / 10;
  return { subject: share, foreground, centre, lens, onScreen, height, tilt, clear: penalty === 0, penalty };
}

/** The pick of {@link clearestShot}. */
export interface ClearShot<T> {
  readonly choice: T;
  /** Its worst view's measures. */
  readonly clearance: Clearance;
}

/**
 * The first camera choice, in the order given (best first: a turn before a lift), whose every view is clear; when none
 * is, the one whose worst view is least bad. A moving shot passes its start, middle and end as its views.
 * @throws RangeError for no choices or a choice with no views.
 * @example
 * const lifts = [1.7, 3, 6, 12];
 * const best = clearestShot(lifts, (h) => [{ position: [0, h, 100], target: [0, 2, 0], fov: 20 }], {
 *   ground: (x, z) => (Math.abs(z - 50) < 10 ? 4 : 0),
 * });
 * console.log(best.choice, best.clearance.clear); // the lowest height that sees over the bank
 */
export function clearestShot<T>(
  choices: Iterable<T>,
  views: (choice: T) => readonly SightView[],
  scene: SightScene = {},
  limits: ClearanceLimits = {},
): ClearShot<T> {
  let best: ClearShot<T> | undefined;
  for (const choice of choices) {
    let worst: Clearance | undefined;
    for (const view of views(choice)) {
      const c = sightClearance(view, scene, limits);
      if (!worst || c.penalty > worst.penalty) worst = c;
      // A view already worse than the best choice's worst cannot win.
      if (best && worst.penalty >= best.clearance.penalty) break;
    }
    check(worst !== undefined, 'every choice needs at least one view');
    const clearance = worst as Clearance;
    if (!best || clearance.penalty < best.clearance.penalty) best = { choice, clearance };
    if (best.clearance.clear) break;
  }
  check(best !== undefined, 'give at least one choice');
  return best as ClearShot<T>;
}

/** A moving shot's measures: each view's, in order, and the worst. */
export interface ShotClearance {
  readonly views: readonly Clearance[];
  /** The view with the largest penalty. */
  readonly worst: Clearance;
  /** Its index in `views`. */
  readonly worstAt: number;
  /** Whether every view is clear. */
  readonly clear: boolean;
}

/**
 * Measures every view of a moving shot (its start, middle and end, or finer), so a subject that slides out of frame or
 * behind a trunk part way through fails the shot as a whole.
 * @throws RangeError for no views, or a view {@link sightClearance} refuses.
 * @example
 * const shot = shotClearance(
 *   [0, 3, 6].map((u) => ({ position: [u, 2, 60], target: [0, 2, 0], fov: 30 })),
 *   { ground: () => 0 },
 * );
 * console.log(shot.clear, shot.worst.onScreen);
 */
export function shotClearance(
  views: readonly SightView[],
  scene: SightScene = {},
  limits: ClearanceLimits = {},
): ShotClearance {
  check(views.length > 0, 'a shot needs at least one view');
  const measured = views.map((view) => sightClearance(view, scene, limits));
  let worstAt = 0;
  measured.forEach((c, i) => {
    if (c.penalty > (measured[worstAt] as Clearance).penalty) worstAt = i;
  });
  return { views: measured, worst: measured[worstAt] as Clearance, worstAt, clear: measured.every((c) => c.clear) };
}

/** A strip of ground kept clear of planting, as the `paths` of `@margoengine/scatter` take it. */
export interface SightCorridor {
  readonly points: readonly (readonly [number, number])[];
  readonly width: number;
}

/**
 * The ground under a view's sight line, from the lens to the near side of its subject, as a strip `width` wide
 * (default the subject's width, at least 2 m): give it to a scatter's `paths` to thin a stand that genuinely stands in
 * a planned sight line, once moving or re-timing the camera has failed. Planting round the subject is kept.
 * @throws RangeError for a view with no direction or a width that is not positive.
 * @example
 * const corridor = sightCorridor({ position: [0, 2, 80], target: [0, 2, 0], fov: 30, subject: { centre: [0, 0, 0], width: 10, height: 4 } });
 * console.log(corridor.points, corridor.width); // [[0, 80], [0, 5]] 10
 */
export function sightCorridor(view: SightView, width?: number): SightCorridor {
  const { position: o } = view;
  check(finite3(o) && finite3(view.target), 'position and target must be three finite numbers');
  const subject = view.subject ?? { centre: view.target, width: 1, height: 1 },
    wide = width ?? Math.max(2, subject.width);
  check(wide > 0, 'a corridor needs a width above 0');
  const dx = subject.centre[0] - o[0],
    dz = subject.centre[2] - o[2],
    away = Math.hypot(dx, dz);
  check(away > 1e-6, 'the view must not be empty or straight up or down');
  const stop = Math.max(0, away - subject.width / 2) / away;
  return {
    points: [
      [o[0], o[2]],
      [o[0] + dx * stop, o[2] + dz * stop],
    ],
    width: wide,
  };
}

/** A shot's intended lighting, which sets what tone its frames may have. */
export type LightingIntent =
  | 'day'
  | 'overcast'
  | 'dusk'
  | 'night'
  | 'storm-night'
  | 'underwater'
  | 'interior-lit'
  | 'low-light';

/** What a frame's tone may be under one lighting intent. Shares and lumas are 0 to 1 (display luma, Rec. 709). */
export interface ToneProfile {
  /** A pixel darker than this luma is dark. */
  readonly threshold: number;
  /** Most of the frame that may be dark. */
  readonly dark: number;
  /** Most of the frame's lower third that may be dark (a dark mass under the subject). */
  readonly lowerDark: number;
  /** Most of the frame that may be crushed to black (luma under 2/255). */
  readonly blackClip: number;
  /** Most of the frame that may be clipped to white (luma over 253/255). */
  readonly whiteClip: number;
  /** The frame's mean luma must lie in this range: outside it the exposure is wrong for the intent. */
  readonly luma: readonly [number, number];
}

/**
 * Each lighting intent's tone: a daytime railway may be little dark, a night storm or a wreck under water mostly so.
 * The ranges are ours, set from the display luma a colourist's waveform reads in each kind of scene; any can be
 * overridden per shot.
 */
export const TONE_INTENTS: Readonly<Record<LightingIntent, ToneProfile>> = Object.freeze({
  day: { threshold: 0.1, dark: 0.4, lowerDark: 0.5, blackClip: 0.05, whiteClip: 0.1, luma: [0.15, 0.85] },
  overcast: { threshold: 0.1, dark: 0.45, lowerDark: 0.55, blackClip: 0.05, whiteClip: 0.08, luma: [0.12, 0.75] },
  dusk: { threshold: 0.1, dark: 0.65, lowerDark: 0.8, blackClip: 0.1, whiteClip: 0.06, luma: [0.06, 0.55] },
  night: { threshold: 0.1, dark: 0.92, lowerDark: 1, blackClip: 0.35, whiteClip: 0.05, luma: [0.015, 0.3] },
  'storm-night': { threshold: 0.1, dark: 0.95, lowerDark: 1, blackClip: 0.45, whiteClip: 0.08, luma: [0.01, 0.3] },
  underwater: { threshold: 0.1, dark: 0.85, lowerDark: 0.95, blackClip: 0.25, whiteClip: 0.03, luma: [0.02, 0.4] },
  'interior-lit': { threshold: 0.1, dark: 0.6, lowerDark: 0.75, blackClip: 0.08, whiteClip: 0.1, luma: [0.08, 0.65] },
  'low-light': { threshold: 0.1, dark: 0.8, lowerDark: 0.92, blackClip: 0.2, whiteClip: 0.05, luma: [0.03, 0.35] },
});

/** A region of the frame, as shares of its width and height from the top left: [x0, y0, x1, y1]. */
export type FrameRegion = readonly [number, number, number, number];

/** What {@link frameTone} judges a frame by. */
export interface ToneLimits extends Partial<ToneProfile> {
  /** The shot's intended lighting, whose profile the other limits override. Default 'day'. */
  readonly intent?: LightingIntent;
  /**
   * Where the subject is. It must read under any intent: lit or textured enough (its luma's spread at least
   * `subjectContrast`) or set apart from what surrounds it (by at least `subjectSeparation` in mean luma), and not
   * crushed. Default the frame's middle, [0.25, 0.25, 0.75, 0.75].
   */
  readonly subject?: FrameRegion;
  /** Least spread (standard deviation) of luma inside the subject. Default 0.025. */
  readonly subjectContrast?: number;
  /** Least difference of mean luma between the subject and its surroundings. Default 0.04. */
  readonly subjectSeparation?: number;
  /** Lights that should be on (a lamp, a headlight, a window at night): the brightest pixel in each region must pass 0.5. */
  readonly lights?: readonly FrameRegion[];
}

/** A rendered frame's tone, measured and judged. */
export interface FrameTone {
  /** Share of pixels darker than the threshold, and of the lower third's. */
  readonly dark: number;
  readonly lowerDark: number;
  /** Shares crushed to black and clipped to white. */
  readonly blackClip: number;
  readonly whiteClip: number;
  /** Mean display luma. */
  readonly luma: number;
  /** The subject region's mean luma, its spread and the mean of the band around it. */
  readonly subject: { readonly luma: number; readonly contrast: number; readonly around: number };
  /** One line for each limit the frame breaks, empty when clear. */
  readonly faults: readonly string[];
  readonly clear: boolean;
}

/**
 * Judges a rendered frame's tone against its shot's intended lighting (`intent`, default day). It never changes the
 * frame: it reports and fails. Under any intent it catches accidental darkness: an exposure outside the intent's range,
 * more crushed blacks or clipped whites than it allows, a light that should be on rendering dark, and above all a
 * subject that cannot be read, judged by its local contrast and its luma against its surroundings rather than by the
 * frame's overall brightness (a night storm's ship that its lights and spray pick out passes; one gone into black does
 * not). Display luma is ITU-R BT.709 on the coded values, as a waveform reads them; tonal weight in the lower third
 * after G. Mercado, "The Filmmaker's Eye", 2011.
 * @throws RangeError for an image that is not `{width, height, data}` RGBA bytes, an unknown intent, or a region or
 *   limit out of 0..1.
 * @example
 * const frame = { width: 2, height: 3, data: new Uint8Array(24).fill(120) };
 * console.log(frameTone(frame, { intent: 'day' }).faults); // the middle has no contrast: the subject does not read
 */
export function frameTone(
  image: { readonly width: number; readonly height: number; readonly data: ArrayLike<number> },
  limits: ToneLimits = {},
): FrameTone {
  const { width, height, data } = image ?? ({} as never);
  check(
    Number.isInteger(width) &&
      Number.isInteger(height) &&
      width > 0 &&
      height > 0 &&
      data?.length >= width * height * 4,
    'frameTone needs {width, height, data} with 4 bytes a pixel',
  );
  const intent = limits.intent ?? 'day';
  check(Object.hasOwn(TONE_INTENTS, intent), `frameTone knows the intents ${Object.keys(TONE_INTENTS).join(', ')}`);
  const p = {
      ...TONE_INTENTS[intent],
      ...Object.fromEntries(Object.entries(limits).filter(([, v]) => v !== undefined)),
    } as ToneProfile & ToneLimits,
    subjectRegion = limits.subject ?? ([0.25, 0.25, 0.75, 0.75] as const),
    minContrast = limits.subjectContrast ?? 0.025,
    minSeparation = limits.subjectSeparation ?? 0.04,
    region = (r: FrameRegion) => {
      check(
        r.length === 4 && r.every((v) => v >= 0 && v <= 1) && r[2] > r[0] && r[3] > r[1],
        'a frame region is [x0, y0, x1, y1] in 0..1',
      );
      return [
        Math.floor(r[0] * width),
        Math.floor(r[1] * height),
        Math.max(Math.floor(r[0] * width) + 1, Math.ceil(r[2] * width)),
        Math.max(Math.floor(r[1] * height) + 1, Math.ceil(r[3] * height)),
      ];
    };
  check(
    [p.threshold, p.dark, p.lowerDark, p.blackClip, p.whiteClip, p.luma[0], p.luma[1]].every((v) => v >= 0 && v <= 1) &&
      p.luma[1] > p.luma[0],
    'tone limits must lie in 0..1, the luma range low to high',
  );
  const L = new Float32Array(width * height);
  for (let k = 0; k < width * height; k++)
    L[k] = (0.2126 * data[k * 4] + 0.7152 * data[k * 4 + 1] + 0.0722 * data[k * 4 + 2]) / 255;
  const lowerFrom = Math.floor((height * 2) / 3);
  let dark = 0,
    lower = 0,
    black = 0,
    white = 0,
    sum = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const l = L[y * width + x];
      sum += l;
      if (l < p.threshold) {
        dark++;
        if (y >= lowerFrom) lower++;
      }
      if (l < 2 / 255) black++;
      if (l > 253 / 255) white++;
    }
  const n = width * height,
    stats = (r: number[], hole?: number[]) => {
      let s = 0,
        s2 = 0,
        c = 0,
        top = 0;
      for (let y = r[1]; y < r[3]; y++)
        for (let x = r[0]; x < r[2]; x++) {
          if (hole && x >= hole[0] && x < hole[2] && y >= hole[1] && y < hole[3]) continue;
          const l = L[y * width + x];
          (s += l), (s2 += l * l), c++, (top = Math.max(top, l));
        }
      const mean = c ? s / c : 0;
      return { mean, spread: c ? Math.sqrt(Math.max(0, s2 / c - mean * mean)) : 0, top, count: c };
    };
  const sr = region(subjectRegion),
    pad = [
      Math.max(0, sr[0] - (sr[2] - sr[0]) / 2),
      Math.max(0, sr[1] - (sr[3] - sr[1]) / 2),
      Math.min(width, sr[2] + (sr[2] - sr[0]) / 2),
      Math.min(height, sr[3] + (sr[3] - sr[1]) / 2),
    ].map(Math.round),
    inside = stats(sr),
    around = stats(pad, sr);
  const result = {
    dark: dark / n,
    lowerDark: lower / ((height - lowerFrom) * width),
    blackClip: black / n,
    whiteClip: white / n,
    luma: sum / n,
    subject: { luma: inside.mean, contrast: inside.spread, around: around.count ? around.mean : inside.mean },
  };
  const faults: string[] = [],
    pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  if (result.luma < p.luma[0] || result.luma > p.luma[1])
    faults.push(`exposure: mean luma ${result.luma.toFixed(3)} outside ${intent}'s ${p.luma[0]} to ${p.luma[1]}`);
  if (result.dark > p.dark) faults.push(`dark: ${pct(result.dark)} of the frame, ${intent} allows ${pct(p.dark)}`);
  if (result.lowerDark > p.lowerDark)
    faults.push(`lower third: ${pct(result.lowerDark)} dark, ${intent} allows ${pct(p.lowerDark)}`);
  if (result.blackClip > p.blackClip)
    faults.push(`crushed blacks: ${pct(result.blackClip)}, ${intent} allows ${pct(p.blackClip)}`);
  if (result.whiteClip > p.whiteClip)
    faults.push(`clipped whites: ${pct(result.whiteClip)}, ${intent} allows ${pct(p.whiteClip)}`);
  if (inside.spread < minContrast && Math.abs(result.subject.luma - result.subject.around) < minSeparation)
    faults.push(
      `subject: no contrast (${inside.spread.toFixed(3)}) and no separation from its surroundings, it cannot be read`,
    );
  for (const [i, light] of (limits.lights ?? []).entries()) {
    const s = stats(region(light));
    if (s.top < 0.5)
      faults.push(`light ${i}: brightest luma ${s.top.toFixed(3)}, a light that should be on renders dark`);
  }
  return { ...result, faults, clear: faults.length === 0 };
}

/** Options of {@link thinFromMesh}. */
export interface ThinMeshOptions {
  /** A triangle no wider than twice this across its longest edge is part of a thin thing, metres. Default 0.1. */
  readonly maxRadius?: number;
  /** Its opacity as an occluder. Default 1. */
  readonly opacity?: number;
}

/**
 * The thin things of a triangle mesh as {@link ThinOccluder} capsules: each triangle whose height over its longest edge
 * is at most twice `maxRadius` (a wire's ribbon or tube, a dropper, a rod) gives a capsule along that edge, as wide as
 * the triangle. Broad triangles are left out: they are not thin. For catenary and other wire meshes.
 * @throws RangeError for positions or indices that are not whole vectors and triangles, or a maxRadius not above 0.
 * @example
 * // A wire 20 m long as a 2 cm ribbon: two long thin triangles.
 * const wire = thinFromMesh([0, 6, 0, 20, 6, 0, 20, 6.02, 0, 0, 6.02, 0], [0, 1, 2, 0, 2, 3]);
 * console.log(wire.length); // 2
 */
export function thinFromMesh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: ThinMeshOptions = {},
): ThinOccluder[] {
  const { maxRadius = 0.1, opacity = 1 } = options;
  check(
    positions.length % 3 === 0 && indices.length % 3 === 0 && maxRadius > 0,
    'thinFromMesh needs xyz positions, whole triangles and a maxRadius above 0',
  );
  const out: ThinOccluder[] = [],
    at = (k: number): Vec3 => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]] as unknown as Vec3;
  for (let t = 0; t < indices.length; t += 3) {
    const p = [at(indices[t]), at(indices[t + 1]), at(indices[t + 2])];
    let best = -1,
      e = 0;
    for (let k = 0; k < 3; k++) {
      const a = p[k],
        b = p[(k + 1) % 3],
        l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (l > best) (best = l), (e = k);
    }
    const a = p[e],
      b = p[(e + 1) % 3],
      c = p[(e + 2) % 3];
    if (!(best > 0)) continue;
    // The triangle's height over its longest edge: twice its area over that edge.
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2],
      vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2],
      area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx),
      across = area2 / best;
    if (across > 2 * maxRadius) continue;
    out.push({ a, b, radius: Math.max(across / 2, 0.005), ...(opacity < 1 ? { opacity } : {}) });
  }
  return out;
}

/** A planted tree's form in its own units, for {@link treeOccluders}. */
export interface TreeShape {
  /** Height of the crown's top over the root. */
  readonly top: number;
  /** Height of the crown's lowest point. */
  readonly crown: number;
  /** The crown's widest reach from the stem. */
  readonly spread: number;
  /** Share of light the crown stops, 0 to 1 (a bare larch much less than a spruce). Default 0.85. */
  readonly opacity?: number;
  /** Stem radius over tree height. Default 0.012 (a stem about a fiftieth of the height across). */
  readonly stem?: number;
}

/**
 * Each instance of a planted tree (column-major 4 x 4 world transforms, 16 floats each, as a scatter's readout gives
 * them) as two {@link Occluder}s: its stem, solid, and its crown, partly see-through. Instances whose root lies farther
 * than `within.radius` from `within.centre` ([x, z]) are left out.
 * @throws RangeError for transforms that are not whole matrices or a shape that is not positive.
 * @example
 * const one = treeOccluders([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, -3, 1], { top: 20, crown: 6, spread: 3 });
 * console.log(one.length); // 2
 */
export function treeOccluders(
  transforms: ArrayLike<number>,
  shape: TreeShape,
  within?: { readonly centre: readonly [number, number]; readonly radius: number },
): Occluder[] {
  check(transforms.length % 16 === 0, 'treeOccluders needs 16 floats a transform');
  check(
    shape?.top > 0 && shape.crown >= 0 && shape.crown < shape.top && shape.spread > 0,
    'a tree shape needs a top over its crown and a spread above 0',
  );
  const out: Occluder[] = [],
    opacity = shape.opacity ?? 0.85,
    stem = shape.stem ?? 0.012;
  for (let k = 0; k < transforms.length; k += 16) {
    const x = transforms[k + 12],
      y = transforms[k + 13],
      z = transforms[k + 14],
      scale = Math.hypot(transforms[k], transforms[k + 1], transforms[k + 2]);
    if (within && Math.hypot(x - within.centre[0], z - within.centre[1]) > within.radius) continue;
    out.push({ x, z, bottom: y - 0.5, top: y + shape.top * scale, radius: Math.max(0.12, stem * shape.top * scale) });
    out.push({
      x,
      z,
      bottom: y + shape.crown * scale,
      top: y + shape.top * scale,
      radius: Math.max(0.3, 0.75 * shape.spread * scale),
      opacity,
    });
  }
  return out;
}
