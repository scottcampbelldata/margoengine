// EARTH-05 body row on undrained clay (G7, Fitzgerald film lane). Any rigid collider presses into the live bed through its
// contact silhouette, read each step by vertical rays from every bed vertex under its box. The clay is rigid-plastic: below
// its bearing load it holds the body still (a constraint force that cancels the downward speed and the weight over one
// step), and at the bearing load it yields. Clay the body overlaps has flowed, so the bed under the silhouette is cut to
// the body's underside and the cut volume, less compaction, is laid on a berm around it.
//
// The bearing load is True's dynamic penetration law (True 1975, CEL TR R-822, Eqs. 2b, 2c, 3, 4, 7, 9a-9c and 12;
// NCEL Handbook for Marine Geotechnical Engineering 2012, Eqs. 8-4 to 8-11):
//   F = Se (su Nc A + delta su_side P H / St) + 1/2 rho Cd A v^2 + (rho - rho_w) g V
// with Se = max(Se_min, Se* / (1 + (Ce v / (su L) + C0)^-1/2)), True's added mass of twice the displaced soil, and the
// undrained bearing factor Nc = (2 + pi + 2 atan(D / B)) (1 + B / ((2 + pi) L)) (Handbook Eqs. 4-16, 4-22, 8-6; at most
// 9.9). The force reaches the body through `bodyForces`, and its opposite is the load on the bed.
import { atan, hypot } from '@margoengine/math/pinned';
import type { PhysicsCollider } from '../collider.js';
import { BED_CHANGE_FIELD, BED_FIELD, BED_LAYOUT, BedChange, type BedShape, bedVertexCount } from '../earth/bed.js';
import type { Physics } from '../physics.js';
import { regionWords } from '../world/memory.js';
import type { Port, RateLevel, Region, Solver, SolverHost, StepContext } from '../world/solver.js';
import {
  BODIES_FIELD,
  BODY_FORCES_FIELD,
  BODY_WORDS,
  bodyRowsOf,
  FORCE_WORDS,
  rateLevelOf,
} from '../world/solvers/rigid.js';
import { soilError } from './errors.js';

type Point = [number, number, number];

/** The Prandtl factor 2 + pi of a strip on undrained clay. */
const PRANDTL = 2 + Math.PI;
/** Words of the clay ledger: removed, deposited, compacted and exported volume (m^3), the bed impulse (N s, XYZ), the mudline flag and the last bed tick seen plus one. */
const LEDGER_WORDS = 9;
/** Words per body of the last contact: area m^2, embedment m, bearing factor, strain-rate factor, yielding flag. */
const CONTACT_WORDS = 5;

/** True's strain-rate effect (True 1975, Eq. 7) with its constants. Defaults are his Eqs. 9a to 9c and the Handbook floor. */
export interface ClayStrainRate {
  /** Se*, the largest strain-rate factor at high speed. Default 5 (True 1975, Eq. 9a). */
  readonly maximum?: number;
  /** Ce, Pa s. Default 980.665 (100 kgf s/m^2, True 1975, Eq. 9b). */
  readonly coefficient?: number;
  /** C0, dimensionless. Default 0.04 (True 1975, Eq. 9c). */
  readonly constant?: number;
  /** The least factor, at rest. Default 1 (Handbook Eq. 8-9: static strength at rest). */
  readonly minimum?: number;
}

/** Undrained clay of the bed. Strength is su = strength + gradient * depth below the mudline the solver first saw. */
export interface ClayMaterial {
  /** Undrained shear strength at the mudline, Pa. Default 0. */
  readonly strength?: number;
  /** Increase of undrained strength with depth, Pa/m. Default 1,569 (160 kgf/m^2 per m, True 1975, Eq. 10). */
  readonly gradient?: number;
  /** Saturated bulk density, kg/m^3. Default 1,547 (96.6 lb/ft^3, True 1975 example). */
  readonly density?: number;
  /** Sensitivity St, undisturbed over remoulded strength. Default 3 (True 1975, Eq. 11). */
  readonly sensitivity?: number;
  /** Density of the pore and overlying water, kg/m^3, whose buoyancy another solver applies. 0 out of water. Default 1,000. */
  readonly waterDensity?: number;
  /** Fraction of the cut volume lost to consolidation instead of the berm, 0 to 1. Default 0 (undrained: none). */
  readonly compaction?: number;
  readonly strainRate?: ClayStrainRate;
}

