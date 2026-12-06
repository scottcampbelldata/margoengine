import { MargoError } from '@margoengine/math/errors';
import { cos, dot, pow, sin } from '@margoengine/math/pinned';
import { checkedAdhesion, evaluatedRailCreep, type RailAdhesion, railNumber, railSlipLimit } from './contact.js';
import { RailTrack, type RailPoint, type RailSample } from './track.js';

/**
 * The track under a wheel in the solver's own frame: `right` points to the left of travel (lateral sway, roll and the
 * wheel side -1 is the right rail), cant + raising the right rail; the rail heights follow the wheels. The public
 * {@link RailTrack.sample} uses right = forward x up and cant + raising the left rail.
 */
export function wheelFrame(track: RailTrack, distance: number): RailSample {
  const s = track.sample(distance);
  return {
    ...s,
    right: [-s.right[0], -s.right[1], -s.right[2]],
    cant: -s.cant,
    leftHeight: s.rightHeight,
    rightHeight: s.leftHeight,
  };
}

/**
 * Nominal track gauges, metres between the rails' running edges: `standard` 1435 mm (UIC; EN 13848), `russian`
 * 1520 mm, `irish` 1600 mm, `iberian` 1668 mm and `indian` 1676 mm (broad), `cape` 1067 mm, `metre` 1000 mm,
 * `three-foot` 914 mm (the US narrow gauge of the Denver and Rio Grande) and `two-foot` 610 mm (narrow).
 */
export type RailGauge =
  | 'standard'
  | 'russian'
  | 'irish'
  | 'iberian'
  | 'indian'
  | 'cape'
  | 'metre'
  | 'three-foot'
  | 'two-foot';
export const RAIL_GAUGES: Readonly<Record<RailGauge, number>> = Object.freeze({
  standard: 1.435,
  russian: 1.52,
  irish: 1.6,
  iberian: 1.668,
  indian: 1.676,
  cape: 1.067,
  metre: 1,
  'three-foot': 0.914,
  'two-foot': 0.61,
});
/**
 * A named gauge's wheel contact base: the nominal gauge plus 65 mm, the rail-head-centre offset of EN 13803's 1500 mm
 * cant base for 1435 mm track. Light rails of narrow lines differ by a few millimetres; give `gauge` as a number
 * (metres between the wheel contact centres) to set it exactly.
 */
export const RAIL_HEAD_OFFSET = 0.065;

/**
 * One wheelset (axle) of a bogie: `at` its position from the bogie centre, + forward, m; its wheel tread radius and
 * mass; the most drive and brake torque it takes, N m (0 for none). `rack` makes it a rack pinion (Abt, US patent
 * 339,831, 1886: the pinion turns apart from the carrying wheels): its drive and brake act through a pinion of
 * `pinionRadius` on the rack wherever the track has a `'rack'` structure, with no adhesion limit, and nowhere else;
 * its wheels only carry.
 */
export interface RailAxleSpec {
  readonly at: number;
  readonly wheelRadius: number;
  readonly mass: number;
  readonly driveTorque: number;
  readonly brakeTorque: number;
  readonly rack?: { readonly pinionRadius: number };
}

/**
 * A bogie, truck, engine unit or rigid driving frame: `at` its pivot from the carbody centre, + forward, m; its mass
 * without its axles; its axles. `coupled` joins all its axles by side rods, so they turn as one (a steam
 * locomotive's coupled drivers slip together; Johnson, The Steam Locomotive, Simmons-Boardman 1942); their wheel radii
 * must match. An articulated locomotive (Mallet, Big Boy) is one car with an engine unit per group of drivers.
 */
export interface RailBogieSpec {
  readonly at: number;
  readonly mass: number;
  readonly axles: readonly RailAxleSpec[];
  readonly coupled?: boolean;
}

/**
 * A rail car's physical spec. Every vehicle value is required and a missing one fails by name (a library vehicle's
 * spec is never defaulted; tests and examples spread {@link RAIL_EXAMPLE_CAR}). The sprung carbody `mass` excludes
 * bogies and axles; stiffness and damping are per suspension point (primary per axle, secondary per bogie). The
 * wheel-rail contact constants (Hertz and creep stiffness, flange, tread, adhesion) keep their documented defaults.
 */
