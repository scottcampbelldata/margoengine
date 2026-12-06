// Steam locomotive valve gears as planar linkages: Walschaerts (Egide Walschaerts, 1844) and Stephenson link motion.
// Each is solved in closed form, link by link, as a chain of Assur groups (L. V. Assur, 1914): the crank, then each
// two-link group whose outer joints are already known (an RRR dyad: the meeting point of two circles; an RRP dyad: a
// circle meeting a straight guide), following the Assur-group method as set out by P. A. Simionescu, "Computer-Aided
// Graphing and Simulation Tools for AutoCAD Users", CRC Press, 2014, chapter 6 (https://doi.org/10.1201/b17904). The
// Walschaerts radius rod, combination lever and union link form a group of three links with two unknowns; it is reduced
// to one unknown (the lever's angle) and solved by bisection. The Stephenson link hangs on its lifting link and two
// eccentric rods, a group of three links whose pose is found by Newton's method from the design pose each time.
//
// The proportions follow the drawing-board rules of the period, read in G. Zeuner, "Treatise on Valve-Gears" (English
// translation by M. Mueller, 1868, public domain) and W. W. Wood, "Walschaert Locomotive Valve Gear" (1907, public domain,
// https://archive.org/details/walschaertlocom01woodgoog): the return crank is set so the link foot is in the same place at
// both dead centres, the link slot is struck to the radius rod's length about the radius rod's pin, and in mid gear the
// valve moves by the combination lever alone, pivoting about the radius rod pin: travel 2 x crank radius x (upper arm /
// lower arm), twice the lap and lead. Every pose is a
// function of the crank angle and the reverser alone: a seek is exact. Coordinates are a side view in metres, x along
// the frame toward the cylinder, y up, the driving axle at the origin; angles in radians, counter-clockwise.

/** A point of a valve gear's side view: `[x, y]` in metres. */
export type GearPoint = readonly [number, number];

/** The design of a {@link WalschaertsGear}; every length in metres. */
export interface WalschaertsOptions {
  /** Main crank radius (half the stroke). */
  readonly crankRadius: number;
  /** Connecting rod length, crank pin to crosshead pin. */
  readonly rodLength: number;
  /** Height of the cylinder's centre line above the axle. Default 0. */
  readonly cylinderHeight?: number;
  /** Return crank radius (the eccentric's throw). */
  readonly returnCrank: number;
  /** Which side of the main crank the return crank sits: 1 (default) or -1. */
  readonly returnCrankSide?: 1 | -1;
  /** The expansion link's trunnion, its fixed pivot. */
  readonly trunnion: GearPoint;
  /** Distance from the trunnion down the link to the eccentric rod's foot pin. */
  readonly linkFoot: number;
  /** Radius rod length: die block to the combination lever's radius rod pin. The link slot is struck to it. */
  readonly radiusRod: number;
  /** Height of the valve spindle's line above the axle. */
  readonly valveHeight: number;
  /** Combination lever: valve spindle pin to radius rod pin. */
  readonly leverUpper: number;
  /** Combination lever: valve spindle pin to union link pin (the whole lever, longer than `leverUpper`). */
  readonly leverLength: number;
  /** How far below the crosshead pin the crosshead arm carries the union link pin. Default 0. */
  readonly crossheadArm?: number;
  /** The largest die offset from the trunnion along the slot, the reverser's full gear. Default 0.8 x `linkFoot`. */
  readonly dieTravel?: number;
}

/** Every joint of a Walschaerts gear at one crank angle and reverser setting. */
export interface WalschaertsPose {
  /** Main crank pin. */
  readonly crankPin: GearPoint;
  readonly crosshead: GearPoint;
  /** The union link's pin on the crosshead arm. */
  readonly crossheadArm: GearPoint;
  /** Return crank pin (the eccentric rod's back end). */
  readonly returnCrankPin: GearPoint;
  /** Eccentric rod's front end, the link foot. */
  readonly linkFoot: GearPoint;
  /** The link's turn from its mid position (its slot square to the frame at the dead centres). */
  readonly linkAngle: number;
  /** The die block in the slot. */
  readonly die: GearPoint;
  /** Radius rod's front pin on the combination lever. */
  readonly radiusRodPin: GearPoint;
  /** Valve spindle crosshead pin, top of the combination lever. */
  readonly valveSpindle: GearPoint;
  /** Union link's pin, bottom of the combination lever. */
  readonly unionPin: GearPoint;
  /** The combination lever's turn from hanging straight down. */
  readonly leverAngle: number;
  /** The valve's displacement from its centre (mid gear, mid stroke), metres along x. */
  readonly valve: number;
}