/** One rigid collider bound to the clay. */
export interface ClayBody {
  /** The collider whose underside presses on the bed. Its body must be a body of the world's rigid solver. */
  readonly collider: PhysicsCollider;
  /** Fluid drag coefficient on the frontal area. Default 0.7 (True 1975, blunt bodies). */
  readonly drag?: number;
  /** Side adhesion factor delta, 0 to 1. Default 1 (Handbook Eq. 8-8, no separation). */
  readonly sideAdhesion?: number;
  /** A fixed bearing factor Nc in place of the depth and shape law, e.g. 9 for a deep blunt nose (True 1975). */
  readonly bearingFactor?: number;
  /** Length of the shearing zone L of the strain rate, m. Default the equivalent diameter (Handbook Eq. 8-10). */
  readonly shearLength?: number;
  /** Distance from the silhouette over which the berm is laid, m. Default the silhouette's least width B. */
  readonly bermReach?: number;
}

/** What the clay solver is made from: the bed grid, the clay, the rigid kernel the colliders live in and the bodies. */
export interface ClaySoilParams {
  readonly terrain: BedShape;
  readonly physics: Physics;
  readonly bodies: readonly ClayBody[];
  readonly material?: ClayMaterial;
  /** Metres per floating-origin cell. Default 4096. */
  readonly cellSize?: number;
}

/** Options for the clay solver: its ID (default 'clay-soil'). */
export interface ClaySoilOptions {
  readonly id?: string;
}

/** Volumes the clay moved, m^3: cut from under the bodies, laid on berms, lost to compaction and left off the grid. */
export interface ClayBudget {
  readonly removed: number;
  readonly deposited: number;
  readonly compacted: number;
  /** Berm volume with no free vertex in reach on the grid. */
  readonly exported: number;
}

type Bound = Required<Omit<ClayBody, 'bearingFactor' | 'shearLength' | 'bermReach'>> &
  Pick<ClayBody, 'bearingFactor' | 'shearLength' | 'bermReach'> & { readonly row: number };

function positive(value: number | undefined, fallback: number, name: string, zero = false): number {
  const v = value ?? fallback;
  if (!Number.isFinite(v) || v < 0 || (!zero && v === 0))
    throw soilError(`Invalid clay ${name}. Supply a finite ${zero ? 'non-negative' : 'positive'} value.`);
  return v;
}

/** Skempton-type undrained bearing factor of a rectangle B by L at embedment D (Handbook Eqs. 4-16 and 4-22). */
export function clayBearingFactor(depth: number, width: number, length: number): number {
  const b = Math.min(width, length),
    l = Math.max(width, length);
  return (PRANDTL + 2 * atan(depth / b)) * (1 + b / (PRANDTL * l));
}

/** True's strain-rate factor (True 1975, Eq. 7) at normalised velocity v / (su L), with the Handbook floor. */
export function clayStrainRateFactor(
  normalisedVelocity: number,
  { maximum = 5, coefficient = 980.665, constant = 0.04, minimum = 1 }: ClayStrainRate = {},
): number {
  const factor = maximum / (1 + 1 / Math.sqrt(coefficient * normalisedVelocity + constant));
  return Math.max(minimum, factor);
}

/** Undrained clay under any rigid collider: True's dynamic bearing law, berms and the reciprocal load on the bed. */
export class ClaySoil implements Solver<ClaySoilParams> {
  readonly id: string;
  private host!: SolverHost;
  private physics!: Physics;
  private terrain!: BedShape;
  private bodies: readonly Bound[] = [];
  private cellSize = 4096;
  private strength = 0;
  private gradient = 0;
  private density = 0;
  private sensitivity = 0;
  private water = 0;
  private compaction = 0;
  private rate!: Required<ClayStrainRate>;
  private count = 0;
  private forces!: Region;
  private mudline!: Region;
  private pending!: Region;
  private ledger!: Region;
  private contacts!: Region;
  private change!: BedChange;
  private gravity = 0;
  private level: RateLevel = 0;
  private scratch = {
    under: new Float64Array(0),
    top: new Float64Array(0),
    mark: new Uint8Array(0),
    surface: new Float64Array(0),
  };

