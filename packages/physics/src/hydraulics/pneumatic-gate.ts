// Quasi-static hydrostatics with a moving, single-axis floodable plate. The solvers distinguish
// admitted air and expelled water from rigid rotation. See the MOSE prototype paper (2024),
// sections 2 and 4, for the physical mechanism and its wave-driven departures from this model.
// https://art.torvergata.it/bitstream/2108/388052/1/1-s2.0-S0378383924001716-main.pdf
import { cos, sin } from '@margoengine/math/pinned';
import { hydraulicsError } from './errors.js';
import { GRAVITY, WATER, finite, nonNegative, positive } from './fluid.js';

type Point = readonly [number, number];

export interface GateValveInterval {
  /** The outlet is open over [from, to), s. Outside intervals it holds the water mass. */
  readonly from: number;
  readonly to: number;
  /** Pressure inside the gate above atmosphere, Pa. Zero admits seawater through an open outlet. */
  readonly gaugePressure: number;
}

export interface PneumaticGateInput {
  /** Plate dimensions in m along and perpendicular to the hinge, and normal to the shell. */
  readonly length: number;
  readonly width: number;
  readonly thickness: number;
  /** Dimensions of the centred internal rectangular cavity, m. */
  readonly cavity: readonly [length: number, width: number, thickness: number];
  /** Dry shell and fittings, kg. */
  readonly dryMass: number;
  /** Still-water surface above the hinge axis, m. */
  readonly depth: number;
  /** Open area times the outlet discharge coefficient, m². */
  readonly effectiveOutlet: number;
  /** Additional rotational inertia kg m² and linear damping N m s due to surrounding water. */
  readonly addedInertia?: number;
  readonly damping?: number;
  /** Angle limits from the horizontal, radians. The lower stop is horizontal. */
  readonly upperStop?: number;
  /** Fixed solver step, s. Default 0.05. The physics advances on this grid. */
  readonly step?: number;
  /** Duration and spacing of returned samples, s. Both are integer multiples of step. */
  readonly duration: number;
  readonly sampleEvery: number;
  /** Starting volume fraction. Default 1, a completely flooded gate. */
  readonly initialFill?: number;
  readonly density?: number;
  readonly valves: readonly GateValveInterval[];
  readonly signal?: AbortSignal;
}

export interface PneumaticGateFrame {
  readonly time: number;
  readonly angle: number;
  readonly angularVelocity: number;
  readonly waterVolume: number;
  readonly airVolume: number;
  readonly waterLeaving: number;
  readonly waterAdmitted: number;
  readonly displacedVolume: number;
  /** Net moment before the rigid stop, N m; positive lifts the plate. */
  readonly moment: number;
}