const hyp = Math.hypot;
/** The meeting point of circles about a (radius ra) and b (radius rb) nearest `near`; undefined when they do not meet. */
function circles(a: GearPoint, ra: number, b: GearPoint, rb: number, near: GearPoint): GearPoint | undefined {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = hyp(dx, dy);
  if (!(d > 0) || d > ra + rb || d < Math.abs(ra - rb)) return undefined;
  const along = (ra * ra - rb * rb + d * d) / (2 * d), h = Math.sqrt(Math.max(0, ra * ra - along * along));
  const mx = a[0] + (along * dx) / d, my = a[1] + (along * dy) / d;
  const p: GearPoint = [mx - (h * dy) / d, my + (h * dx) / d], q: GearPoint = [mx + (h * dy) / d, my - (h * dx) / d];
  return hyp(p[0] - near[0], p[1] - near[1]) <= hyp(q[0] - near[0], q[1] - near[1]) ? p : q;
}
const turn = (p: GearPoint, a: number): GearPoint => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a)];
const add = (a: GearPoint, b: GearPoint): GearPoint => [a[0] + b[0], a[1] + b[1]];
const positive = (name: string, v: unknown): number => {
  if (typeof v !== 'number' || !(v > 0) || !Number.isFinite(v)) throw new TypeError(`${name} must be a positive length in metres`);
  return v;
};
const finite = (name: string, v: unknown, fallback?: number): number => {
  const x = v ?? fallback;
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new TypeError(`${name} must be a finite number`);
  return x;
};
const point = (name: string, v: unknown): GearPoint => {
  if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) throw new TypeError(`${name} must be an [x, y] point`);
  return [v[0], v[1]];
};

/** Crank pin and crosshead (an RRP dyad: the rod's circle meets the cylinder line ahead of the crank). */
function crankAndCrosshead(R: number, L: number, yc: number, angle: number): [GearPoint, GearPoint] {
  const pin: GearPoint = [R * Math.cos(angle), R * Math.sin(angle)];
  return [pin, [pin[0] + Math.sqrt(L * L - (yc - pin[1]) ** 2), yc]];
}

/**
 * Walschaerts valve gear: a return crank on the main crank pin swings the expansion link about its trunnion through the
 * eccentric rod; the die block, set in the link's slot by the reverser, drives the radius rod; the combination lever adds
 * the crosshead's motion through the union link and moves the valve spindle. `pose(crank, reverser)` gives every joint.
 * The rod lengths not given (eccentric rod, union link) follow from the design: the eccentric rod reaches the link foot
 * with the link square at both dead centres, and the union link holds the lever hanging straight at mid stroke in mid
 * gear.
 * @example
 * const gear = new WalschaertsGear({
 *   crankRadius: 0.33, rodLength: 3.0, returnCrank: 0.18, trunnion: [1.7, 0.75], linkFoot: 0.38,
 *   radiusRod: 1.9, valveHeight: 0.85, leverUpper: 0.1, leverLength: 0.95, crossheadArm: 0.05,
 * });
 * const { die, valveSpindle, valve } = gear.pose(Math.PI / 3, 0.75); // three quarters of full forward gear
 * @throws TypeError for a missing or non-positive length; RangeError when the design cannot close its loops.
 */
