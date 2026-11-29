// The plume as a solver of the physics framework (FIRE-03): it reads an ExplosionSolver's `hot-gas` field (FIRE-05) and,
// for each charge or gun gone off, lifts a thermal from its fireball by thermal.ts, on the thermal's own clock of
// THERMAL_STEP seconds so every frame rate and a snapshot give the same cloud. Each thermal's centre, radius, top, speed and
// temperature are published as `'<id>:thermals'` for renderers, the camera and the dust a cloud carries (ATMO-06).
import type { Vec3 } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import { hypot } from '@margoengine/math/pinned';
import { HOT_GAS_WORDS } from '../explosive/solver.js';
import { regionWords } from '../world/memory.js';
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
import { rateOf } from '../world/solver.js';
import { plumeError } from './errors.js';
import {
  checkPlume,
  type PlumeAir,
  THERMAL_STATE,
  THERMAL_STEP,
  type ThermalOptions,
  thermalShape,
  thermalStart,
  thermalStep,
} from './thermal.js';

/** The layout version of the thermal rows. */
export const THERMAL_LAYOUT = 1;
/**
 * Words of a `thermals` row, one a hot-gas row: the centre x, y, z (m), radius (m), cloud top (m), vertical speed (m/s),
 * mean temperature (K), age (s), heat (J) and state (0 waiting, 1 rising).
 */
export const THERMAL_WORDS = 10;
/** Words of a thermal's own state row: the thermal's state, its steps taken and whether it has started. */
const OWN = THERMAL_STATE + 2;

/** What a {@link PlumeSolver} is made from. */
export interface PlumeParams {
  /** The air the thermals rise through (default the standard atmosphere, still). */
  readonly air?: PlumeAir;
  /** How they entrain (default Scorer's 0.25 and a sphere's added mass). */
  readonly options?: ThermalOptions;
}

/** The thermals that explosions' heat lifts. */
export class PlumeSolver implements Solver<PlumeParams> {
  readonly thermalsField: FieldDescriptor;
  private host: SolverHost | null = null;
  private own: Region | null = null;
  private out: Region | null = null;
  private count = 0;
  private air: PlumeAir = {};
  private options: ThermalOptions = {};
  private steps = 0;