export interface RailCarSpec {
  readonly track: RailTrack;
  readonly distance: number;
  readonly speed?: number;
  readonly mass: number;
  /** A named gauge, or the distance between the wheel contact centres, m. */
  readonly gauge: number | RailGauge;
  readonly centreHeight: number;
  /** Two or more, at different positions, each with one or more axles; 31 axles at most. */
  readonly bogies: readonly RailBogieSpec[];
  readonly conicity: number;
  readonly primaryStiffness: number;
  readonly primaryDamping: number;
  readonly secondaryStiffness: number;
  readonly secondaryDamping: number;
  readonly contactStiffness?: number;
  readonly creepStiffness?: number;
  readonly flangeClearance?: number;
  readonly treadHalfWidth?: number;
  readonly flangeStiffness?: number;
  readonly dry?: RailAdhesion;
  readonly wet?: RailAdhesion;
  readonly wetness?: number;
  readonly wetnessWord?: number;
}

const exampleBogie = (at: number): RailBogieSpec => ({
  at,
  mass: 2000,
  axles: [-0.925, 0.925].map((a) => ({ at: a, wheelRadius: 0.35, mass: 650, driveTorque: 1600, brakeTorque: 2200 })),
});
/**
 * For tests and examples only, never a library vehicle: a 24 t sprung tram body on two 2 t bogies 6.6 m apart, each
 * with two 650 kg wheelsets 1.85 m apart on 0.35 m wheels, 1,600 N m drive and 2,200 N m brake per axle.
 */
export const RAIL_EXAMPLE_CAR: Omit<RailCarSpec, 'track' | 'distance'> = Object.freeze({
  mass: 24000,
  gauge: 1.435,
  centreHeight: 1.05,
  bogies: [exampleBogie(-3.3), exampleBogie(3.3)],
  conicity: 0.045,
  primaryStiffness: 7.5e5,
  primaryDamping: 9000,
  secondaryStiffness: 1.9e5,
  secondaryDamping: 16500,
});

/** Instrumentation for a physical wheelset and the current per-rail vertical reactions. */
export interface RailWheelset {
  readonly angle: number;
  readonly angularVelocity: number;
  readonly heave: number;
  readonly leftLoad: number;
  readonly rightLoad: number;
}

/**
 * The state of one rail car: distance and speed along the route, pose, body heave, sway, roll and pitch, each bogie's
 * motion (in declared order), forces, the lost-support axle bits, whether it derailed and its wheelsets (bogie by
 * bogie, in declared order).
 */
export interface RailCarState {
  readonly distance: number;
  readonly speed: number;
  readonly position: RailPoint;
  readonly forward: RailPoint;
  readonly up: RailPoint;
  readonly cant: number;
  readonly heave: number;
  readonly sway: number;
  readonly roll: number;
  readonly pitch: number;
  readonly bogieYaw: readonly number[];
  readonly bogieHeave: readonly number[];
  readonly bogieSway: readonly number[];
  /** Wheel-rail traction along the track, N. */
  readonly longitudinalForce: number;
  readonly lateralForce: number;
  readonly couplerForce: number;
  /** Rack pinion force along the track, N (0 off the rack). */
  readonly rackForce: number;
  /** One set bit per axle with at least one unsupported wheel. */
  readonly lostSupport: number;
  readonly derailment: boolean;
  readonly wheelsets: readonly RailWheelset[];
}

export interface Bogie {
  readonly at: number;
  readonly mass: number;
  readonly inertia: number;
  readonly yawLever: number;
  readonly restSecondary: number;
  readonly coupled: boolean;
  readonly axles: readonly number[];
  readonly base: number;
}
export interface Axle {
  /** From the carbody centre, + forward. */
  readonly at: number;
  readonly wheelRadius: number;
  readonly mass: number;
  readonly inertia: number;
  readonly driveTorque: number;
  readonly brakeTorque: number;
  /** 0 for an adhesion axle. */
  readonly pinionRadius: number;
  readonly restPrimary: number;
  readonly restDepth: number;
  readonly base: number;
}
export interface Car {
  readonly track: RailTrack;
  readonly distance: number;
  readonly speed: number;
  readonly mass: number;
  readonly gauge: number;
  readonly centreHeight: number;
  readonly conicity: number;
  readonly primaryStiffness: number;
  readonly primaryDamping: number;
  readonly secondaryStiffness: number;
  readonly secondaryDamping: number;
  readonly contactStiffness: number;
  readonly creepStiffness: number;
  readonly flangeClearance: number;
  readonly treadHalfWidth: number;
  readonly flangeStiffness: number;
  readonly dry: RailAdhesion;
  readonly wet: RailAdhesion;
  readonly wetness: number;
  readonly wetnessWord: number;
  readonly totalMass: number;
  readonly pitchInertia: number;
  readonly rollInertia: number;
  readonly bogies: readonly Bogie[];
  readonly axles: readonly Axle[];
  /** The car's record: its first word in the solver's car table and its length. */
  readonly offset: number;
  readonly words: number;
}