export class WalschaertsGear {
  readonly options: Readonly<Required<WalschaertsOptions>>;
  /** The derived eccentric rod length. */
  readonly eccentricRod: number;
  /** The derived union link length. */
  readonly unionLink: number;
  private readonly phase: number;
  private slotCentre: GearPoint;
  private readonly valveCentre: number;
  constructor(options: WalschaertsOptions) {
    const R = positive('crankRadius', options.crankRadius), L = positive('rodLength', options.rodLength);
    const yc = finite('cylinderHeight', options.cylinderHeight, 0), re = positive('returnCrank', options.returnCrank);
    const side = options.returnCrankSide ?? 1;
    if (side !== 1 && side !== -1) throw new TypeError('returnCrankSide must be 1 or -1');
    const C = point('trunnion', options.trunnion), hf = positive('linkFoot', options.linkFoot);
    const Lr = positive('radiusRod', options.radiusRod), yv = finite('valveHeight', options.valveHeight);
    const a = positive('leverUpper', options.leverUpper), l = positive('leverLength', options.leverLength);
    if (!(l > a)) throw new RangeError('leverLength must be longer than leverUpper: the union link pin is below the radius rod pin');
    const arm = finite('crossheadArm', options.crossheadArm, 0), dieTravel = positive('dieTravel', options.dieTravel ?? 0.8 * hf);
    if (!(L > R + Math.abs(yc))) throw new RangeError('rodLength must reach the cylinder line from every crank angle');
    this.options = { crankRadius: R, rodLength: L, cylinderHeight: yc, returnCrank: re, returnCrankSide: side, trunnion: C,
      linkFoot: hf, radiusRod: Lr, valveHeight: yv, leverUpper: a, leverLength: l, crossheadArm: arm, dieTravel };
    // The return crank square to the line from the axle to the link foot at the dead centres: the foot is then
    // equidistant from the return crank pin at both, so the link is square at both (Wood 1907, setting the return crank).
    const foot: GearPoint = [C[0], C[1] - hf];
    this.phase = Math.atan2(foot[1], foot[0]) + side * (Math.PI / 2);
    this.eccentricRod = hyp(foot[0], foot[1], re);
    // Mid gear at mid stroke: the die on the trunnion, the lever hanging straight; the radius rod pin sets the valve's
    // centre and the slot is struck about it.
    const A0y = yv - a, reach = Lr * Lr - (A0y - C[1]) ** 2;
    if (!(reach > 0)) throw new RangeError('radiusRod cannot reach from the trunnion to the lever at the valve height');
    const A0: GearPoint = [C[0] + Math.sqrt(reach), A0y];
    this.valveCentre = A0[0];
    this.slotCentre = [A0[0] - C[0], A0[1] - C[1]];
    const [, X] = crankAndCrosshead(R, L, yc, Math.PI / 2);
    this.unionLink = hyp(A0[0] - X[0], yv - l - (yc - arm));
    // The slot struck about the radius rod pin at the dead centres in mid gear (the die then on the trunnion, wherever
    // the slot's centre is): moving the die along the slot there leaves the pin, and so the lead, where it is. The two
    // dead centres put the pin a little apart, so the slot takes the mean of their directions from the trunnion.
    const pin = (crank: number) => {
      const p = this.pose(crank, 0).radiusRodPin;
      return Math.atan2(p[1] - C[1], p[0] - C[0]);
    };
    const [f, b] = [pin(0), pin(Math.PI)], mean = Math.atan2(Math.sin(f) + Math.sin(b), Math.cos(f) + Math.cos(b));
    this.slotCentre = [Lr * Math.cos(mean), Lr * Math.sin(mean)];
    for (const crank of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) for (const r of [-1, 0, 1]) this.pose(crank, r);
  }
  /**
   * Every joint at `crank` radians (0: the crank pin straight ahead, the piston at the front of its stroke) and
   * `reverser` from -1 (full backward gear) through 0 (mid gear) to 1 (full forward gear).
   * @throws RangeError for a reverser outside -1 to 1, or where a loop cannot close.
   */
  pose(crank: number, reverser: number): WalschaertsPose {
    if (!Number.isFinite(crank)) throw new TypeError('crank must be a finite angle in radians');
    if (!(reverser >= -1 && reverser <= 1)) throw new RangeError(`reverser must be -1 to 1; got ${reverser}`);
    const o = this.options, C = o.trunnion;
    const [crankPin, crosshead] = crankAndCrosshead(o.crankRadius, o.rodLength, o.cylinderHeight, crank);
    const crossheadArm: GearPoint = [crosshead[0], crosshead[1] - o.crossheadArm];
    const e = crank + this.phase, returnCrankPin: GearPoint = [o.returnCrank * Math.cos(e), o.returnCrank * Math.sin(e)];
    const foot0: GearPoint = [C[0], C[1] - o.linkFoot];
    const linkFoot = circles(C, o.linkFoot, returnCrankPin, this.eccentricRod, foot0);
    if (!linkFoot) throw new RangeError('Walschaerts: the eccentric rod cannot reach the link foot at this crank angle');
    const linkAngle = Math.atan2(linkFoot[1] - C[1], linkFoot[0] - C[0]) + Math.PI / 2;
    // The die on the slot's arc (radius = radius rod, about the slot centre), `u` along it from the trunnion, up positive.
    const u = reverser * o.dieTravel, k = this.slotCentre, back = Math.atan2(-k[1], -k[0]);
    // Turning by +s about the slot centre moves the die by +s x radius x cos(back) in y at the trunnion: pick the sense
    // that takes a positive u up the link.
    const s = (Math.cos(back) < 0 ? -u : u) / o.radiusRod;
    const die = add(C, turn([k[0] + o.radiusRod * Math.cos(back + s), k[1] + o.radiusRod * Math.sin(back + s)], linkAngle));
    // Lever: for its angle b, the union link fixes the spindle's x; the radius rod's length is then the one equation left.
    const yv = o.valveHeight, a = o.leverUpper, l = o.leverLength;
    const spindleX = (b: number): number | undefined => {
      const dy = yv - l * Math.cos(b) - crossheadArm[1], r = this.unionLink * this.unionLink - dy * dy;
      return r >= 0 ? crossheadArm[0] - l * Math.sin(b) + Math.sqrt(r) : undefined;
    };
    const miss = (b: number): number | undefined => {
      const vx = spindleX(b);
      return vx === undefined ? undefined : hyp(vx + a * Math.sin(b) - die[0], yv - a * Math.cos(b) - die[1]) - o.radiusRod;
    };
    let lo = -0.7, hi = 0.7, flo = miss(lo), fhi = miss(hi);
    if (flo === undefined || fhi === undefined || flo * fhi > 0)
      throw new RangeError('Walschaerts: the radius rod, combination lever and union link cannot close at this crank angle');
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2, fm = miss(mid)!;
      if (fm === 0) (lo = mid), (hi = mid);
      else if (fm * flo! < 0) hi = mid;
      else (lo = mid), (flo = fm);
    }
    const leverAngle = (lo + hi) / 2, vx = spindleX(leverAngle)!;
    const dir: GearPoint = [Math.sin(leverAngle), -Math.cos(leverAngle)];
    return {
      crankPin, crosshead, crossheadArm, returnCrankPin, linkFoot, linkAngle, die,
      radiusRodPin: [vx + a * dir[0], yv + a * dir[1]],
      valveSpindle: [vx, yv],
      unionPin: [vx + l * dir[0], yv + l * dir[1]],
      leverAngle,
      valve: vx - this.valveCentre,
    };
  }
}

