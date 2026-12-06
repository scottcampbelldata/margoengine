// The hull-girder solver (Fitzgerald structure plan J3): each step it takes the loads on a hull's stations (J2), turns them
// into the shear force and bending moment each station's steel carries, about that section's own centroid, and checks
// them against the section's collapse envelope and shear capacity (J1). A station breaks only when its utilisation reaches
// 1, never at a set time; the break goes out in the girderState row layout the HullSolver's openings already read, and
// `hullGirderJoint` hands the broken station's Smith section to a GirderJointSolver seam between the two rigid parts.
//
// Signs at the boundary, checked by test: the loads' six words are the resultant of the loads on the smaller-x part about
// (edge, y, z), in body axes (x bow, y up, z starboard). The section's internal stress resultants balance them, so
// Mz = integral of sigma y dA (hogging, deck in tension, positive: the curves' `vertical`) and
// My = -integral of sigma z_body dA = integral of sigma z_section dA, since the section's z is positive to port
// (the curves' `horizontal`, port in tension positive). Neither moment changes sign at the boundary; both are moved from
// the loads' reference point to the section's centroid, which carries the axial force's moment.
import { MargoError } from '@margoengine/math/errors';
import { atan2, cos, sin } from '@margoengine/math/pinned';
import type { GirderFiber } from '../crush/girder.js';
import type { GirderJoint, GirderJointEnd } from '../crush/girder-joint.js';
import { GIRDER_SEAM_BROKEN_WORD, GIRDER_SEAM_LAYOUT, GIRDER_SEAM_QUANTITY, GIRDER_SEAM_WORDS } from '../crush/port.js';
import type { Vec3 } from '../seakeeping/wetted.js';
import { regionWords } from '../world/memory.js';
import { BODY_WORDS, IMPULSE_WORDS } from '../world/solvers/rigid.js';
import type {
  FieldDescriptor,
  Port,
  RateLevel,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import {
  bendingUtilisation,
  hullElements,
  interactionEnvelope,
  type HullCurveOptions,
  type HullElement,
  type HullEnvelope,
} from './curves.js';
import { addReaction, StationLoads, type StationReaction } from './loads.js';
import { shearCapacity, type HullSection } from './section.js';

const F64 = Float64Array.BYTES_PER_ELEMENT;
/** f64 words of a station's own state: peak and last utilisation, break tick, time, mode and order, N and T. */
export const HULL_GIRDER_STATE_WORDS = 8;

/** What a section can carry, prepared once (plain data: it can be saved as JSON and reused). */
export interface HullGirderCapacity {
  /** Ultimate vertical and horizontal moment pairs around the circle (interactionEnvelope), N m, about `centroid`. */
  readonly envelope: HullEnvelope;
  /** Ultimate shear forces, N. */
  readonly shear: { readonly vertical: number; readonly horizontal: number };
  /** The Smith elements' area centroid in the body frame: y (up) and z (starboard), m. */
  readonly centroid: readonly [number, number];
  /** The same centroid in section coordinates: y and z (port), m. */
  readonly sectionCentroid: readonly [number, number];
  /** The Smith elements, for the hand-off seam (`hullGirderJoint`). */
  readonly elements: readonly HullElement[];
}

/** Options for `hullGirderCapacity`. */
export interface HullGirderCapacityOptions extends HullCurveOptions {
  /** Body y of the section's y = 0 (its baseline), m. Default 0. */
  readonly keel?: number;
  /** Body z of the section's z = 0 (its centreline), m. Default 0. */
  readonly centre?: number;
  /** Directions of the envelope (a multiple of 4 keeps the four principal ones). Default 24. */
  readonly count?: number;
  /** Curvature steps per first-yield curvature of each Smith path. Default 100. */
  readonly steps?: number;
}

/**
 * Builds a section's collapse envelope, shear capacity and centroid in the body frame, once, for the solver. The envelope
 * is the pure-bending one: shear is checked on its own (the larger of the two utilisations governs, `checkSection`).
 */
export function hullGirderCapacity(section: HullSection, options: HullGirderCapacityOptions = {}): HullGirderCapacity {
  const keel = options.keel ?? 0;
  const centre = options.centre ?? 0;
  if (!Number.isFinite(keel) || !Number.isFinite(centre))
    throw new MargoError('state', 'Give the hull section keel and centre as finite body coordinates in metres.');
  const elements = hullElements(section, options);
  const area = elements.reduce((s, e) => s + e.area, 0);
  const y = elements.reduce((s, e) => s + e.area * e.y, 0) / area; // float division: area centroid
  const z = elements.reduce((s, e) => s + e.area * e.z, 0) / area; // float division: area centroid
  const shear = shearCapacity(section);
  return {
    envelope: interactionEnvelope(section, options),
    shear: { vertical: shear.vertical, horizontal: shear.horizontal },
    centroid: [keel + y, centre - z],
    sectionCentroid: [y, z],
    elements,
  };
}

/** What the load callback is given each step. */
export interface HullGirderStep {
  /** The stations' loads, cleared: add this step's weight, sea, flood and deck water, slamming and contact loads. */
  readonly loads: StationLoads;
  readonly context: StepContext;
  readonly tick: number;
  /** Step length and the time at the end of this step, s. */
  readonly h: number;
  readonly time: number;
  /** Which edges have broken so far (a broken edge carries nothing: each part is its own girder). */
  readonly broken: ArrayLike<number>;
}

/** Settings for HullGirderSolver. */
export interface HullGirderParams {
  /** Station edges along the body's x, m, rising (stationEdges). */
  readonly edges: ArrayLike<number>;
  /** The sections' capacities (hullGirderCapacity). */
  readonly capacities: readonly HullGirderCapacity[];
  /**
   * The capacity each edge checks against, by index into `capacities`, or -1 for an edge that is not checked (a solid
   * end block). Default: capacity 0 at every edge but the first and last, which are the hull's free ends.
   */
  readonly sections?: ArrayLike<number>;
  /** Adds the step's loads to the stations. It must be a function of the tick and the world's state only (replay). */
  readonly loads: (step: HullGirderStep) => void;
  /**
   * How the loads are put in balance after `loads` has filled them (`addReaction`): the reaction the load functions
   * leave out of a moving hull (radiation, added mass, diffraction, slamming) is shared by these station weights, best
   * `stationAddedMass`. 'mass' shares it by the mass each station weighed this step (the inertia relief of a free hull);
   * 'none' leaves the loads as given, for a load set that is in balance by construction. Default 'mass'. A hull whose
   * loads are out of balance carries their sum at its far end and a spurious part of it at every section between
   * (KB-PHYS-GIRDERBALANCE1).
   */
  readonly balance?: StationReaction | 'mass' | 'none';
}

/** Options for the solver itself. */
export interface HullGirderOptions {
  /** Solver id and field prefix. Default 'hull-girder'. */
  readonly id?: string;
  /** Rate level 0 (60 Hz) through 7. Default 0. */
  readonly rate?: RateLevel;
  /** Fields the load callback reads from `context.inputs` (the hull's bodies, the sea, contact rows). */
  readonly reads?: readonly FieldDescriptor[];
}

/** One edge's state. */
export interface HullGirderStation {
  /** Body x of the edge, m. */
  readonly x: number;
  /** Governing utilisation this step (bending against the envelope or shear against capacity); 0 when unchecked. */
  readonly utilisation: number;
  readonly peakUtilisation: number;
  /** Vertical moment (hogging positive) and horizontal moment (port in tension positive) about the centroid, N m. */
  readonly vertical: number;
  readonly horizontal: number;
  /** Vertical (up) and horizontal (starboard) shear, N, axial force N (tension positive) and torsion T, N m. */
  readonly shearVertical: number;
  readonly shearHorizontal: number;
  readonly axial: number;
  readonly torsion: number;
  readonly broken: boolean;
  /** Tick and time (s, inside the tick) the station broke at, the mode and its order among the breaks; else -1 or none. */
  readonly tick: number;
  readonly time: number;
  readonly mode: 'bending' | 'shear' | undefined;
  readonly order: number;
}

/** A break, as the film's event list reads it. */
export interface HullGirderBreak {
  readonly edge: number;
  readonly x: number;
  readonly tick: number;
  readonly time: number;
  readonly mode: 'bending' | 'shear';
}

interface Prepared {
  host: SolverHost;
  edges: Float64Array;
  capacities: readonly HullGirderCapacity[];
  sections: Int32Array;
  callback: HullGirderParams['loads'];
  balance: StationReaction | 'mass' | 'none';
  /** The wrench `balance` added last step (force, then moment about the body's origin), body axes. */
  added: Float64Array;
  loads: StationLoads;
  seam: Region;
  station: Region;
  /** Six words an edge about its centroid: N, Vy, Vz, T, My, Mz (scratch, rebuilt every step). */
  words: Float64Array;
  broken: Float64Array;
}

/**
 * The resultant of the stations' loads on each part's smaller-x side, about each edge's section centroid, with the sum
 * starting again past every broken edge (a broken section carries nothing).
 */
function resultants(state: Prepared, seam: Float64Array): void {
  const { loads, edges, sections, capacities, words } = state;
  const F = loads.force,
    T = loads.torque;
  let fx = 0,
    fy = 0,
    fz = 0,
    tx = 0,
    ty = 0,
    tz = 0;
  for (let k = 0; k < edges.length; k++) {
    fx += F[3 * k]!;
    fy += F[3 * k + 1]!;
    fz += F[3 * k + 2]!;
    tx += T[3 * k]!;
    ty += T[3 * k + 1]!;
    tz += T[3 * k + 2]!;
    const c = sections[k]!;
    const [y, z] = c >= 0 ? capacities[c]!.centroid : [0, 0];
    const x = edges[k]!;
    const o = 6 * k;
    // tau about (x, y, z) = tau about the origin - (x, y, z) x F.
    words[o] = fx;
    words[o + 1] = fy;
    words[o + 2] = fz;
    words[o + 3] = tx - (y * fz - z * fy);
    words[o + 4] = ty - (z * fx - x * fz);
    words[o + 5] = tz - (x * fy - y * fx);
    if (seam[k * GIRDER_SEAM_WORDS + GIRDER_SEAM_BROKEN_WORD] === 1) fx = fy = fz = tx = ty = tz = 0;
  }
}

/** Puts the step's loads in balance as `balance` says, keeping what it added. */
function balanceLoads(state: Prepared): void {
  const { balance, loads, added } = state;
  added.fill(0);
  if (balance === 'none') return;
  let weights: StationReaction;
  if (balance === 'mass') {
    let weighed = 0;
    for (let b = 0; b < loads.mass.length; b++) if (loads.mass[b]! > 0) weighed++;
    // Fewer than two stations weighed (point loads alone, or one point mass): no spread to share a reaction by.
    if (weighed < 2) return;
    const e = loads.edges,
      x = new Float64Array(loads.mass.length);
    for (let b = 0; b < x.length; b++)
      x[b] = b === 0 ? e[0]! : b === e.length ? e[e.length - 1]! : (e[b - 1]! + e[b]!) / 2;
    weights = { x, vertical: loads.mass, horizontal: loads.mass };
  } else weights = balance;
  const y = state.capacities[0]!.centroid[0];
  const { force, torque } = addReaction(loads, weights, y);
  added.set([...force, ...torque]);
}

/** Governing utilisation of edge k and its mode (1 bending, 2 shear). */
function utilisation(state: Prepared, k: number): [number, number] {
  const c = state.sections[k]!;
  if (c < 0) return [0, 0];
  const capacity = state.capacities[c]!;
  const o = 6 * k,
    w = state.words;
  const bending = bendingUtilisation(capacity.envelope, w[o + 5]!, w[o + 4]!);
  const shear = Math.max(
    Math.abs(w[o + 1]!) / capacity.shear.vertical, // float division
    capacity.shear.horizontal > 0 ? Math.abs(w[o + 2]!) / capacity.shear.horizontal : 0, // float division
  );
  return bending >= shear ? [bending, 1] : [shear, 2];
}

/**
 * A hull girder of stations that breaks where, and when, the steel's capacity is passed: each step the load callback
 * fills the stations' loads, every unbroken edge is checked (bending against its section's collapse envelope, shear
 * against its plating's ultimate shear), and of the edges whose utilisation reaches 1 the one that reached it first in
 * the step (its utilisation's crossing, linear inside the step) breaks; at most one edge breaks a step, since the loads
 * after a break come from the parts' own motion. Publishes one girderState row an edge (utilisation, vertical moment,
 * horizontal moment, vertical shear, horizontal shear, broken), which a HullSolver opening's `girderJoint` reads.
 */
export class HullGirderSolver implements Solver<HullGirderParams> {
  /** Published f64 rows, one an edge: utilisation, Mz and My about the centroid, Vy, Vz, broken flag. */
  readonly seamField: FieldDescriptor;
  readonly id: string;
  private readonly rate: RateLevel;
  private readonly reads: readonly FieldDescriptor[];
  private state: Prepared | undefined;

  constructor(options: HullGirderOptions = {}) {
    this.id = options.id ?? 'hull-girder';
    this.rate = options.rate ?? 0;
    this.reads = options.reads ?? [];
    this.seamField = {
      name: `${this.id}:seams`,
      kind: 'surfaceSampleSet',
      quantity: GIRDER_SEAM_QUANTITY,
      unit: '1, N m, N m, N, N, 1',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [
        ...this.reads.map((field) => ({ field, access: 'read' as const })),
        { field: this.seamField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: HullGirderParams): void {
    const loads = new StationLoads(params.edges);
    const edges = loads.edges;
    const capacities = params.capacities ?? [];
    if (!capacities.length) throw new MargoError('state', 'Give the hull girder at least one section capacity.');
    for (const c of capacities)
      if (
        !(c.shear?.vertical > 0) ||
        !(c.shear.horizontal >= 0) ||
        !(c.envelope?.points?.length >= 4) ||
        !c.centroid?.every(Number.isFinite)
      )
        throw new MargoError('state', 'Build each hull girder capacity with hullGirderCapacity.');
    const balance = params.balance ?? 'mass';
    if (typeof balance === 'object') {
      const n = edges.length + 1;
      if (balance.x?.length !== n || balance.vertical?.length !== n || balance.horizontal?.length !== n)
        throw new MargoError(
          'state',
          `Give the hull girder balance ${n} words a weight: build it with stationAddedMass.`,
        );
    } else if (balance !== 'mass' && balance !== 'none')
      throw new MargoError('state', "Give the hull girder balance as station weights, 'mass' or 'none'.");
    if (typeof params.loads !== 'function')
      throw new MargoError('state', 'Give the hull girder a loads function that fills its stations each step.');
    const sections = new Int32Array(edges.length);
    for (let k = 0; k < edges.length; k++) {
      const c = params.sections ? params.sections[k] : k === 0 || k === edges.length - 1 ? -1 : 0;
      if (c === undefined || !Number.isInteger(c) || c < -1 || c >= capacities.length)
        throw new MargoError(
          'state',
          `Give hull girder edge ${k} a capacity index from -1 to ${capacities.length - 1}.`,
        );
      sections[k] = c;
    }
    const seam = host.allocate('hull-girder-seams', edges.length * GIRDER_SEAM_WORDS * F64, 'f64', GIRDER_SEAM_LAYOUT);
    const station = host.allocate('hull-girder-stations', edges.length * HULL_GIRDER_STATE_WORDS * F64, 'f64', 1);
    const values = regionWords(host.memory, station) as Float64Array;
    for (let k = 0; k < edges.length; k++) {
      const o = k * HULL_GIRDER_STATE_WORDS;
      values[o + 1] = Number.NaN; // no step seen yet
      values[o + 2] = -1;
      values[o + 3] = Number.NaN;
      values[o + 7] = -1;
    }
    this.state = {
      host,
      edges,
      capacities,
      sections,
      callback: params.loads,
      balance: params.balance ?? 'mass',
      added: new Float64Array(6),
      loads,
      seam,
      station,
      words: new Float64Array(6 * edges.length),
      broken: new Float64Array(edges.length),
    };
  }

  step(context: StepContext, h: number): void {
    const state = this.requireState();
    const { host, loads, edges } = state;
    const seam = regionWords(host.memory, state.seam) as Float64Array;
    const station = regionWords(host.memory, state.station) as Float64Array;
    const broken = state.broken;
    for (let k = 0; k < edges.length; k++) broken[k] = seam[k * GIRDER_SEAM_WORDS + GIRDER_SEAM_BROKEN_WORD]!;
    loads.clear();
    state.callback({ loads, context, tick: context.tick, h, time: (context.tick + 1) * h, broken });
    for (let i = 0; i < loads.force.length; i++)
      if (!Number.isFinite(loads.force[i]!) || !Number.isFinite(loads.torque[i]!))
        throw new MargoError('state', 'The hull girder loads are not finite. Check the loads function.');
    balanceLoads(state);
    resultants(state, seam);
    // The edge whose utilisation crossed 1 earliest in the step breaks (ties: the higher utilisation, then the lower edge).
    let pick = -1,
      pickAt = Infinity,
      pickU = 0,
      pickMode = 0;
    const util = new Float64Array(edges.length);
    const mode = new Uint8Array(edges.length);
    for (let k = 0; k < edges.length; k++) {
      if (broken[k] === 1) continue;
      const [u, m] = utilisation(state, k);
      util[k] = u;
      mode[k] = m;
      if (!(u >= 1)) continue;
      const before = station[k * HULL_GIRDER_STATE_WORDS + 1]!;
      const at = Number.isNaN(before) || before >= 1 || u === before ? 0 : Math.max(0, (1 - before) / (u - before)); // float division: crossing inside the step
      if (at < pickAt || (at === pickAt && u > pickU)) {
        pick = k;
        pickAt = at;
        pickU = u;
        pickMode = m;
      }
    }
    if (pick >= 0) {
      const o = pick * HULL_GIRDER_STATE_WORDS;
      let order = 0;
      for (let k = 0; k < edges.length; k++) if (broken[k] === 1) order++;
      station[o + 2] = context.tick;
      station[o + 3] = (context.tick + pickAt) * h;
      station[o + 4] = pickMode;
      station[o + 7] = order;
      seam[pick * GIRDER_SEAM_WORDS + GIRDER_SEAM_BROKEN_WORD] = 1;
    }
    const w = state.words;
    for (let k = 0; k < edges.length; k++) {
      const o = k * HULL_GIRDER_STATE_WORDS,
        r = k * GIRDER_SEAM_WORDS,
        q = 6 * k;
      seam[r] = util[k]!;
      seam[r + 1] = w[q + 5]!;
      seam[r + 2] = w[q + 4]!;
      seam[r + 3] = w[q + 1]!;
      seam[r + 4] = w[q + 2]!;
      station[o] = Math.max(station[o]!, util[k]!);
      station[o + 1] = broken[k] === 1 ? Number.NaN : util[k]!;
      station[o + 5] = w[q]!;
      station[o + 6] = w[q + 3]!;
    }
  }

  importPorts(_tick: number): void {}

  exportPorts(tick: number): readonly Port[] {
    return [{ field: this.seamField.name, region: this.requireState().seam, tick, cell: [0, 0, 0] }];
  }

  stateRegions(): readonly Region[] {
    const { seam, station } = this.requireState();
    return [seam, station];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The number of edges. */
  get edges(): number {
    return this.requireState().edges.length;
  }

  /** Copies one edge's state. */
  read(edge: number): HullGirderStation {
    const state = this.requireState();
    if (!Number.isSafeInteger(edge) || edge < 0 || edge >= state.edges.length)
      throw new MargoError('state', 'Choose an edge index of the hull girder.');
    const seam = regionWords(state.host.memory, state.seam) as Float64Array;
    const station = regionWords(state.host.memory, state.station) as Float64Array;
    const r = edge * GIRDER_SEAM_WORDS,
      o = edge * HULL_GIRDER_STATE_WORDS,
      mode = station[o + 4];
    return {
      x: state.edges[edge]!,
      utilisation: seam[r]!,
      peakUtilisation: station[o]!,
      vertical: seam[r + 1]!,
      horizontal: seam[r + 2]!,
      shearVertical: seam[r + 3]!,
      shearHorizontal: seam[r + 4]!,
      axial: station[o + 5]!,
      torsion: station[o + 6]!,
      broken: seam[r + GIRDER_SEAM_BROKEN_WORD] === 1,
      tick: station[o + 2]!,
      time: station[o + 3]!,
      mode: mode === 1 ? 'bending' : mode === 2 ? 'shear' : undefined,
      order: station[o + 7]!,
    };
  }

  /**
   * The force and moment (about the body's origin, body axes) the balance added last step: minus the sum of the loads the
   * load function gave, the reaction they left out (`HullGirderParams.balance`).
   */
  reaction(): { force: [number, number, number]; torque: [number, number, number] } {
    const a = this.requireState().added;
    return { force: [a[0]!, a[1]!, a[2]!], torque: [a[3]!, a[4]!, a[5]!] };
  }

  /** Every break so far, in the order they happened. */
  breaks(): HullGirderBreak[] {
    const out: (HullGirderBreak & { order: number })[] = [];
    for (let k = 0; k < this.edges; k++) {
      const s = this.read(k);
      if (s.broken) out.push({ edge: k, x: s.x, tick: s.tick, time: s.time, mode: s.mode!, order: s.order });
    }
    return out.sort((a, b) => a.order - b.order).map(({ order: _order, ...rest }) => rest);
  }

  private requireState(): Prepared {
    if (!this.state) throw new MargoError('state', 'Add HullGirderSolver to a PhysicsWorld before reading it.');
    return this.state;
  }
}

/**
 * Adds a wrench (force, and moment about `about`, body frame) as a point load where its line of action meets the plane
 * y = `plane` (the hull's bottom, for a grounding or soil reaction), with the part of the moment along the force (which no
 * point load can carry) added there as a pure moment. The hull's total wrench is kept exactly; a load spread over a
 * contact patch becomes one point load at its resultant, so the moment curve is exact outside the patch only.
 */
export function addWrench(loads: StationLoads, force: Vec3, moment: Vec3, about: Vec3 = [0, 0, 0], plane = 0): void {
  const ff = force[0] * force[0] + force[1] * force[1] + force[2] * force[2];
  if (![...force, ...moment, ...about, plane].every(Number.isFinite))
    throw new MargoError('state', 'Give a hull wrench with finite force, moment, point and plane.');
  if (ff === 0) {
    loads.addMoment(loads.bucket(about[0]), moment);
    return;
  }
  // The line of action: about + (F x M) / |F|^2 + t F.
  const c: Vec3 = [
    force[1] * moment[2] - force[2] * moment[1],
    force[2] * moment[0] - force[0] * moment[2],
    force[0] * moment[1] - force[1] * moment[0],
  ];
  const p: [number, number, number] = [about[0] + c[0] / ff, about[1] + c[1] / ff, about[2] + c[2] / ff]; // float division
  if (force[1] !== 0) {
    const t = (plane - p[1]) / force[1]; // float division: along the line to the plane
    p[0] += t * force[0];
    p[1] = plane;
    p[2] += t * force[2];
  }
  const along = (force[0] * moment[0] + force[1] * moment[1] + force[2] * moment[2]) / ff; // float division
  const b = loads.bucket(p[0]);
  loads.addAt(b, p, force);
  loads.addMoment(b, [along * force[0], along * force[1], along * force[2]]);
}

/** One rigid row's contact load over a step, in the body's own axes: what `addBodyImpulse` put on the stations. */
export interface BodyImpulseLoad {
  /** Mean force over the step, N. */
  readonly force: Vec3;
  /** Its mean moment about the centre of mass, N m. */
  readonly moment: Vec3;
  /** The centre of mass in the body frame, m. */
  readonly centre: Vec3;
}

/**
 * Adds one rigid row's impulse for a step as the hull girder's load: `impulses` holds a `bodyImpulses` contributor's
 * rows (a linear impulse, N s, and an angular impulse about the centre of mass, N m s, world axes, `IMPULSE_WORDS` a
 * row: the CrushSolver's live contact reactions), `bodies` the RigidSolver's `bodies` rows the contact was found on
 * (its pose turns the impulse into the body's axes). The impulse over `h` is a mean force, placed by `addWrench` where
 * its line of action meets the plane y = `plane` (the keel, for a grounding). The sum of the stations' forces times h is
 * the row's impulse exactly; several contacts on one row in one step become one point load at their resultant.
 */
export function addBodyImpulse(
  loads: StationLoads,
  bodies: ArrayLike<number>,
  impulses: ArrayLike<number>,
  row: number,
  h: number,
  plane = 0,
): BodyImpulseLoad {
  const b = row * BODY_WORDS,
    j = row * IMPULSE_WORDS;
  if (!Number.isSafeInteger(row) || row < 0 || b + BODY_WORDS > bodies.length || j + IMPULSE_WORDS > impulses.length)
    throw new MargoError('state', 'Choose a body row inside both the bodies and the impulse rows.');
  if (!(h > 0) || !Number.isFinite(h)) throw new MargoError('state', 'Give the step length as a finite positive time.');
  // The body's rotation (x, y, z, w) taken back: v_body = q^-1 v q.
  const x = -bodies[b + 3]!,
    y = -bodies[b + 4]!,
    z = -bodies[b + 5]!,
    w = bodies[b + 6]!,
    n = x * x + y * y + z * z + w * w;
  const back = (v: Vec3, s: number): [number, number, number] => {
    const tx = (2 * (y * v[2] - z * v[1])) / n, // float division: unnormalised quaternion
      ty = (2 * (z * v[0] - x * v[2])) / n, // float division
      tz = (2 * (x * v[1] - y * v[0])) / n; // float division
    return [
      s * (v[0] + w * tx + (y * tz - z * ty)),
      s * (v[1] + w * ty + (z * tx - x * tz)),
      s * (v[2] + w * tz + (x * ty - y * tx)),
    ];
  };
  const at = (k: number): Vec3 => [impulses[k]!, impulses[k + 1]!, impulses[k + 2]!];
  const load: BodyImpulseLoad = {
    force: back(at(j), 1 / h), // float division: mean force over the step
    moment: back(at(j + 3), 1 / h), // float division
    centre: back([bodies[b + 7]! - bodies[b]!, bodies[b + 8]! - bodies[b + 1]!, bodies[b + 9]! - bodies[b + 2]!], 1),
  };
  addWrench(loads, load.force, load.moment, load.centre, plane);
  return load;
}

/** Settings for the seam that carries a broken station between the two rigid parts. */
export interface HullGirderJointOptions {
  /** The part with the smaller x (aft of the station) and the part with the larger x. */
  readonly first: GirderJointEnd;
  readonly second: GirderJointEnd;
  /** Moment direction, rad: 0 hogging, pi sagging, pi/2 port in tension; or the moment pair the station broke under. */
  readonly direction: number | { readonly vertical: number; readonly horizontal: number };
  /** Distance between section orientations the seam's curvature is taken over, m (a frame bay or the station). */
  readonly gaugeLength: number;
  readonly anchorStiffness: number;
  /** Tensile strain at which the section tears and the seam releases. No default: it depends on the element size. */
  readonly failureStrain: number;
}

/**
 * The GirderJointSolver seam for a broken station: the section's Smith elements as fibers bent in the direction the
 * station broke in (offset along that direction from the centroid, tension positive at positive curvature), about the
 * body axis that bends it: [0, -sin a, -cos a] in the first part's frame, so that hogging is the second part's bow-down
 * turn. The seam carries the post-peak softening between the two parts and releases at `failureStrain`.
 */
export function hullGirderJoint(capacity: HullGirderCapacity, options: HullGirderJointOptions): GirderJoint {
  const d = options.direction;
  const angle = typeof d === 'number' ? d : atan2(d.horizontal, d.vertical);
  if (!Number.isFinite(angle)) throw new MargoError('state', 'Give a finite hull girder joint direction.');
  const c = cos(angle),
    s = sin(angle);
  const [cy, cz] = capacity.sectionCentroid;
  const fibers: GirderFiber[] = capacity.elements.map((e) => ({
    offset: (e.y - cy) * c + (e.z - cz) * s,
    area: e.area,
    curve: e.curve,
  }));
  return {
    first: options.first,
    second: options.second,
    axis: [0, -s, -c],
    gaugeLength: options.gaugeLength,
    anchorStiffness: options.anchorStiffness,
    failureStrain: options.failureStrain,
    fibers,
  };
}