function submerged(rect: readonly Point[], level: number, s: number, c: number) {
  const distance = ([along, up]: Point) => along * s + up * c - level;
  const wet: Point[] = [];
  for (let i = 0; i < rect.length; i++) {
    const a = rect[i]!,
      b = rect[(i + 1) % rect.length]!;
    const ha = distance(a),
      hb = distance(b);
    if (ha <= 0) wet.push(a);
    if ((ha < 0 && hb > 0) || (ha > 0 && hb < 0)) {
      const t = ha / (ha - hb);
      wet.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  let area = 0,
    along = 0,
    up = 0,
    polar = 0;
  for (let i = 0; i < wet.length; i++) {
    const a = wet[i]!,
      b = wet[(i + 1) % wet.length]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    area += cross;
    along += cross * (a[0] + b[0]);
    up += cross * (a[1] + b[1]);
    polar += cross * (a[0] * a[0] + a[0] * b[0] + b[0] * b[0] + a[1] * a[1] + a[1] * b[1] + b[1] * b[1]);
  }
  return { area: area / 2, horizontalMoment: (along * c - up * s) / 6, polar: polar / 12 };
}

const rectangle = (length: number, thickness: number, from = 0): Point[] => [
  [from, -thickness / 2],
  [from + length, -thickness / 2],
  [from + length, thickness / 2],
  [from, thickness / 2],
];

/**
 * Integrate a pneumatic bottom-hinged plate and its water balance. The angle comes from the
 * dry weight, admitted water's centroid, still-water pressure and the moving inertia. Water flows
 * through its hinge-level outlet under the difference between inside and outside pressures.
 * This is a single-gate explanatory model with hydrostatic surfaces. It models neither hydraulic
 * leakage between gates nor sloshing accelerations, wave excitation or full inlet flows.
 */
export function pneumaticGate(input: PneumaticGateInput): readonly PneumaticGateFrame[] {
  const l = positive('plate length', input.length),
    width = positive('plate width', input.width),
    thickness = positive('plate thickness', input.thickness),
    mass = positive('dry mass', input.dryMass),
    depth = positive('hinge depth', input.depth),
    outlet = positive('outlet area', input.effectiveOutlet),
    density = positive('liquid density', input.density ?? WATER.density),
    step = positive('step', input.step ?? 0.05),
    extra = nonNegative('added inertia', input.addedInertia ?? 0),
    damp = nonNegative('damping', input.damping ?? 0),
    stop = positive('upper stop', input.upperStop ?? Math.PI / 2),
    interval = positive('sample interval', input.sampleEvery),
    duration = positive('duration', input.duration);
  const insideLength = positive('cavity length', input.cavity[0]),
    insideWidth = positive('cavity width', input.cavity[1]),
    insideThickness = positive('cavity thickness', input.cavity[2]);
  const fill = finite('initial fill fraction', input.initialFill ?? 1);
  const sampleSteps = Math.round(interval / step),
    steps = Math.round(duration / step);
  if (
    insideLength >= l ||
    insideWidth >= width ||
    insideThickness >= thickness ||
    stop > Math.PI / 2 ||
    fill < 0 ||
    fill > 1 ||
    sampleSteps < 1 ||
    steps > 1_000_000 ||
    Math.abs(sampleSteps * step - interval) > 1e-8 ||
    Math.abs(steps * step - duration) > 1e-8 ||
    steps % sampleSteps
  )
    throw hydraulicsError(
      'Use a cavity inside the plate, a quarter-turn or less, fill in [0,1] and aligned fixed steps.',
    );
  let last = 0;
  for (const valve of input.valves) {
    const from = nonNegative('valve open time', valve.from),
      to = positive('valve close time', valve.to);
    nonNegative('valve pressure', valve.gaugePressure);
    if (from < last || to <= from || to > duration)
      throw hydraulicsError('Use ordered non-overlapping valve intervals inside the run.');
    last = to;
  }
  const outside = rectangle(l, thickness),
    cavity = rectangle(insideLength, insideThickness, (l - insideLength) / 2),
    capacity = insideLength * insideWidth * insideThickness,
    gravityDensity = density * GRAVITY,
    dryInertia = mass * ((l * l) / 3 + (thickness * thickness) / 12);
  let angle = 0,
    angularVelocity = 0,
    water = fill * capacity,
    expelled = 0,
    admitted = 0,
    current = 0;
  const frames: PneumaticGateFrame[] = [];
  for (let tick = 0; tick <= steps; tick++) {
    if ((tick & 255) === 0) input.signal?.throwIfAborted();
    const time = tick * step,
      s = sin(angle),
      c = cos(angle);
    const outsideWet = submerged(outside, depth, s, c);
    let low = -insideThickness / 2,
      high = l + insideThickness / 2;
    for (let i = 0; i < 21; i++) {
      const middle = (low + high) / 2;
      if (submerged(cavity, middle, s, c).area * insideWidth < water) low = middle;
      else high = middle;
    }
    const innerLevel = water <= 0 ? 0 : (low + high) / 2;
    const insideWet = water <= 0 ? { horizontalMoment: 0, polar: 0 } : submerged(cavity, innerLevel, s, c);
    const moment =
      gravityDensity * (outsideWet.horizontalMoment * width - insideWet.horizontalMoment * insideWidth) -
      (GRAVITY * mass * l * c) / 2 -
      damp * angularVelocity;
    if (!Number.isFinite(moment + water + angularVelocity)) throw hydraulicsError('Gate integration overflowed.');
    if (tick % sampleSteps === 0)
      frames.push({
        time,
        angle,
        angularVelocity,
        waterVolume: water,
        airVolume: capacity - water,
        waterLeaving: expelled,
        waterAdmitted: admitted,
        displacedVolume: outsideWet.area * width,
        moment,
      });
    if (tick === steps) break;
    while (current < input.valves.length && time >= input.valves[current]!.to) current++;
    const valve = input.valves[current];
    if (valve && time >= valve.from) {
      const pressure = valve.gaugePressure + gravityDensity * Math.max(0, innerLevel) - gravityDensity * depth;
      const flow = Math.sign(pressure) * outlet * Math.sqrt((2 * Math.abs(pressure)) / density);
      const next = Math.min(capacity, Math.max(0, water - flow * step));
      expelled += Math.max(0, water - next);
      admitted += Math.max(0, next - water);
      water = next;
    }
    angularVelocity += (step * moment) / (dryInertia + extra + insideWet.polar * insideWidth * density);
    const candidate = angle + step * angularVelocity;
    angle = Math.max(0, Math.min(stop, candidate));
    if (angle !== candidate) angularVelocity = 0;
  }
  return frames;
}