// Layout 2: a header, then BOGIE_WORDS per bogie, then AXLE_WORDS per axle.
export const DISTANCE = 0,
  SPEED = 1,
  SWAY = 2,
  SWAY_SPEED = 3,
  HEIGHT = 4,
  VERTICAL_SPEED = 5;
export const ROLL = 6,
  ROLL_SPEED = 7,
  PITCH = 8,
  PITCH_SPEED = 9;
export const LONGITUDINAL = 10,
  LATERAL = 11;
export const DRIVE = 12,
  BRAKE = 13,
  LOSS = 14,
  COUPLER = 15,
  DERAILED = 16,
  ROOF_REACTION = 17,
  ROOF_LATERAL = 18,
  RACK = 19;
export const HEADER_WORDS = 20,
  BOGIE_WORDS = 6,
  AXLE_WORDS = 6;
const MAX_AXLES = 31;

const DRY: RailAdhesion = { friction: 0.32, highSlipRatio: 0.58, decay: 0.4, adhesionFactor: 0.86, slipFactor: 0.58 };
const WET: RailAdhesion = { friction: 0.12, highSlipRatio: 0.4, decay: 0.7, adhesionFactor: 0.52, slipFactor: 0.28 };
const positive = (value: number, description: string) => railNumber(value, description, Number.MIN_VALUE);
const blend = (a: number, b: number, t: number) => a + (b - a) * t;
const magnitude = (v: number, bound: number) => Math.sign(v) * Math.min(Math.abs(v), bound);
const along = (p: RailPoint, a: RailPoint, x: number, b: RailPoint, y: number): RailPoint => [
  p[0] + a[0] * x + b[0] * y,
  p[1] + a[1] * x + b[1] * y,
  p[2] + a[2] * x + b[2] * y,
];

/** A vehicle value the spec must give: a missing one fails by name, never defaulted. */
function given<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === null)
    throw new MargoError(
      'state',
      `Give the rail car its ${name}; a vehicle spec has no default (tests spread RAIL_EXAMPLE_CAR).`,
    );
  return value;
}

function lateralAcceleration(speed: number, track: RailSample, gravity: RailPoint): number {
  // Curvature is signed in the surveyed route frame. The radial term is even in travel speed.
  return dot(gravity, track.right) - speed * speed * track.curvature * cos(track.cant);
}

/**
 * Static loads on supports at `x` sharing `weight` with equal springs (statically indeterminate beyond two): F = a + b x
 * with sum F = weight and sum F x = 0 about the carrier's centre.
 */
function shares(x: readonly number[], weight: number): number[] {
  if (x.length === 1) return [weight];
  const n = x.length,
    sx = x.reduce((p, v) => p + v, 0),
    sxx = x.reduce((p, v) => p + v * v, 0);
  if (sx === 0) return x.map(() => weight / n); // float division: equal shares
  const det = n * sxx - sx * sx;
  const a = (weight * sxx) / det, // float division: equal-spring statics
    b = (-weight * sx) / det; // float division: equal-spring statics
  return x.map((v) => a + b * v);
}