/** The design of a {@link StephensonGear}; every length in metres. */
export interface StephensonOptions {
  /** Main crank radius (half the stroke). */
  readonly crankRadius: number;
  /** Connecting rod length, crank pin to crosshead pin. */
  readonly rodLength: number;
  /** Height of the cylinder's centre line above the axle. Default 0. */
  readonly cylinderHeight?: number;
  /** Throw of each eccentric. */
  readonly eccentric: number;
  /** Angular advance: each eccentric sits 90 degrees plus this ahead of (forward) or behind (backward) the crank. */
  readonly advance: number;
  /** The link's centre in mid gear with the crank at its dead centre toward the link. */
  readonly link: GearPoint;
  /** Distance along the slot from the link's centre to each eccentric rod pin. */
  readonly linkHalf: number;
  /**
   * 'open' (default): with the crank on the dead centre away from the link the rods do not cross; 'crossed': they do.
   * Open rods give a lead that grows as the gear is shortened, crossed rods one that shrinks (Zeuner 1868).
   */
  readonly rods?: 'open' | 'crossed';
  /** The lifting link, from the weigh shaft arm down to the link's centre. Default 0.5. */
  readonly liftingLink?: number;
  /** The weigh shaft arm's length; the arm lies level, pointing back, in mid gear. Default 0.3. */
  readonly weighShaftArm?: number;
  /** How far full gear lifts or lowers the link from mid gear. Default 0.8 x `linkHalf`. */
  readonly dieTravel?: number;
}

/** Every joint of a Stephenson gear at one crank angle and reverser setting. */
export interface StephensonPose {
  readonly crankPin: GearPoint;
  readonly crosshead: GearPoint;
  readonly forwardEccentric: GearPoint;
  readonly backwardEccentric: GearPoint;
  /** The eccentric rods' pins on the link: top and bottom of the slot. */
  readonly topPin: GearPoint;
  readonly bottomPin: GearPoint;
  /** The link's centre, where the lifting link holds it, and its turn from square. */
  readonly linkCentre: GearPoint;
  readonly linkAngle: number;
  /** The lifting link's top pin on the weigh shaft arm. */
  readonly liftingPin: GearPoint;
  /** The die block, on the valve rod's line, in the slot. */
  readonly die: GearPoint;
  /** The valve's displacement from its centre (half way between its mid-gear dead-centre places), metres along x. */
  readonly valve: number;
}