  constructor(options: ClaySoilOptions = {}) {
    this.id = options.id ?? 'clay-soil';
  }

  describe() {
    return {
      id: this.id,
      // The clay holds the bodies at the rigid kernel's own rate, asked after init (as RigidSolver does).
      rate: this.level,
      stableRate: () => this.level,
      fields: [
        { field: BED_FIELD, access: 'read' as const },
        { field: BODIES_FIELD, access: 'read' as const },
        { field: BODY_FORCES_FIELD, access: 'accumulate' as const },
        { field: BED_CHANGE_FIELD, access: 'accumulate' as const },
      ],
    };
  }

  init(host: SolverHost, params: ClaySoilParams): void {
    this.host = host;
    this.terrain = { ...params.terrain, centre: [...params.terrain.centre] };
    try {
      this.count = bedVertexCount(this.terrain);
    } catch (cause) {
      throw soilError(
        'The clay grid is invalid. Supply whole cell counts, positive sizes and a finite centre.',
        'state',
        cause,
      );
    }
    this.cellSize = positive(params.cellSize, 4096, 'cell size');
    const m = params.material ?? {};
    this.strength = positive(m.strength, 0, 'mudline strength', true);
    this.gradient = positive(m.gradient, 1569.064, 'strength gradient', true);
    this.density = positive(m.density, 1547, 'density');
    this.sensitivity = positive(m.sensitivity, 3, 'sensitivity');
    this.water = positive(m.waterDensity, 1000, 'water density', true);
    this.compaction = positive(m.compaction, 0, 'compaction', true);
    if (this.compaction > 1) throw soilError('Invalid clay compaction. Supply a fraction from 0 to 1.');
    const r = m.strainRate ?? {};
    this.rate = {
      maximum: positive(r.maximum, 5, 'strain-rate maximum'),
      coefficient: positive(r.coefficient, 980.665, 'strain-rate coefficient', true),
      constant: positive(r.constant, 0.04, 'strain-rate constant'),
      minimum: positive(r.minimum, 1, 'strain-rate minimum', true),
    };
    if (!params.physics || !params.bodies?.length)
      throw soilError('Clay needs the rigid kernel and at least one collider. Supply physics and bodies.');
    this.physics = params.physics;
    this.level = rateLevelOf(params.physics.fixedTimestep);
    const seen = new Set<number>();
    this.bodies = params.bodies.map((b) => {
      const row = b.collider?.body?.row;
      if (row === undefined || !params.physics.owns(b.collider.body) || seen.has(row))
        throw soilError('Invalid clay body. Bind distinct colliders whose bodies belong to this rigid world.');
      seen.add(row);
      const delta = positive(b.sideAdhesion, 1, 'side adhesion', true);
      if (delta > 1) throw soilError('Invalid clay side adhesion. Supply a factor from 0 to 1.');
      return {
        row,
        collider: b.collider,
        drag: positive(b.drag, 0.7, 'drag coefficient', true),
        sideAdhesion: delta,
        bearingFactor: b.bearingFactor === undefined ? undefined : positive(b.bearingFactor, 0, 'bearing factor'),
        shearLength: b.shearLength === undefined ? undefined : positive(b.shearLength, 0, 'shear length'),
        bermReach: b.bermReach === undefined ? undefined : positive(b.bermReach, 0, 'berm reach'),
      };
    });
    const rows = bodyRowsOf(host, 'ClaySoil', [...seen]);
    const [gx, gy, gz] = host.gravity;
    this.gravity = hypot(hypot(gx, gy), gz);
    this.forces = host.allocate('clay-soil-forces', rows * FORCE_WORDS * 8, 'f64', 1);
    this.mudline = host.allocate('clay-soil-mudline', this.count * 8, 'f64', BED_LAYOUT);
    this.pending = host.allocate('clay-soil-pending', this.count * 8, 'f64', BED_LAYOUT);
    this.ledger = host.allocate('clay-soil-ledger', LEDGER_WORDS * 8, 'f64', 1);
    this.contacts = host.allocate('clay-soil-contacts', this.bodies.length * CONTACT_WORDS * 8, 'f64', 1);
    this.change = new BedChange(host, this.terrain, 'clay-soil-bed-change');
    this.scratch = {
      under: new Float64Array(this.count),
      top: new Float64Array(this.count),
      mark: new Uint8Array(this.count),
      surface: new Float64Array(this.count),
    };
  }