export function carOf(spec: RailCarSpec, gravity: RailPoint, offset = 0): Car {
  if (!(spec?.track instanceof RailTrack)) throw new MargoError('state', 'Give each rail car a surveyed RailTrack.');
  const mass = positive(given(spec.mass, 'carbody mass'), 'rail carbody mass');
  const named = given(spec.gauge, 'gauge');
  if (typeof named === 'string' && !Object.hasOwn(RAIL_GAUGES, named))
    throw new MargoError('state', `Choose a rail gauge of ${Object.keys(RAIL_GAUGES).join(', ')} or give metres.`);
  const gauge = positive(
    typeof named === 'string' ? RAIL_GAUGES[named] + RAIL_HEAD_OFFSET : named,
    'distance between wheel contact centres',
  );
  const centreHeight = positive(
    given(spec.centreHeight, 'centre height'),
    'carbody centre height above the rail plane',
  );
  const contactStiffness = positive(spec.contactStiffness ?? 1e8, 'wheel Hertz stiffness');
  const primaryStiffness = positive(given(spec.primaryStiffness, 'primary stiffness'), 'primary spring stiffness');
  const primaryDamping = railNumber(given(spec.primaryDamping, 'primary damping'), 'primary damping', 0);
  const secondaryStiffness = positive(
    given(spec.secondaryStiffness, 'secondary stiffness'),
    'secondary spring stiffness',
  );
  const secondaryDamping = railNumber(given(spec.secondaryDamping, 'secondary damping'), 'secondary damping', 0);
  const bogieSpecs = given(spec.bogies, 'bogies');
  if (!Array.isArray(bogieSpecs) || bogieSpecs.length < 2)
    throw new MargoError('state', 'Give a rail car two or more bogies (a four-wheel wagon: two one-axle bogies).');
  const count = bogieSpecs.reduce((n, b) => n + (Array.isArray(b?.axles) ? b.axles.length : 0), 0);
  if (count > MAX_AXLES) throw new MargoError('state', `Give a rail car at most ${MAX_AXLES} axles.`);
  const distance = railNumber(spec.distance, 'carbody initial arclength');
  const speed = railNumber(spec.speed ?? 0, 'initial rail speed');
  const g = Math.max(0, -dot(gravity, wheelFrame(spec.track, distance).up));
  const bogieAt = bogieSpecs.map((b, i) => railNumber(b?.at, `bogie ${i} position`));
  if (bogieAt.every((x) => x === bogieAt[0]))
    throw new MargoError('state', "Place a rail car's bogies at different positions.");
  const secondary = shares(bogieAt, mass * g);
  const bogies: Bogie[] = [],
    axles: Axle[] = [];
  let totalMass = mass;
  bogieSpecs.forEach((b: RailBogieSpec, k: number) => {
    const bogieMass = positive(given(b.mass, `bogie ${k} mass`), 'bogie mass');
    totalMass += bogieMass;
    const axleSpecs: readonly RailAxleSpec[] = b.axles;
    if (!Array.isArray(axleSpecs) || !axleSpecs.length)
      throw new MargoError('state', `Give bogie ${k} one or more axles.`);
    const local = axleSpecs.map((a, j) => railNumber(a?.at, `bogie ${k} axle ${j} position`));
    const spread = Math.max(...local) - Math.min(...local);
    const primary = shares(local, secondary[k]! + bogieMass * g);
    const first = axles.length;
    axleSpecs.forEach((a, j) => {
      const what = `bogie ${k} axle ${j}`;
      const wheelRadius = positive(given(a.wheelRadius, `${what} wheel radius`), 'wheel tread radius');
      const axleMass = positive(given(a.mass, `${what} mass`), 'wheelset mass');
      totalMass += axleMass;
      railNumber(speed / wheelRadius, 'representable initial wheel angular speed'); // float division: pure rolling
      const load = railNumber((primary[j]! + axleMass * g) * 0.5, 'finite static wheel reaction', 0);
      axles.push({
        at: bogieAt[k]! + local[j]!,
        wheelRadius,
        mass: axleMass,
        inertia: positive(0.5 * axleMass * wheelRadius * wheelRadius, 'finite wheelset inertia'),
        driveTorque: railNumber(given(a.driveTorque, `${what} drive torque`), 'drive torque limit', 0),
        brakeTorque: railNumber(given(a.brakeTorque, `${what} brake torque`), 'wheel brake torque limit', 0),
        pinionRadius: a.rack === undefined ? 0 : positive(a.rack?.pinionRadius, 'rack pinion radius'),
        restPrimary: primary[j]!,
        restDepth: railNumber(load > 0 ? pow(load / contactStiffness, 2 / 3) : 0, 'finite static wheel compression', 0), // float division: static Hertz preload ratio
        base: 0,
      });
    });
    const mine = axleSpecs.map((_, j) => first + j);
    if (b.coupled && new Set(mine.map((i) => axles[i]!.wheelRadius)).size !== 1)
      throw new MargoError('state', `Give bogie ${k}'s coupled axles one wheel radius; side rods turn them together.`);
    bogies.push({
      at: bogieAt[k]!,
      mass: bogieMass,
      // A one-axle bogie turns about its wheels' contact points (half the gauge either side).
      yawLever: spread > 0 ? local.reduce((p, u) => p + u * u, 0) : 0.5 * gauge * gauge,
      inertia: positive(
        spread > 0 ? (bogieMass * spread * spread) / 6 : (bogieMass * gauge * gauge) / 8,
        'finite bogie inertia',
      ), // float division: distributed bogie estimate
      restSecondary: secondary[k]!,
      coupled: b.coupled === true,
      axles: mine,
      base: offset + HEADER_WORDS + k * BOGIE_WORDS,
    });
  });
  const axleBase = offset + HEADER_WORDS + bogies.length * BOGIE_WORDS;
  axles.forEach((a, i) => Object.assign(a, { base: axleBase + i * AXLE_WORDS }));
  totalMass = positive(totalMass, 'finite total rail mass');
  const span = Math.max(...bogieAt) - Math.min(...bogieAt);
  const flangeClearance = positive(spec.flangeClearance ?? 0.008, 'wheel flange clearance');
  const treadHalfWidth = railNumber(spec.treadHalfWidth ?? 0.052, 'supported tread half width', flangeClearance);
  const wetnessWord = railNumber(spec.wetnessWord ?? 0, 'relative wetness word', 0);
  if (!Number.isSafeInteger(wetnessWord)) railNumber(NaN, 'integer relative wetness word');
  return {
    track: spec.track,
    distance,
    speed,
    mass,
    gauge,
    centreHeight,
    conicity: railNumber(given(spec.conicity, 'conicity'), 'equivalent conicity', 0, 0.5),
    primaryStiffness,
    primaryDamping,
    secondaryStiffness,
    secondaryDamping,
    contactStiffness,
    creepStiffness: positive(spec.creepStiffness ?? 600000, 'wheel creep stiffness'),
    flangeStiffness: positive(spec.flangeStiffness ?? 3e6, 'flange stiffness'),
    flangeClearance,
    treadHalfWidth,
    dry: checkedAdhesion(spec.dry ?? DRY),
    wet: checkedAdhesion(spec.wet ?? WET),
    wetness: railNumber(spec.wetness ?? 0, 'initial wetness', 0, 1),
    wetnessWord,
    totalMass,
    pitchInertia: positive((mass * span * span) / 12, 'finite pitch inertia'), // float division: slender carbody estimate
    rollInertia: positive((mass * gauge * gauge) / 8, 'finite roll inertia'), // float division: distributed carbody estimate
    bogies,
    axles,
    offset,
    words: HEADER_WORDS + bogies.length * BOGIE_WORDS + axles.length * AXLE_WORDS,
  };
}