  /** @param hotGas - the `hotGasField` of the ExplosionSolver whose charges and guns heat the air. */
  constructor(
    readonly hotGas: FieldDescriptor,
    readonly id = 'plume',
  ) {
    if (!hotGas || hotGas.kind !== 'particleSet' || !hotGas.name.endsWith(':hot-gas'))
      throw plumeError("A PlumeSolver reads an ExplosionSolver's hotGasField; pass it.");
    this.thermalsField = {
      name: `${id}:thermals`,
      kind: 'particleSet',
      quantity: 'thermal centre, radius, top, vertical speed, temperature, age, heat and state',
      unit: 'm, m/s, K, s, J, 1',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0 as RateLevel,
      stableRate: () => 0 as RateLevel,
      fields: [
        { field: this.hotGas, access: 'read' },
        { field: this.thermalsField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: PlumeParams = {}): void {
    const air = params.air ?? {},
      options = params.options ?? {};
    checkPlume(air, options);
    const g = hypot(host.gravity[0], host.gravity[1], host.gravity[2]);
    if (params.air?.gravity === undefined && g > 0) this.air = { ...air, gravity: g };
    else this.air = air;
    this.options = options;
    const port = host.port(this.hotGas.name);
    if (!port) throw plumeError('Add the ExplosionSolver to the world before the PlumeSolver that reads its hot gas.');
    this.count = Math.floor(port.region.byteLength / 8 / HOT_GAS_WORDS);
    this.host = host;
    this.own = host.allocate('thermal-state', Math.max(1, this.count) * OWN * 8, 'f64', THERMAL_LAYOUT);
    this.out = host.allocate('thermals', Math.max(1, this.count) * THERMAL_WORDS * 8, 'f64', THERMAL_LAYOUT);
  }

  private live(): SolverHost {
    if (!this.host)
      throw new MargoError('state', 'PlumeSolver is not in a world yet; add it with world.add(plume, {}).');
    return this.host;
  }

  step(context: StepContext, _dt: number): void {
    const host = this.live();
    const port = context.inputs.get(this.hotGas.name);
    if (!port) return;
    const gas = regionWords(port.region.memory ?? host.memory, port.region) as Float64Array;
    const own = regionWords(host.memory, this.own!) as Float64Array;
    const out = regionWords(host.memory, this.out!) as Float64Array;
    const now = (context.tick + 1) / rateOf(context.level);
    const scratch = new Float64Array(THERMAL_STATE);
    for (let i = 0; i < this.count; i++) {
      const h = i * HOT_GAS_WORDS,
        s = i * OWN,
        o = i * THERMAL_WORDS;
      const released = gas[h + 8]! === 1,
        t0 = gas[h + 3]!,
        heat = gas[h + 4]!,
        radius = gas[h + 6]!;
      if (!released || !(t0 <= now) || !(heat > 0) || !(radius > 0)) continue;
      const state = own.subarray(s, s + THERMAL_STATE);
      if (own[s + THERMAL_STATE + 1]! !== 1) {
        state.set(thermalStart(heat, radius, [gas[h]!, gas[h + 1]!, gas[h + 2]!], this.air));
        own[s + THERMAL_STATE] = 0;
        own[s + THERMAL_STATE + 1] = 1;
      }
      // The thermal's own clock: whole steps up to now, then the part step for what this frame shows.
      const age = now - t0;
      const target = Math.floor(age / THERMAL_STEP);
      while (own[s + THERMAL_STATE]! < target) {
        thermalStep(state, THERMAL_STEP, this.air, this.options);
        own[s + THERMAL_STATE] = own[s + THERMAL_STATE]! + 1;
        this.steps++;
      }
      scratch.set(state);
      thermalStep(scratch, age - target * THERMAL_STEP, this.air, this.options);
      const shape = thermalShape(scratch, this.air, this.options);
      out[o] = scratch[4]!;
      out[o + 1] = scratch[0]!;
      out[o + 2] = scratch[5]!;
      out[o + 3] = shape.radius;
      out[o + 4] = scratch[0]! + shape.radius;
      out[o + 5] = shape.speed;
      out[o + 6] = shape.temperature;
      out[o + 7] = age;
      out[o + 8] = heat;
      out[o + 9] = 1;
    }
  }

  exportPorts(tick: number): readonly Port[] {
    this.live();
    return [{ field: this.thermalsField.name, region: this.out!, tick, cell: [0, 0, 0] }];
  }

  importPorts(_tick: number): void {}

  stateRegions(): readonly Region[] {
    this.live();
    return [this.own!, this.out!];
  }

  extraState(): readonly Region[] {
    return [];
  }

  /** The work so far: thermal steps taken. */
  get counts(): { readonly steps: number } {
    return { steps: this.steps };
  }

  /**
   * Thermal `i` (its hot-gas row: the charges', then the guns'), as the last step left it.
   * @throws MargoError (`unsupported`) for an index outside the rows.
   */
  thermal(i: number): {
    centre: Vec3;
    radius: number;
    top: number;
    speed: number;
    temperature: number;
    age: number;
    heat: number;
    rising: boolean;
  } {
    const host = this.live();
    if (!(Number.isInteger(i) && i >= 0 && i < this.count))
      throw plumeError(`Thermal index must be a whole number from 0 to ${this.count - 1}; got ${i}.`);
    const out = regionWords(host.memory, this.out!) as Float64Array,
      o = i * THERMAL_WORDS;
    return {
      centre: [out[o]!, out[o + 1]!, out[o + 2]!],
      radius: out[o + 3]!,
      top: out[o + 4]!,
      speed: out[o + 5]!,
      temperature: out[o + 6]!,
      age: out[o + 7]!,
      heat: out[o + 8]!,
      rising: out[o + 9]! === 1,
    };
  }
}