/**
 * Stephenson link motion: two eccentrics on the driving axle, one set for forward running and one for backward, drive
 * the two ends of a curved slotted link through their rods; the reverser raises or lowers the link on its lifting link
 * so the die block, fixed on the valve rod's line, takes more of one eccentric's motion or the other's. The link is
 * curved to the eccentric rods' length about the axle side. `pose(crank, reverser)` gives every joint.
 * @example
 * const gear = new StephensonGear({
 *   crankRadius: 0.3, rodLength: 2.8, eccentric: 0.07, advance: 0.35, link: [1.4, 0], linkHalf: 0.16,
 * });
 * const { die, linkCentre, valve } = gear.pose(Math.PI / 2, -1); // full backward gear
 * @throws TypeError for a missing or non-positive length; RangeError when the design cannot close its loops.
 */
export class StephensonGear {
  readonly options: Readonly<Required<StephensonOptions>>;
  /** The derived eccentric rod lengths, to the top and the bottom pin. */
  readonly topRod: number;
  readonly bottomRod: number;
  private readonly radius: number;
  private readonly weighShaft: GearPoint;
  private valveCentre = 0;
  /** +1 when the forward eccentric drives the top pin. */
  private readonly forwardTop: 1 | -1;
  constructor(options: StephensonOptions) {
    const R = positive('crankRadius', options.crankRadius), L = positive('rodLength', options.rodLength);
    const yc = finite('cylinderHeight', options.cylinderHeight, 0), e = positive('eccentric', options.eccentric);
    const advance = finite('advance', options.advance);
    if (!(advance >= 0 && advance < Math.PI / 2)) throw new RangeError('advance must be 0 to below 90 degrees, in radians');
    const link = point('link', options.link), h = positive('linkHalf', options.linkHalf);
    const rods = options.rods ?? 'open';
    if (rods !== 'open' && rods !== 'crossed') throw new TypeError("rods must be 'open' or 'crossed'");
    const Ls = positive('liftingLink', options.liftingLink ?? 0.5), rw = positive('weighShaftArm', options.weighShaftArm ?? 0.3);
    const dieTravel = positive('dieTravel', options.dieTravel ?? 0.8 * h);
    if (!(dieTravel < h)) throw new RangeError('dieTravel must stay inside the slot: below linkHalf');
    if (!(dieTravel < rw)) throw new RangeError('dieTravel must be below weighShaftArm, which lifts the link by it');
    if (!(L > R + Math.abs(yc))) throw new RangeError('rodLength must reach the cylinder line from every crank angle');
    if (!(link[0] > 0)) throw new RangeError('the link must stand ahead of the axle (x above 0)');
    this.options = { crankRadius: R, rodLength: L, cylinderHeight: yc, eccentric: e, advance, link, linkHalf: h, rods,
      liftingLink: Ls, weighShaftArm: rw, dieTravel };
    // Open rods: with the crank on the dead centre away from the link (pointing back), the higher eccentric drives the
    // top pin. There the backward eccentric is the higher one.
    const back = (crank: number) => crank - Math.PI / 2 - advance;
    const higherIsBackward = Math.sin(back(Math.PI)) > Math.sin(Math.PI + Math.PI / 2 + advance);
    this.forwardTop = (rods === 'open') === higherIsBackward ? -1 : 1;
    this.radius = hyp(link[0], link[1]);
    const T0 = this.slot(link, 0, h), B0 = this.slot(link, 0, -h);
    const [ef, eb] = this.eccentrics(0);
    const [top, bottom] = this.forwardTop > 0 ? [ef, eb] : [eb, ef];
    this.topRod = hyp(T0[0] - top[0], T0[1] - top[1]);
    this.bottomRod = hyp(B0[0] - bottom[0], B0[1] - bottom[1]);
    this.weighShaft = [link[0] + rw, link[1] + Ls];
    // The valve's centre: half way between its places at the two dead centres in mid gear.
    this.valveCentre = (this.pose(0, 0).valve + this.pose(Math.PI, 0).valve) / 2;
    for (const crank of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) for (const r of [-1, 0, 1]) this.pose(crank, r);
  }
  /** The forward and backward eccentric centres at a crank angle. */
  private eccentrics(crank: number): [GearPoint, GearPoint] {
    const { eccentric: e, advance } = this.options, f = crank + Math.PI / 2 + advance, b = crank - Math.PI / 2 - advance;
    return [[e * Math.cos(f), e * Math.sin(f)], [e * Math.cos(b), e * Math.sin(b)]];
  }
  /** The point `t` metres along the slot from the link's centre (up positive), the link at `centre` turned `angle`. */
  private slot(centre: GearPoint, angle: number, t: number): GearPoint {
    const r = this.radius, a = t / r;
    return add(centre, turn([-r + r * Math.cos(a), r * Math.sin(a)], angle));
  }
  /**
   * Every joint at `crank` radians (0: the crank pin pointing at the link) and `reverser` from -1 (full backward gear)
   * through 0 (mid gear) to 1 (full forward gear).
   * @throws RangeError for a reverser outside -1 to 1, or where the link cannot be posed.
   */
  pose(crank: number, reverser: number): StephensonPose {
    if (!Number.isFinite(crank)) throw new TypeError('crank must be a finite angle in radians');
    if (!(reverser >= -1 && reverser <= 1)) throw new RangeError(`reverser must be -1 to 1; got ${reverser}`);
    const o = this.options, h = o.linkHalf;
    const [crankPin, crosshead] = crankAndCrosshead(o.crankRadius, o.rodLength, o.cylinderHeight, crank);
    const [forwardEccentric, backwardEccentric] = this.eccentrics(crank);
    const [top, bottom] = this.forwardTop > 0 ? [forwardEccentric, backwardEccentric] : [backwardEccentric, forwardEccentric];
    // Full forward gear brings the forward eccentric's pin to the valve line: the link moves the other way.
    const lift = -this.forwardTop * reverser * o.dieTravel, w = Math.asin(lift / o.weighShaftArm);
    const liftingPin: GearPoint = [this.weighShaft[0] - o.weighShaftArm * Math.cos(w), this.weighShaft[1] + o.weighShaftArm * Math.sin(w)];
    // The link's pose (x, y, turn): three rods' lengths, by Newton's method from the design pose every time.
    const residual = (x: number, y: number, a: number): [number, number, number] => {
      const T = this.slot([x, y], a, h), B = this.slot([x, y], a, -h);
      return [
        hyp(T[0] - top[0], T[1] - top[1]) - this.topRod,
        hyp(B[0] - bottom[0], B[1] - bottom[1]) - this.bottomRod,
        hyp(x - liftingPin[0], y - liftingPin[1]) - o.liftingLink,
      ];
    };
    let v: [number, number, number] = [o.link[0], o.link[1], 0];
    let f = residual(...v);
    for (let i = 0; i < 50 && Math.max(...f.map(Math.abs)) > 1e-13; i++) {
      const d = 1e-7, J = [0, 1, 2].map((k) => {
        const p = [...v] as [number, number, number], m = [...v] as [number, number, number];
        p[k] += d;
        m[k] -= d;
        const fp = residual(...p), fm = residual(...m);
        return fp.map((x, r) => (x - fm[r]) / (2 * d));
      }); // J[k][r] = d f_r / d v_k
      const det = (m: number[][]) =>
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const A = [0, 1, 2].map((r) => [J[0][r], J[1][r], J[2][r]]), D = det(A);
      if (!(Math.abs(D) > 1e-18)) break;
      const step = [0, 1, 2].map((k) => det(A.map((row, r) => row.map((x, c) => (c === k ? -f[r] : x)))) / D);
      v = [v[0] + step[0], v[1] + step[1], v[2] + step[2]];
      f = residual(...v);
    }
    if (!(Math.max(...f.map(Math.abs)) < 1e-9)) throw new RangeError('Stephenson: the link cannot hang on its rods at this crank angle and reverser');
    const [cx, cy, linkAngle] = v, linkCentre: GearPoint = [cx, cy];
    // The die on the valve rod's line (the link centre's height in the design): where the slot crosses it.
    const yv = o.link[1], g = (t: number) => this.slot(linkCentre, linkAngle, t)[1] - yv;
    let lo = -h, hi = h, glo = g(lo);
    if (glo * g(hi) > 0) throw new RangeError('Stephenson: the slot no longer crosses the valve rod line');
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2, gm = g(mid);
      if (gm * glo <= 0) hi = mid;
      else (lo = mid), (glo = gm);
    }
    const die = this.slot(linkCentre, linkAngle, (lo + hi) / 2);
    return {
      crankPin, crosshead, forwardEccentric, backwardEccentric,
      topPin: this.slot(linkCentre, linkAngle, h), bottomPin: this.slot(linkCentre, linkAngle, -h),
      linkCentre, linkAngle, liftingPin, die: [die[0], yv], valve: die[0] - o.link[0] - this.valveCentre,
    };
  }
}