/** The car's own record in the solver's car table. */
export function carRow(table: Float64Array, car: Car): Float64Array {
  return table.subarray(car.offset, car.offset + car.words);
}

/** Word `index` of an axle or bogie record relative to its car's record. */
const at = (car: Car, base: number) => base - car.offset;

export function initCar(words: Float64Array, car: Car) {
  words[DISTANCE] = car.distance;
  words[SPEED] = car.speed;
  for (const axle of car.axles) words[at(car, axle.base) + 1] = car.speed / axle.wheelRadius; // float division: initial pure rolling
}

/** Whether a rack axle's pinion is in the rack at car distance `distance`. */
export function inRack(car: Car, axle: Axle, distance: number): boolean {
  return axle.pinionRadius > 0 && car.track.structureAt(distance + axle.at, 'rack') !== null;
}

export function adhesionAt(car: Car, wetness: number): RailAdhesion {
  const { dry, wet } = car;
  return {
    friction: blend(dry.friction, wet.friction, wetness),
    highSlipRatio: blend(dry.highSlipRatio, wet.highSlipRatio, wetness),
    decay: blend(dry.decay, wet.decay, wetness),
    adhesionFactor: blend(dry.adhesionFactor, wet.adhesionFactor, wetness),
    slipFactor: blend(dry.slipFactor, wet.slipFactor, wetness),
  };
}