  private words(region: Region): Float64Array {
    return regionWords(this.host.memory, region) as Float64Array;
  }

  step(context: StepContext, dt: number): void {
    const bedPort = context.inputs.get(BED_FIELD.name);
    const bodyPort = context.inputs.get(BODIES_FIELD.name);
    if (!bedPort || !bodyPort) throw soilError('Clay needs body and bed inputs. Add RigidSolver and TerrainBed.');
    if (
      bedPort.region.type !== 'f32' ||
      bedPort.region.layout !== BED_LAYOUT ||
      bedPort.region.byteLength !== this.count * 4
    )
      throw soilError('Match the clay terrain to the layout-1 TerrainBed field on the same grid.');
    const expected = this.forces.byteLength / (FORCE_WORDS * 8);
    if (bodyPort.region.type !== 'f32' || bodyPort.region.byteLength !== expected * BODY_WORDS * 4)
      throw soilError('Clay needs the layout-2 rigid body field. Connect the real RigidSolver.');
    const published = regionWords(bedPort.region.memory ?? this.host.memory, bedPort.region) as Float32Array;
    const rigid = regionWords(bodyPort.region.memory ?? this.host.memory, bodyPort.region) as Float32Array;
    const ledger = this.words(this.ledger);
    const mudline = this.words(this.mudline);
    if (ledger[7] === 0) {
      for (let i = 0; i < this.count; i++) mudline[i] = published[i]!;
      ledger[7] = 1;
    }
    // TerrainBed steps at the base rate and the clay at the rigid kernel's: the cuts exported since the bed last stepped are
    // not in its field yet, so the clay works on the field plus its own pending changes.
    const pending = this.words(this.pending);
    if (ledger[8] !== bedPort.tick + 1) {
      pending.fill(0);
      ledger[8] = bedPort.tick + 1;
    }
    const bed = this.scratch.surface;
    for (let i = 0; i < this.count; i++) bed[i] = published[i]! + pending[i]!;
    this.change.clear();
    const forces = this.words(this.forces);
    forces.fill(0);
    const offset = bodyPort.cell.map((value, axis) => (value - bedPort.cell[axis]!) * this.cellSize);
    for (let k = 0; k < this.bodies.length; k++) this.press(k, bed, rigid, mudline, forces, offset, dt);
    const deltas = this.change.deltas;
    for (let i = 0; i < this.count; i++) pending[i]! += deltas[i]!;
  }

