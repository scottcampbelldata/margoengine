import { regionWords } from '../world/memory.js';
import type {
  Cell,
  FieldDescriptor,
  Port,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '../world/solver.js';
import {
  bindBladeRow,
  bindGas,
  checkFlow,
  solveBladeRow,
  station,
  turbineFailure,
  type AxialBladeRow,
  type AxialFlowState,
  type BladeRow,
  type Gas,
  type TurbomachineGas,
  type TurbomachineStation,
} from './axial.js';

export type { AxialBladeRow, AxialFlowState, TurbomachineGas, TurbomachineStation } from './axial.js';

/** Version of the f64 inlet, shaft speed, flow, and work records. */
export const TURBOMACHINE_LAYOUT = 1;
/** p, T, axial velocity, swirl, density, absolute total p and T, blade-frame Mach. */
export const TURBOMACHINE_STATION_WORDS = 8;
/** Shaft speed, mass flow, torque on shaft, power and cumulative work to gas, cumulative shaft impulse. */
export const TURBOMACHINE_SHAFT_WORDS = 6;

const F64 = Float64Array.BYTES_PER_ELEMENT;

function field(name: string, quantity: string, unit: string): FieldDescriptor {
  if (typeof name !== 'string' || !name.trim())
    throw turbineFailure('Name each turbomachinery field with a unique nonempty string.');
  return Object.freeze({ name, kind: 'scalarSeries', quantity, unit, centring: 'cell' });
}

/** Descriptor for four f64 words: static pressure and temperature, axial speed and signed swirl in SI units. */
export function turbomachineryInletField(name: string): FieldDescriptor {
  return field(name, 'axialFlowInlet', 'Pa K m/s m/s');
}

/** Descriptor for one f64 signed shaft angular velocity in radians per second. */
export function turbomachineryShaftSpeedField(name: string): FieldDescriptor {
  return field(name, 'shaftAngularVelocity', 'rad/s');
}

/** The optional upstream fields sampled in the same signed world cell. */
export interface TurbomachineryInputs {
  readonly inlet?: FieldDescriptor;
  readonly shaft?: FieldDescriptor;
}

/** Geometry and fallback inlet and shaft data for a subsonic axial mean line. */
export interface TurbomachineryParams {
  /** Static input used at frame zero or in the absence of a registered inlet. */
  readonly inlet: AxialFlowState;
  /** Positive axial annulus area at the inlet, m². */
  readonly inletArea: number;
  /** Rotating or stationary blade rows ordered downstream. */
  readonly rows: readonly AxialBladeRow[];
  /** Shaft angular speed when no separate field is connected, rad/s. Default 0. */
  readonly shaftSpeed?: number;
  /** Constant ideal-gas properties. Default dry air. */
  readonly gas?: TurbomachineGas;
}

/** Accepted signed flow rate and shaft reaction in SI units. */
export interface TurbomachineShaft {
  readonly speed: number;
  readonly massFlow: number;
  readonly torque: number;
  readonly power: number;
  readonly joules: number;
  readonly angularImpulse: number;
}

function checkDescriptor(actual: FieldDescriptor, expected: FieldDescriptor): FieldDescriptor {
  if (
    actual.kind !== expected.kind ||
    actual.quantity !== expected.quantity ||
    actual.centring !== expected.centring ||
    actual.unit !== expected.unit
  )
    throw turbineFailure('Use turbomachineryInletField or turbomachineryShaftSpeedField for the SI input port.');
  return expected;
}

function pack(out: Float64Array, index: number, data: TurbomachineStation): void {
  out.set(
    [
      data.pressure,
      data.temperature,
      data.axialVelocity,
      data.swirlVelocity,
      data.density,
      data.totalPressure,
      data.totalTemperature,
      data.relativeMach,
    ],
    index * TURBOMACHINE_STATION_WORDS,
  );
}

/** Axial rotor and stator through-flow, with accepted gas states and an opposing shaft load on the world clock. */
export class TurbomachinerySolver implements Solver<TurbomachineryParams> {
  /** Layout-1 inlet and row exit states in downstream order. */
  readonly flowField: FieldDescriptor;
  /** Layout-1 mass flow, shaft reaction, and signed gas-work account. */
  readonly shaftField: FieldDescriptor;
  private readonly inletField?: FieldDescriptor;
  private readonly speedField?: FieldDescriptor;
  private host?: SolverHost;
  private flowState!: Region;
  private shaftState!: Region;
  private inlet!: AxialFlowState;
  private inletArea = 0;
  private speed = 0;
  private rows!: readonly BladeRow[];
  private gas!: Gas;
  private trial!: Float64Array;
  private readonly shaftTrial = new Float64Array(TURBOMACHINE_SHAFT_WORDS);

  /** Give each machine a unique registry identifier and optional inlet and shaft ports. */
  constructor(
    readonly id = 'turbomachinery',
    fields: TurbomachineryInputs = {},
  ) {
    if (typeof id !== 'string' || !id.trim() || !fields || typeof fields !== 'object')
      throw turbineFailure('Use a nonempty machine id and an object for optional registered inputs.');
    this.inletField =
      fields.inlet === undefined
        ? undefined
        : checkDescriptor(fields.inlet, turbomachineryInletField(fields.inlet?.name));
    this.speedField =
      fields.shaft === undefined
        ? undefined
        : checkDescriptor(fields.shaft, turbomachineryShaftSpeedField(fields.shaft?.name));
    this.flowField = field(`${id}.flow`, 'axialBladeStations', 'SI');
    this.shaftField = field(`${id}.shaft`, 'axialBladeShaftLoad', 'SI');
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: 0,
      stableRate: () => 0,
      fields: [
        ...(this.inletField ? [{ field: this.inletField, access: 'read' as const }] : []),
        ...(this.speedField ? [{ field: this.speedField, access: 'read' as const }] : []),
        { field: this.flowField, access: 'write' },
        { field: this.shaftField, access: 'write' },
      ],
    };
  }

  init(host: SolverHost, params: TurbomachineryParams): void {
    if (this.host) throw turbineFailure('Create a fresh turbomachine when adding it to another world.');
    if (!params || typeof params !== 'object')
      throw turbineFailure('Supply inlet conditions and axial blade geometry.');
    const { inlet, inletArea, rows, shaftSpeed = 0, gas = {} } = params;
    checkFlow(inlet);
    if (
      !(inletArea > 0 && Number.isFinite(inletArea)) ||
      !Number.isFinite(shaftSpeed) ||
      !Array.isArray(rows) ||
      !rows.length
    )
      throw turbineFailure('Use a positive inlet area, a finite shaft speed and one or more axial blade rows.');
    const flowBytes = (rows.length + 1) * TURBOMACHINE_STATION_WORDS * F64;
    if (flowBytes >= 0x100000000)
      throw turbineFailure('Reduce the number of axial rows so the stations fit the addressable world arena.');
    this.inlet = { ...inlet };
    this.inletArea = inletArea;
    this.rows = Array.from(rows, bindBladeRow);
    this.speed = shaftSpeed;
    this.gas = bindGas(gas);
    this.trial = new Float64Array(flowBytes / F64);
    this.solve(inlet, shaftSpeed, 0, 0, 0);
    this.flowState = host.allocate(this.flowField.name, flowBytes, 'f64', TURBOMACHINE_LAYOUT);
    this.shaftState = host.allocate(this.shaftField.name, this.shaftTrial.byteLength, 'f64', TURBOMACHINE_LAYOUT);
    this.host = host;
    this.words(this.flowState).set(this.trial);
    this.words(this.shaftState).set(this.shaftTrial);
  }

  step(context: StepContext, dt: number): void {
    if (!this.host || !(dt > 0 && Number.isFinite(dt)))
      throw turbineFailure('Add the machine to the world and step it using a finite positive clock duration.');
    const input = this.inletField && this.input(context, this.inletField, 4);
    const inlet = input
      ? {
          pressure: input[0]!,
          temperature: input[1]!,
          axialVelocity: input[2]!,
          swirlVelocity: input[3]!,
        }
      : this.inlet;
    const speed = this.speedField ? this.input(context, this.speedField, 1)[0]! : this.speed;
    const prior = this.words(this.shaftState);
    this.solve(inlet, speed, dt, prior[4]!, prior[5]!);
    this.words(this.flowState).set(this.trial);
    this.words(this.shaftState).set(this.shaftTrial);
  }

  private solve(inlet: AxialFlowState, speed: number, dt: number, oldJoules: number, oldImpulse: number): void {
    checkFlow(inlet);
    if (!Number.isFinite(speed)) throw turbineFailure('Publish a finite signed shaft angular speed.');
    let current = station(inlet, this.gas);
    const massFlow = current.density * this.inletArea * current.axialVelocity;
    if (!(massFlow > 0 && Number.isFinite(massFlow)))
      throw turbineFailure('Scale the inlet area and gas state to give a finite positive mass flow.');
    pack(this.trial, 0, current);
    let torque = 0;
    for (const [index, row] of this.rows.entries()) {
      const result = solveBladeRow(current, row, this.gas, speed, massFlow);
      pack(this.trial, index + 1, result.outlet);
      current = result.outlet;
      torque += result.torque;
    }
    const power = speed && torque ? -speed * torque : 0;
    const joules = oldJoules + power * dt;
    const angularImpulse = oldImpulse + torque * dt;
    if (![torque, power, joules, angularImpulse].every(Number.isFinite))
      throw turbineFailure(
        'Reduce the shaft speed, load or step so the gas-work and angular-impulse records stay finite.',
      );
    this.shaftTrial.set([speed, massFlow, torque, power, joules, angularImpulse]);
  }

  private input(context: StepContext, field: FieldDescriptor, size: number): Float64Array {
    const port = context.inputs.get(field.name);
    const region = port?.region;
    const memory = region?.memory ?? this.host!.memory;
    if (
      port?.field !== field.name ||
      !Number.isSafeInteger(port.tick) ||
      port.tick < -1 ||
      port.tick > context.tick ||
      port.cell?.length !== 3 ||
      !context.cell.every((value, i) => value === port.cell[i]) ||
      region?.type !== 'f64' ||
      region.layout !== TURBOMACHINE_LAYOUT ||
      region.byteLength !== size * F64 ||
      !Number.isSafeInteger(region.byteOffset) ||
      region.byteOffset < 0 ||
      region.byteOffset % F64 !== 0 ||
      !(memory instanceof WebAssembly.Memory) ||
      region.byteOffset + region.byteLength > memory.buffer.byteLength
    )
      throw turbineFailure('Publish an aligned layout-1 f64 inlet or shaft-speed row in the same signed world cell.');
    return (regionWords(memory, region) as Float64Array).slice();
  }

  private words(region: Region): Float64Array {
    if (!this.host) throw turbineFailure('Add the machine to a PhysicsWorld before reading its accepted state.');
    return regionWords(this.host.memory, region) as Float64Array;
  }

  /** Read the inlet at index zero or the accepted downstream state after row index minus one. */
  station(index: number): TurbomachineStation {
    const row = this.words(this.flowState);
    if (!Number.isSafeInteger(index) || index < 0 || index > this.rows.length)
      throw turbineFailure('Choose station zero for the inlet or a valid downstream station index.');
    const i = index * TURBOMACHINE_STATION_WORDS;
    return {
      pressure: row[i]!,
      temperature: row[i + 1]!,
      axialVelocity: row[i + 2]!,
      swirlVelocity: row[i + 3]!,
      density: row[i + 4]!,
      totalPressure: row[i + 5]!,
      totalTemperature: row[i + 6]!,
      relativeMach: row[i + 7]!,
    };
  }

  /** Read the currently accepted shaft load and cumulative exchange. */
  shaft(): TurbomachineShaft {
    const row = this.words(this.shaftState);
    return {
      speed: row[0]!,
      massFlow: row[1]!,
      torque: row[2]!,
      power: row[3]!,
      joules: row[4]!,
      angularImpulse: row[5]!,
    };
  }

  exportPorts(tick: number): readonly Port[] {
    if (!this.host) throw turbineFailure('Add the machine to a PhysicsWorld before publishing its accepted stations.');
    const cell: Cell = this.host.cell;
    return [
      { field: this.flowField.name, region: this.flowState, tick, cell },
      { field: this.shaftField.name, region: this.shaftState, tick, cell },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    return [this.flowState, this.shaftState];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