const hertz = (stiffness: number, compression: number) =>
  compression > 0 ? stiffness * compression * Math.sqrt(compression) : 0;

/** Symplectic update of one sprung coordinate, including damping already present in the force. */
function integrate(w: Float64Array, index: number, force: number, mass: number, dt: number): void {
  const velocity = w[index + 1]! + (dt * force) / mass; // float division: acceleration
  w[index + 1] = velocity;
  w[index] = w[index]! + dt * velocity;
}

interface BogieResult {
  vertical: number;
  lateral: number;
  traction: number;
  rack: number;
  contactSide: number;
  loss: number;
  unsupported: number;
}

function resolveBogie(
  w: Float64Array,
  car: Car,
  gravity: RailPoint,
  centre: RailSample,
  adhesion: RailAdhesion,
  bogie: Bogie,
  dt: number,
): BogieResult {
  const base = at(car, bogie.base);
  const fore = bogie.at;
  const y = w[base]!,
    yVelocity = w[base + 1]!;
  const z = w[base + 2]!,
    zVelocity = w[base + 3]!;
  const yaw = w[base + 4]!,
    yawSpeed = w[base + 5]!;
  const speed = w[SPEED]!;
  const halfGauge = car.gauge * 0.5;
  const vertical =
    bogie.restSecondary +
    car.secondaryStiffness * (y - w[HEIGHT]! - fore * w[PITCH]!) +
    car.secondaryDamping * (yVelocity - w[VERTICAL_SPEED]! - fore * w[PITCH_SPEED]!);
  const lateral = car.secondaryStiffness * (z - w[SWAY]!) + car.secondaryDamping * (zVelocity - w[SWAY_SPEED]!);
  let traction = 0,
    rack = 0,
    contactSide = 0,
    yawMoment = 0,
    axleLoad = 0,
    tags = 0,
    unsupported = 0;
  // Coupled axles (side rods) share one spin: their torques and inertias add.
  let rodTorque = 0,
    rodBrake = 0,
    rodInertia = 0;
  for (const i of bogie.axles) {
    const a = car.axles[i]!;
    const axle = at(car, a.base);
    const offset = a.at;
    const arm = offset - fore;
    const s = wheelFrame(car.track, w[DISTANCE]! + offset);
    const wheelY = w[axle + 2]!,
      wheelVy = w[axle + 3]!;
    const spring = a.restPrimary + car.primaryStiffness * (wheelY - y) + car.primaryDamping * (wheelVy - yVelocity);
    const linSlip = zVelocity + arm * yawSpeed - speed * yaw;
    const sideError = z + arm * yaw;
    const flange = sideError - magnitude(sideError, car.flangeClearance);
    const isTread = w[DERAILED] === 0 && s.supported && Math.abs(sideError) < car.treadHalfWidth;
    let axleForce = 0,
      axleSide = 0,
      axleTorque = 0,
      normals = 0;
    const omega = w[axle + 1]!;
    const rolling = Math.max(0.35, Math.abs(speed), Math.abs(omega) * a.wheelRadius);
    const inverseLong = 1 / car.totalMass + (a.wheelRadius * a.wheelRadius) / a.inertia; // float division: effective rolling mass
    for (let wheel = 0; wheel < 2; wheel++) {
      const side = 2 * wheel - 1;
      // Conicity compares the two wheel tread radii on the same rigid axle.
      const radius = Math.max(0.5 * a.wheelRadius, a.wheelRadius + side * car.conicity * sideError);
      const height = wheel === 0 ? s.leftHeight : s.rightHeight;
      const compression = a.restDepth + height - wheelY;
      const normal = isTread ? hertz(car.contactStiffness, compression) : 0;
      w[axle + 4 + wheel] = normal;
      if (!normal) continue;
      normals += normal;
      const longitudinalJacobian = 1 - side * halfGauge * s.curvature;
      const railSpeed = speed * longitudinalJacobian - side * halfGauge * yawSpeed;
      const relative = [railSpeed - radius * omega, linSlip] as const;
      const force = evaluatedRailCreep({
        slip: relative,
        rollingSpeed: rolling,
        normal,
        creepStiffness: car.creepStiffness,
        adhesion,
      });
      const scale = railSlipLimit(force, relative, [2 * inverseLong, 2 / bogie.mass], dt); // float division: both contacts share axle inertia
      axleForce += scale * (longitudinalJacobian * force[0] - yaw * force[1]);
      axleSide += scale * force[1];
      axleTorque -= scale * force[0] * radius;
      yawMoment -= side * halfGauge * force[0] * scale;
    }
    if (w[axle + 4] === 0 || w[axle + 5] === 0) tags |= 1 << i;
    if (!isTread) unsupported++;
    if (normals > 0) axleSide -= magnitude(flange * car.flangeStiffness, normals);
    traction += axleForce;
    contactSide += axleSide;
    yawMoment += arm * axleSide;
    // A rack pinion drives and brakes on the rack where there is one; its wheels only carry.
    let drive = a.driveTorque,
      brakeTorque = a.brakeTorque;
    if (a.pinionRadius > 0) {
      if (inRack(car, a, w[DISTANCE]!)) {
        const pull = (a.driveTorque * w[DRIVE]!) / a.pinionRadius; // float division: torque to tooth force
        const hold = Math.min((a.brakeTorque * w[BRAKE]!) / a.pinionRadius, (Math.abs(speed) * car.totalMass) / dt); // float division: tooth force, at most what stops the car this step
        rack += pull - Math.sign(speed) * hold;
      }
      drive = 0;
      brakeTorque = 0;
    }
    if (bogie.coupled) {
      rodTorque += axleTorque + drive * w[DRIVE]!;
      rodBrake += brakeTorque * w[BRAKE]!;
      rodInertia += a.inertia;
    } else {
      const spin = omega + (dt * (axleTorque + drive * w[DRIVE]!)) / a.inertia; // float division: wheel angular acceleration
      const brake = (dt * brakeTorque * w[BRAKE]!) / a.inertia; // float division: wheel brake rate
      const next = spin - magnitude(spin, brake);
      w[axle + 1] = next;
      w[axle] = w[axle]! + dt * next;
    }
    integrate(w, axle + 2, normals - spring + a.mass * dot(gravity, s.up), a.mass, dt);
    axleLoad += spring;
  }
  if (bogie.coupled) {
    const first = at(car, car.axles[bogie.axles[0]!]!.base);
    const spin = w[first + 1]! + (dt * rodTorque) / rodInertia; // float division: coupled wheel angular acceleration
    const next = spin - magnitude(spin, (dt * rodBrake) / rodInertia); // float division: coupled wheel brake rate
    for (const i of bogie.axles) {
      const axle = at(car, car.axles[i]!.base);
      w[axle + 1] = next;
      w[axle] = w[axle]! + dt * next;
    }
  }
  const lateralInFrame = lateralAcceleration(speed, centre, gravity);
  integrate(w, base, axleLoad - vertical + bogie.mass * dot(gravity, centre.up), bogie.mass, dt);
  integrate(w, base + 2, contactSide - lateral + bogie.mass * lateralInFrame, bogie.mass, dt);
  const yawSpring = 0.5 * car.primaryStiffness * bogie.yawLever;
  const yawDamping = 0.5 * car.primaryDamping * bogie.yawLever;
  integrate(w, base + 4, yawMoment - yawSpring * yaw - yawDamping * yawSpeed, bogie.inertia, dt);
  return { vertical, lateral, traction, rack, contactSide, loss: tags, unsupported };
}

