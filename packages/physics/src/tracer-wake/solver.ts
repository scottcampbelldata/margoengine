import { MargoError } from '@margoengine/math/errors';
import type { FlowField, FlowSample } from '@margoengine/math/fields';
import { hypot } from '@margoengine/math/pinned';
import type { SwimSolver } from '../life/solver.js';
import { SWIM_WAKE_FIELD, SWIM_WAKE_LAYOUT, SWIM_WAKE_WORDS } from '../life/wake.js';
import { regionWords } from '../world/memory.js';
import {
  type Cell,
  type FieldDescriptor,
  isRateLevel,
  type Port,
  type RateLevel,
  rateOf,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { vortexRingConvection, vortexRingVelocity } from './ring.js';

// Active count, oldest slot, phase, pending impulse and retired impulse.
const HEADER = 9;
// Centre, water impulse, loop radius and squared Gaussian core radius.
const RING = 8;
const STILL_CELL: Cell = [0, 0, 0];

export interface SwimVortexWakeParams {
  /** The source of the named wake field. Add the swimmer first, then stagger it before this receiver. */
  swim: SwimSolver;
  /** Source body row (default 0). */
  body?: number;
  /** Initial Gaussian core scale divided by loop radius, in [0.125, 1]. Supply the ratio for the observed wake. */
  coreRatio: number;
  /** Ambient water flow. The ring velocity is added to this current (default still water). */
  water?: FlowField;
  /** Water density for the impulse and circulation relation, kg/m³ (default 1025). */
  density?: number;
  /** Molecular kinematic viscosity, m²/s (default 1e-6). */
  viscosity?: number;
  /** Most recent coherent rings to retain. Default 32, at most 256. */
  capacity?: number;
  /** Side length of one origin cell, m. Defaults to 4096. */
  cellSize?: number;
  /** The same clock level used by the swimmer. Default 0 (60 Hz). */
  rate?: RateLevel;
}

function wakeError(message: string): MargoError {
  return new MargoError('unsupported', message);
}

/**
 * A swimmer's three-dimensional tail wake as a water FlowField. Each half stroke emits a Gaussian vortex ring
 * carrying the accepted tail impulse. Use this flow for the swimmer and for its tracer. Route each tail impulse once.
 */
export class SwimVortexWake implements Solver<SwimVortexWakeParams>, FlowField {
  readonly medium = 'water' as const;
  private host?: SolverHost;
  private params?: Required<Omit<SwimVortexWakeParams, 'water'>> & Pick<SwimVortexWakeParams, 'water'>;
  private state?: Region;
  private next = new Float64Array(0);
  private readonly induced: [number, number] = [0, 0];
  private readonly ambient: FlowSample = { velocity: [0, 0, 0], density: 1025, temperature: 288 };

  constructor(
    readonly id = 'swimVortexWake',
    private readonly field: FieldDescriptor = SWIM_WAKE_FIELD,
  ) {}

  get cell(): Cell {
    return this.host?.cell ?? STILL_CELL;
  }

  describe(): SolverDescription {
    const rate = this.params?.rate ?? 0;
    return { id: this.id, fields: [{ field: this.field, access: 'read' }], rate, stableRate: () => rate };
  }

  init(host: SolverHost, params: SwimVortexWakeParams): void {
    if (this.host)
      throw new MargoError(
        'state',
        'The wake already belongs to a world. Create a new SwimVortexWake for another world.',
      );
    const {
      swim,
      body = 0,
      coreRatio,
      water,
      density = 1025,
      viscosity = 1e-6,
      capacity = 32,
      cellSize = 4096,
      rate = 0,
    } = params ?? {};
    if (
      !swim ||
      !Number.isSafeInteger(body) ||
      body < 0 ||
      !swim.describe().fields.some(({ access, field }) => access === 'write' && field.name === this.field.name)
    )
      throw wakeError('Give the tail wake a SwimSolver already in the world and a valid swimmer body row.');
    if (
      !(
        coreRatio >= 0.125 &&
        coreRatio <= 1 &&
        density > 0 &&
        Number.isFinite(density) &&
        viscosity > 0 &&
        Number.isFinite(viscosity)
      )
    )
      throw wakeError(
        'Use a Gaussian wake core ratio from 0.125 to 1 and finite positive water density and viscosity.',
      );
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 256 || !isRateLevel(rate))
      throw wakeError('Supply a whole ring capacity from 1 to 256 and the same clock level as the swimmer.');
    if (!(cellSize > 0 && Number.isFinite(cellSize)))
      throw wakeError('Give the tail wake the world origin cell size as a finite positive length.');
    if (water && (water === this || water.medium !== 'water' || typeof water.sample !== 'function'))
      throw wakeError('Provide a separate ambient water flow for the tail wake or omit water.');
    const phase = swim.read(body).phase;
    const state = host.allocate('swim-vortex-rings', (HEADER + capacity * RING) * 8, 'f64', 1);
    (regionWords(host.memory, state) as Float64Array)[2] = phase;
    this.host = host;
    this.params = { swim, body, coreRatio, water, density, viscosity, capacity, cellSize, rate };
    this.state = state;
    this.next = new Float64Array(HEADER + capacity * RING);
  }

  private accepted(): Float64Array {
    if (!this.host || !this.state)
      throw wakeError('Add the tail wake to a PhysicsWorld before reading or stepping it.');
    return regionWords(this.host.memory, this.state) as Float64Array;
  }

  private background(x: number, y: number, z: number, t: number, out: FlowSample): FlowSample {
    const density = this.params?.density ?? 1025;
    const water = this.params?.water;
    if (water) {
      const [cx, cy, cz] = this.cell;
      const [wx, wy, wz] = water.cell;
      const span = this.params!.cellSize;
      const sample = water.sample(x + (cx - wx) * span, y + (cy - wy) * span, z + (cz - wz) * span, t, out);
      if (
        !sample?.velocity ||
        ![sample.velocity[0], sample.velocity[1], sample.velocity[2], sample.density, sample.temperature].every(
          Number.isFinite,
        )
      )
        throw wakeError('Return finite velocity, density and temperature from the ambient water flow.');
      return sample;
    }
    out.velocity[0] = 0;
    out.velocity[1] = 0;
    out.velocity[2] = 0;
    out.density = density;
    out.temperature = 288;
    return out;
  }

  step({ tick, level, cell, inputs }: StepContext, dt: number): void {
    const next = this.next;
    next.set(this.accepted());
    const { swim, body, density, viscosity, coreRatio, capacity, cellSize } = this.params!;
    const packet = inputs.get(this.field.name);
    const region = packet?.region;
    const offset = 2 * SWIM_WAKE_WORDS * body;
    if (
      !packet ||
      !region ||
      packet.tick !== tick ||
      region.type !== 'f64' ||
      region.layout !== SWIM_WAKE_LAYOUT ||
      region.byteLength % (2 * SWIM_WAKE_WORDS * 8) !== 0 ||
      region.byteLength < 8 * (offset + 2 * SWIM_WAKE_WORDS)
    )
      throw wakeError(
        'Connect the active swimmer wake and stagger the swimmer before its vortex receiver at the same rate.',
      );
    const rows = regionWords(region.memory ?? this.host!.memory, region) as Float64Array;
    const row = rows.subarray(offset, offset + SWIM_WAKE_WORDS);
    if (!row.every(Number.isFinite) || row[7]! < 0 || row[7]! > 1)
      throw wakeError('Return finite tail impulses and a wetted fraction from zero to one in the swimmer wake.');
    const [x, y, z, ix, iy, iz, radius, wet] = row;
    const phase = swim.read(body).phase;
    const time = (tick + 0.5) / rateOf(level);
    const count = next[0]!;
    for (let ring = 0; ring < count; ring++) {
      const at = HEADER + RING * ring;
      const rx = next[at]!,
        ry = next[at + 1]!,
        rz = next[at + 2]!;
      const vx = next[at + 3]!,
        vy = next[at + 4]!,
        vz = next[at + 5]!;
      const impulse = hypot(vx, vy, vz);
      const loop = next[at + 6]!;
      const oldCore = next[at + 7]!;
      const core = Math.sqrt(oldCore + 2 * viscosity * dt);
      const circulation = impulse / (density * Math.PI * loop * loop);
      const advance = (vortexRingConvection(loop, core, circulation, this.induced) * dt) / impulse;
      const { velocity } = this.background(rx, ry, rz, time, this.ambient);
      next[at] = rx + velocity[0] * dt + vx * advance;
      next[at + 1] = ry + velocity[1] * dt + vy * advance;
      next[at + 2] = rz + velocity[2] * dt + vz * advance;
      next[at + 7] = oldCore + 4 * viscosity * dt;
    }
    // The water packet is already wet-weighted. Release one ring when the source enters the next half stroke.
    const previousPhase = next[2]!;
    const cross = phase < 0.5 !== previousPhase < 0.5;
    const share = cross
      ? phase < previousPhase
        ? (1 - previousPhase) / (1 + phase - previousPhase)
        : (0.5 - previousPhase) / (phase - previousPhase)
      : 1;
    next[3]! += ix! * share;
    next[4]! += iy! * share;
    next[5]! += iz! * share;
    const released = cross || wet === 0;
    if (released && next.subarray(3, 6).some((component) => component !== 0)) {
      const slot = next[1]!;
      const at = HEADER + RING * slot;
      const [cx, cy, cz] = cell;
      const [px, py, pz] = packet.cell;
      const core = radius! * coreRatio;
      if (!(radius! > 0 && core * core > 0))
        throw wakeError('Supply wakes with positive, representable loop and core radii.');
      if (count === capacity) for (let axis = 0; axis < 3; axis++) next[6 + axis]! += next[at + 3 + axis]!;
      next[at] = x! + (px - cx) * cellSize;
      next[at + 1] = y! + (py - cy) * cellSize;
      next[at + 2] = z! + (pz - cz) * cellSize;
      next.copyWithin(at + 3, 3, 6);
      next[at + 6] = radius!;
      next[at + 7] = core * core;
      next.fill(0, 3, 6);
      next[0] = Math.min(capacity, count + 1);
      next[1] = (slot + 1) % capacity;
    }
    next[3]! += ix! * (1 - share);
    next[4]! += iy! * (1 - share);
    next[5]! += iz! * (1 - share);
    next[2] = phase;
    if (!next.every(Number.isFinite))
      throw wakeError('Tail wake state exceeds numeric range. Use physical positions, wake impulses and core sizes.');
    this.accepted().set(next);
  }

  sample(
    x: number,
    y: number,
    z: number,
    time: number,
    out: FlowSample = { velocity: [0, 0, 0], density: 0, temperature: 0 },
  ): FlowSample {
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(time)))
      throw wakeError('Sample the tail wake at finite cell-local coordinates and world time.');
    const background = this.background(x, y, z, time, out);
    if (background !== out) {
      out.velocity[0] = background.velocity[0];
      out.velocity[1] = background.velocity[1];
      out.velocity[2] = background.velocity[2];
      out.density = background.density;
      out.temperature = background.temperature;
    }
    if (!this.state) return out;
    const state = this.accepted();
    const { density } = this.params!;
    for (let ring = 0; ring < state[0]!; ring++) {
      const at = HEADER + RING * ring;
      const vx = state[at + 3]!,
        vy = state[at + 4]!,
        vz = state[at + 5]!;
      const impulse = hypot(vx, vy, vz);
      const nx = vx / impulse,
        ny = vy / impulse,
        nz = vz / impulse;
      const dx = x - state[at]!,
        dy = y - state[at + 1]!,
        dz = z - state[at + 2]!;
      const axial = nx * dx + ny * dy + nz * dz;
      const rx = dx - nx * axial,
        ry = dy - ny * axial,
        rz = dz - nz * axial;
      const radial = hypot(rx, ry, rz);
      const radius = state[at + 6]!;
      const circulation = impulse / (density * Math.PI * radius * radius);
      vortexRingVelocity(radius, Math.sqrt(state[at + 7]!), circulation, radial, axial, this.induced);
      const [across, along] = this.induced;
      const scale = radial === 0 ? 0 : across / radial;
      out.velocity[0] += nx * along + rx * scale;
      out.velocity[1] += ny * along + ry * scale;
      out.velocity[2] += nz * along + rz * scale;
    }
    if (!out.velocity.every(Number.isFinite))
      throw wakeError(
        'Tail wake velocity exceeds numeric range. Use finite query positions and physical source values.',
      );
    return out;
  }

  /** Cumulative tail impulse in N·s as active rings, the current half stroke and previously retired rings. */
  momentum(): { rings: number; coherent: number[]; pending: number[]; retired: number[] } {
    const state = this.accepted();
    const rings = state[0]!;
    const coherent = [0, 0, 0];
    for (let ring = 0; ring < rings; ring++)
      for (let axis = 0; axis < 3; axis++) coherent[axis]! += state[HEADER + RING * ring + 3 + axis]!;
    return { rings, coherent, pending: Array.from(state.slice(3, 6)), retired: Array.from(state.slice(6, 9)) };
  }

  exportPorts(): readonly Port[] {
    return [];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return this.state ? [this.state] : [];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