  private press(
    index: number,
    bed: Float64Array,
    rigid: Float32Array,
    mudline: Float64Array,
    forces: Float64Array,
    offset: number[],
    dt: number,
  ): void {
    const body = this.bodies[index]!;
    const contact = this.words(this.contacts);
    contact.fill(0, index * CONTACT_WORDS, (index + 1) * CONTACT_WORDS);
    const at = body.row * BODY_WORDS;
    const invMass = rigid[at + 16]!;
    if (!(invMass > 0) || rigid[at + 23] === 0) return;
    const { columns, rows, width, depth, centre } = this.terrain;
    const dx = width / columns,
      dz = depth / rows,
      x0 = centre[0] - width / 2,
      z0 = centre[1] - depth / 2;
    const box = body.collider.aabb();
    const [ox, oy, oz] = offset as [number, number, number];
    // The bed vertices under the box, plus the berm margin (at most the box width again on each side).
    const span = Math.max(box.max[0] - box.min[0], box.max[2] - box.min[2]);
    const margin = body.bermReach ?? span;
    const c0 = Math.max(0, Math.floor((box.min[0] + ox - margin - x0) / dx)),
      c1 = Math.min(columns, Math.ceil((box.max[0] + ox + margin - x0) / dx)),
      r0 = Math.max(0, Math.floor((box.min[2] + oz - margin - z0) / dz)),
      r1 = Math.min(rows, Math.ceil((box.max[2] + oz + margin - z0) / dz));
    if (c0 > c1 || r0 > r1) return;
    const { under, top, mark } = this.scratch;
    const area = this.change.area;
    const height = box.max[1] - box.min[1] + 0.02;
    // Speculative contact: a vertex bears once its gap would close within the step (the body's fall at its speed plus a
    // step of gravity), so a body resting exactly on the clay it cut is still held instead of falling a step into it.
    const reach = Math.max(-rigid[at + 11]!, 0) * dt + this.gravity * dt * dt;
    let bearing = 0,
      sumP = 0,
      sumA = 0,
      sumAx = 0,
      sumAz = 0,
      embedded = 0,
      volume = 0,
      thick = 0;
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const i = r + (rows + 1) * c;
        mark[i] = 0;
        const x = x0 + dx * c - ox,
          z = z0 + dz * r - oz;
        if (x < box.min[0] || x > box.max[0] || z < box.min[2] || z > box.max[2]) continue;
        const up = this.physics.raycastCollider(body.collider, [x, box.min[1] - 0.01, z], [0, 1, 0], {
          maxDistance: height,
        });
        if (!up) continue;
        const down = this.physics.raycastCollider(body.collider, [x, box.max[1] + 0.01, z], [0, -1, 0], {
          maxDistance: height,
        });
        mark[i] = 1;
        under[i] = up.point[1] + oy;
        top[i] = down ? down.point[1] + oy : under[i]!;
        const p = bed[i]! - under[i]!;
        if (!(p > -reach)) continue;
        mark[i] = 2;
        const a = area[i]!;
        bearing++;
        sumA += a;
        sumAx += a * x;
        sumAz += a * z;
        sumP += a * p;
        const e = Math.min(Math.max(mudline[i]! - under[i]!, 0), top[i]! - under[i]!);
        embedded += a * Math.max(mudline[i]! - under[i]!, 0);
        volume += a * e;
        thick += a * (top[i]! - under[i]!);
      }
    if (!bearing || !(sumA > 0)) return;
    // The silhouette's centroid, second moments and perimeter.
    const ax = sumAx / sumA,
      az = sumAz / sumA;
    let sxx = 0,
      szz = 0,
      sxz = 0,
      crossings = 0;
    const diagonal = (dx * dz) / hypot(dx, dz);
    const inside = (c: number, r: number): boolean =>
      c >= c0 && c <= c1 && r >= r0 && r <= r1 && mark[r + (rows + 1) * c] === 2;
    for (let c = c0 - 1; c <= c1; c++)
      for (let r = r0 - 1; r <= r1; r++) {
        const here = inside(c, r);
        if (here) {
          const a = area[r + (rows + 1) * c]!,
            x = x0 + dx * c - ox - ax,
            z = z0 + dz * r - oz - az;
          sxx += a * x * x;
          szz += a * z * z;
          sxz += a * x * z;
        }
        // Cauchy-Crofton perimeter over four line families (along x, along z and both diagonals).
        if (here !== inside(c + 1, r)) crossings += dz;
        if (here !== inside(c, r + 1)) crossings += dx;
        if (here !== inside(c + 1, r + 1)) crossings += diagonal;
        if (inside(c + 1, r) !== inside(c, r + 1)) crossings += diagonal;
      }
    const perimeter = (Math.PI / 8) * crossings;
    const mean = (sxx + szz) / 2,
      spread = hypot((sxx - szz) / 2, sxz);
    const aspect = mean - spread > 0 ? Math.sqrt((mean + spread) / (mean - spread)) : 1;
    const B = Math.sqrt(sumA / aspect),
      L = sumA / B;
    const D = embedded / sumA;
    const wall = Math.min(D, thick / sumA);
    const _vx = rigid[at + 10]!,
      vy = rigid[at + 11]!,
      _vz = rigid[at + 12]!,
      wx = rigid[at + 13]!,
      wz = rigid[at + 15]!;
    const rx = ax - rigid[at + 7]!,
      rz = az - rigid[at + 9]!;
    const down = -(vy + wz * rx - wx * rz);
    const overlap = sumP / sumA;
    const mass = 1 / invMass;
    // The rigid branch: the force that cancels the downward speed and the body's weight over one step. Clay the body overlaps
    // has already flowed (rigid-plastic), so the overlap is cut, never pushed back: pushing it back over one step would leave
    // the body rising at overlap / dt, lift it off and drop it into a fresh yield each step. Loads of other solvers
    // (buoyancy) are not known here; a body they lighten lifts by their share of g dt^2 and settles back.
    // A speculative contact (a mean gap) lets the body close it over the step and no more.
    const hold = Math.max(0, (mass * (down + Math.min(overlap, 0) / dt)) / dt + mass * this.gravity);
    const su = this.strength + this.gradient * D;
    const side = this.strength + this.gradient * Math.max(D - wall / 2, 0);
    const shear = body.shearLength ?? Math.sqrt((4 * sumA) / Math.PI);
    const speed = Math.max(down, 0);
    const Se =
      su > 0
        ? clayStrainRateFactor(speed / (su * shear), this.rate)
        : speed > 0
          ? this.rate.maximum
          : this.rate.minimum;
    const Nc = body.bearingFactor ?? clayBearingFactor(D, B, L);
    const drag = 0.5 * this.density * body.drag * sumA * speed * speed;
    const buoyancy = (this.density - this.water) * this.gravity * volume;
    const capacity =
      Se * (su * Nc * sumA + (body.sideAdhesion * side * perimeter * wall) / this.sensitivity) +
      drag +
      Math.max(buoyancy, 0);
    let force = hold;
    const yielding = hold > capacity;
    if (yielding) {
      // True's added mass, twice the displaced soil, slows the yielding body as if it were heavier (gravity is the only load
      // this solver knows; another solver's loads are not scaled).
      const added = 2 * this.density * volume;
      force = Math.min(hold, (added * mass * this.gravity + mass * capacity) / (mass + added));
    }
    this.cut(body, bed, c0, c1, r0, r1, B);
    // The rigid branch in rotation: the horizontal torque that stops the tilting over one step,
    // through the 2 x 2 x-z block of the world inverse inertia, held to what moving the resultant to the silhouette's edge
    // can give (half-widths sqrt(3 S / A) of an equivalent rectangle).
    const levelZ = -wz,
      levelX = -wx;
    const ixx = rigid[at + 17]!,
      ixz = rigid[at + 19]!,
      izz = rigid[at + 22]!,
      det = ixx * izz - ixz * ixz;
    let tx = 0,
      tz = 0;
    if (det > 0) {
      tx = (izz * levelX - ixz * levelZ) / det / dt;
      tz = (ixx * levelZ - ixz * levelX) / det / dt;
    }
    const reachX = force * Math.sqrt((3 * sxx) / sumA),
      reachZ = force * Math.sqrt((3 * szz) / sumA);
    tz = Math.max(-reachX, Math.min(reachX, tz));
    tx = Math.max(-reachZ, Math.min(reachZ, tx));
    const o = body.row * FORCE_WORDS;
    forces[o + 1] = force;
    forces[o + 3] = -rz * force + tx;
    forces[o + 5] = rx * force + tz;
    const ledger = this.words(this.ledger);
    ledger[5]! -= force * dt;
    contact.set([sumA, D, Nc, Se, yielding ? 1 : 0], index * CONTACT_WORDS);
  }

  /** Cuts the bed under the silhouette to the body's underside and lays the volume, less compaction, on a berm. */
  private cut(body: Bound, bed: Float64Array, c0: number, c1: number, r0: number, r1: number, width: number): void {
    const { columns, rows, width: w, depth, centre } = this.terrain;
    const dx = w / columns,
      dz = depth / rows,
      x0 = centre[0] - w / 2,
      z0 = centre[1] - depth / 2;
    const { under, mark } = this.scratch;
    const area = this.change.area;
    const deltas = this.change.deltas;
    const reach = body.bermReach ?? width;
    let removed = 0;
    const edge: number[] = [];
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const i = r + (rows + 1) * c;
        if (mark[i] !== 2) continue;
        const cut = Math.max(bed[i]! - under[i]!, 0);
        deltas[i]! -= cut;
        removed += cut * area[i]!;
        const n = (cc: number, rr: number) =>
          cc < c0 || cc > c1 || rr < r0 || rr > r1 || mark[rr + (rows + 1) * cc] !== 2;
        if (n(c + 1, r) || n(c - 1, r) || n(c, r + 1) || n(c, r - 1)) edge.push(x0 + dx * c, z0 + dz * r);
      }
    const ledger = this.words(this.ledger);
    const kept = removed * (1 - this.compaction);
    ledger[0]! += removed;
    ledger[2]! += removed - kept;
    // Berm weights: a linear fall from the silhouette edge to `reach`, on free vertices only (none under the body).
    const weights: number[] = [];
    let total = 0;
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const i = r + (rows + 1) * c;
        if (mark[i] !== 0) continue;
        const x = x0 + dx * c,
          z = z0 + dz * r;
        let nearest = Infinity;
        for (let e = 0; e < edge.length; e += 2) nearest = Math.min(nearest, hypot(x - edge[e]!, z - edge[e + 1]!));
        const weight = nearest < reach ? 1 - nearest / reach : 0;
        if (weight > 0) {
          weights.push(i, weight);
          total += weight * area[i]!;
        }
      }
    if (!(total > 0)) {
      ledger[3]! += kept;
      return;
    }
    const lift = kept / total;
    let laid = 0;
    for (let k = 0; k < weights.length; k += 2) {
      const i = weights[k]!;
      const rise = lift * weights[k + 1]!;
      deltas[i]! += rise;
      laid += rise * area[i]!;
    }
    ledger[1]! += laid;
  }

  /** Last tick's world-space force (N) and torque about the centre of mass (N m) on body row `row`. */
  read(row: number): { readonly force: Point; readonly torque: Point } {
    const out = this.words(this.forces);
    const at = row * FORCE_WORDS;
    if (!Number.isSafeInteger(row) || at < 0 || at >= out.length)
      throw soilError('Clay body row is out of bounds. Choose a row in this rigid world.');
    return { force: [out[at]!, out[at + 1]!, out[at + 2]!], torque: [out[at + 3]!, out[at + 4]!, out[at + 5]!] };
  }

  /** The last contact of bound body `index`: silhouette area m^2, embedment m, bearing factor, strain-rate factor, yielding. */
  contact(index: number): {
    readonly area: number;
    readonly embedment: number;
    readonly bearingFactor: number;
    readonly strainRate: number;
    readonly yielding: boolean;
  } {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.bodies.length)
      throw soilError('Clay body index is out of bounds. Choose a bound body.');
    const w = this.words(this.contacts).subarray(index * CONTACT_WORDS, (index + 1) * CONTACT_WORDS);
    return { area: w[0]!, embedment: w[1]!, bearingFactor: w[2]!, strainRate: w[3]!, yielding: w[4] === 1 };
  }

  /** Volumes cut, laid on berms, compacted and left off the grid since the start, m^3. */
  budget(): ClayBudget {
    const l = this.words(this.ledger);
    return { removed: l[0]!, deposited: l[1]!, compacted: l[2]!, exported: l[3]! };
  }

  /** Total impulse the bodies have put on the bed since the start, N s, world axes: the opposite of what the bed gave them. */
  bedImpulse(): Point {
    const l = this.words(this.ledger);
    return [l[4]!, l[5]!, l[6]!];
  }

  exportPorts(tick: number): readonly Port[] {
    return [
      { field: BODY_FORCES_FIELD.name, region: this.forces, tick, cell: this.host.cell },
      this.change.port(tick, this.host.cell),
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.forces, this.mudline, this.pending, this.ledger, this.contacts, this.change.state];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