export function stepCar(w: Float64Array, car: Car, gravity: RailPoint, wetness: number, dt: number): void {
  const centre = wheelFrame(car.track, w[DISTANCE]!);
  const adhesion = adhesionAt(car, wetness);
  let traction = 0,
    rack = 0,
    side = 0,
    loss = 0,
    unsupported = 0,
    vertical = 0,
    lateral = 0,
    pitchArm = 0;
  for (const bogie of car.bogies) {
    const r = resolveBogie(w, car, gravity, centre, adhesion, bogie, dt);
    traction += r.traction;
    rack += r.rack;
    side += r.contactSide;
    loss |= r.loss;
    unsupported += r.unsupported;
    vertical += r.vertical;
    lateral += r.lateral;
    pitchArm += bogie.at * r.vertical;
  }
  w[LONGITUDINAL] = traction;
  w[RACK] = rack;
  w[LATERAL] = side;
  w[LOSS] = loss;
  w[DERAILED] = w[DERAILED]! || Number(unsupported >= 2);
  const normalG = dot(gravity, centre.up);
  const lateralInFrame = lateralAcceleration(w[SPEED]!, centre, gravity);
  const pull = w[LONGITUDINAL]! + w[RACK]! + w[COUPLER]!;
  integrate(w, DISTANCE, pull + car.totalMass * dot(gravity, centre.tangent), car.totalMass, dt);
  integrate(w, HEIGHT, vertical + w[ROOF_REACTION]! + car.mass * normalG, car.mass, dt);
  integrate(w, SWAY, lateral + w[ROOF_LATERAL]! + car.mass * lateralInFrame, car.mass, dt);
  const cantLever = 0.5 * car.gauge;
  const rollStiffness = car.bogies.length * car.secondaryStiffness * cantLever * cantLever;
  const rollDamping = car.bogies.length * car.secondaryDamping * cantLever * cantLever;
  integrate(
    w,
    ROLL,
    lateralInFrame * car.mass * car.centreHeight - rollStiffness * w[ROLL]! - rollDamping * w[ROLL_SPEED]!,
    car.rollInertia,
    dt,
  );
  integrate(w, PITCH, pitchArm + car.centreHeight * pull, car.pitchInertia, dt);
}

export function readCar(w: Float64Array, car: Car): RailCarState {
  const { centre, tangent, right, up, cant } = wheelFrame(car.track, w[DISTANCE]!);
  // Sway and roll are + towards the left of travel; the cant is reported as the track gives it (+ raising the left rail).
  const roll = w[ROLL]!,
    pitch = w[PITCH]!;
  const forward = along([0, 0, 0], tangent, cos(pitch), up, sin(pitch));
  const tilted = along([0, 0, 0], up, cos(pitch), tangent, -sin(pitch));
  const bogie = (k: number) => car.bogies.map((b) => w[at(car, b.base) + k]!);
  return {
    distance: w[DISTANCE]!,
    speed: w[SPEED]!,
    position: along(centre, right, w[SWAY]!, up, w[HEIGHT]! + car.centreHeight),
    forward,
    up: along([0, 0, 0], tilted, cos(roll), right, sin(roll)),
    cant: -cant,
    heave: w[HEIGHT]!,
    sway: w[SWAY]!,
    roll,
    pitch,
    bogieYaw: bogie(4),
    bogieHeave: bogie(0),
    bogieSway: bogie(2),
    longitudinalForce: w[LONGITUDINAL]!,
    lateralForce: w[LATERAL]!,
    couplerForce: w[COUPLER]!,
    rackForce: w[RACK]!,
    lostSupport: w[LOSS]!,
    derailment: w[DERAILED] === 1,
    wheelsets: car.axles.map((axle) => {
      const a = at(car, axle.base);
      return {
        angle: w[a]!,
        angularVelocity: w[a + 1]!,
        heave: w[a + 2]!,
        leftLoad: w[a + 4]!,
        rightLoad: w[a + 5]!,
      };
    }),
  };
}

export function carFrequency(car: Car): number {
  let frequency = (car.bogies.length * car.secondaryDamping) / car.mass; // float division: sprung body damping time
  for (const axle of car.axles) {
    const normalStiffness = 3 * car.contactStiffness * Math.sqrt(axle.restDepth + car.track.maxHeightOffset);
    frequency = Math.max(
      frequency,
      Math.sqrt((normalStiffness + car.primaryStiffness) / axle.mass), // float division: wheel normal mode
      car.primaryDamping / axle.mass, // float division: wheel damping time
    );
  }
  for (const bogie of car.bogies)
    frequency = Math.max(
      frequency,
      Math.sqrt((car.secondaryStiffness + bogie.axles.length * car.primaryStiffness) / bogie.mass), // float division: sprung bogie mode
    );
  return frequency;
}
