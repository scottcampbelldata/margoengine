/// <reference lib="esnext.disposable" preserve="true" />
import { MargoError } from '@margoengine/math/errors';
import type {
  FieldDescriptor,
  Port,
  Region,
  Solver,
  SolverDescription,
  SolverHost,
  StepContext,
} from '@margoengine/physics/world';
import {
  Eruption,
  type EruptionColumn,
  type EruptionOptions,
  type PlumeCloudTarget,
  type UmbrellaCloud,
  validateEruption,
} from './eruption.js';

const RATE = 60;
const STEP = 1 / RATE;
const LAYOUT = 1;
const WORD = Float64Array.BYTES_PER_ELEMENT;
const SUMMARY_WORDS = 8;

/** Inputs captured when a volcanic column joins a physics world. */
export interface EruptionSolverParams {
  /** Source model. Its current film time and authoring options are captured at add time. */
  readonly eruption: Eruption;
  /** Eruption seconds per world second, from 0 to 100. Defaults to the source model's time scale, or 1. */
  readonly timeScale?: number;
}

/** Accepted eruption quantities at the last completed world tick, or at initialization. */
export interface EruptionReading {
  /** Current film time in seconds. */
  readonly time: number;
  /** Vent mass rate in kg/s. */
  readonly massRate: number;
  /** Total mass passed through the vent since the authored start, in kg. */
  readonly eruptedMass: number;
  /** Visible column top above the vent, in metres. */
  readonly top: number;
  /** Steady column top at this mass rate, in metres above the vent. */
  readonly steadyTop: number;
  /** Steady neutral-buoyancy point in metres above the vent, or null for a collapsed or inactive column. */
  readonly neutral: number | null;
  /** Whether the dense column runs out of upward momentum before attaining buoyancy. */
  readonly collapse: boolean;
  /** Current umbrella radius in metres, or zero before it spreads. */
  readonly umbrellaRadius: number;
}

interface State {
  readonly host: SolverHost;
  readonly model: Eruption;
  readonly start: number;
  readonly timeScale: number;
  readonly clock: Region;
  readonly summary: Region;
}

function eruptionError(message: string, code: 'state' | 'disposed' = 'state'): MargoError {
  return new MargoError(code, message + ' See https://margoengine.com/errors#weather-eruption');
}

function captureOptions(options: EruptionOptions): EruptionOptions {
  validateEruption(options);
  const { vent, color, umbrellaColor, weather, ...scalars } = options;
  const wind = weather?.state;
  if (
    weather &&
    ((!Number.isFinite(wind?.wind) && options.wind === undefined) ||
      (wind && (wind.wind < 0 || wind.wind > 60) && options.wind === undefined) ||
      (!Number.isFinite(wind?.windDirection) && options.windDirection === undefined))
  )
    throw eruptionError(
      'Supply a finite weather wind between 0 and 60 m/s and a finite angle in radians, or set explicit wind options.',
    );
  const copy = (value: readonly [number, number, number] | undefined) =>
    value === undefined ? undefined : Object.freeze([...value] as [number, number, number]);
  return Object.freeze({
    ...scalars,
    vent: copy(vent),
    color: copy(color),
    umbrellaColor: copy(umbrellaColor),
    weather: wind && Object.freeze({ state: Object.freeze({ wind: wind.wind, windDirection: wind.windDirection }) }),
  });
}

function view(host: SolverHost, region: Region): Float64Array {
  return new Float64Array(host.memory.buffer, region.byteOffset, region.byteLength / WORD);
}

function measure(model: Eruption, time: number): number[] {
  if (model.time !== time) model.seek(time);
  const column = model.column();
  const radius = time > (model.options.start ?? 0) ? (model.umbrella()?.radius ?? 0) : 0;
  const neutral = column.neutral ?? -1;
  const summary = [
    time,
    column.massRate,
    model.erupted(),
    column.top,
    column.steadyTop,
    neutral,
    Number(column.collapse),
    radius,
  ];
  if (!summary.every(Number.isFinite) || summary.some((value, index) => value < 0 && !(index === 5 && value === -1)))
    throw eruptionError('Eruption state is outside its numeric range. Use a supported vent, wind and time scale.');
  return summary;
}

/**
 * Runs the integral eruption and umbrella model on the world's fixed 60 Hz clock.
 * The world snapshots the accepted clock and physical summary. The profile and rendered clouds are derived from that state.
 */
export class EruptionSolver implements Solver<EruptionSolverParams> {
  /** Layout 1 is eight f64 words in EruptionReading order, using -1 for an absent neutral level and 0 or 1 for collapse. */
  readonly summaryField: FieldDescriptor;

  private state?: State;
  private disposed = false;

  /** Create a solver with a unique world ID, default `eruption`. */
  constructor(private readonly id = 'eruption') {
    if (typeof id !== 'string' || !id.trim()) throw eruptionError('Give the eruption solver a nonempty world ID.');
    this.summaryField = Object.freeze({
      name: id + ':summary',
      kind: 'scalarSeries',
      quantity: 'eruption',
      unit: 's, kg/s, kg, m, m, m, 1, m',
      centring: 'cell',
    });
  }

  /** Declare the accepted summary and fixed dyadic rate. */
  describe(): SolverDescription {
    return {
      id: this.id,
      fields: [{ field: this.summaryField, access: 'write' }],
      rate: 0,
      stableRate: () => 0,
      timeScale: () => this.state?.timeScale ?? 1,
    };
  }

  /** Capture authored inputs and allocate accepted state in world memory. */
  init(host: SolverHost, params: EruptionSolverParams): void {
    if (this.disposed)
      throw eruptionError('The eruption solver was disposed. Create a new solver for this world.', 'disposed');
    if (this.state)
      throw eruptionError('The eruption solver is already initialized. Create a separate instance for each world.');
    if (!(params?.eruption instanceof Eruption))
      throw eruptionError('Supply an Eruption model when adding the eruption solver to the world.');

    const source = params.eruption;
    const timeScale = params.timeScale ?? source.options.timeScale ?? 1;
    const start = source.time;
    if (!Number.isFinite(timeScale) || timeScale < 0 || timeScale > 100)
      throw eruptionError('Set the eruption time scale to a finite number from 0 to 100.');
    if (!(start >= 0) || !Number.isFinite(start) || (timeScale > 0 && start + timeScale / RATE === start))
      throw eruptionError('Seek the source eruption to a film time that can advance by a world tick before adding it.');

    const model = source.fork(captureOptions(source.options));
    const initial = measure(model, start);
    const clock = host.allocate('clock', WORD, 'f64', LAYOUT);
    const summary = host.allocate('summary', SUMMARY_WORDS * WORD, 'f64', LAYOUT);
    view(host, summary).set(initial);
    this.state = { host, model, start, timeScale, clock, summary };
  }

  /** Advance one world tick and publish only a complete, finite reading. */
  step(_context: StepContext, dt: number): void {
    const { host, start, timeScale, clock, summary, model } = this.requireState();
    const steps = view(host, clock)[0]! + 1;
    if (dt !== STEP || !Number.isSafeInteger(steps) || steps < 1)
      throw eruptionError('Advance the eruption on its fixed 60 Hz world clock with a valid tick count.');
    const acceptedTime = view(host, summary)[0]!;
    const time = start + (steps * timeScale) / RATE;
    if (!Number.isFinite(time) || (timeScale > 0 && time <= acceptedTime))
      throw eruptionError(
        'The eruption film time can no longer advance. Rebase the authored film time before continuing.',
      );

    if (time !== acceptedTime) {
      const output = measure(model, time);
      view(host, summary).set(output);
    }
    view(host, clock)[0] = steps;
  }

  /** The authored wind for this tier is captured from the model when it joins the world. */
  importPorts(): void {}

  /** Publish the accepted summary in the solver's current origin cell. */
  exportPorts(tick: number): readonly Port[] {
    const { host, summary } = this.requireState();
    return [{ field: this.summaryField.name, region: summary, tick, cell: host.cell }];
  }

  /** The world's snapshot owns the tick count and accepted column summary. */
  stateRegions(): readonly Region[] {
    const { clock, summary } = this.requireState();
    return [clock, summary];
  }

  /** The profile and clouds have no independent history to snapshot. */
  extraState(): readonly Region[] {
    return [];
  }

  /** Copy the last accepted physical summary. Restore using the same authored source and time scale. */
  reading(): EruptionReading {
    const { host, summary } = this.requireState();
    const values = view(host, summary);
    return {
      time: values[0]!,
      massRate: values[1]!,
      eruptedMass: values[2]!,
      top: values[3]!,
      steadyTop: values[4]!,
      neutral: values[5] === -1 ? null : values[5]!,
      collapse: values[6] === 1,
      umbrellaRadius: values[7]!,
    };
  }

  /** Reconstruct the accepted plume's axis in metres relative to the solver's origin cell. */
  column(): EruptionColumn {
    return this.acceptedModel().column();
  }

  /** Reconstruct the accepted umbrella in metres relative to the solver's origin cell. */
  umbrella(): UmbrellaCloud | null {
    const { model } = this.requireState();
    return this.reading().time > (model.options.start ?? 0) ? this.acceptedModel().umbrella() : null;
  }

  /** Draw the accepted plume into the supplied cloud renderer in the solver's local coordinates. */
  drawPlume(clouds: PlumeCloudTarget, segments?: number, puffs?: number): void {
    this.acceptedModel().drawPlume(clouds, segments, puffs);
  }

  /** Remove the clouds last drawn by this solver. */
  clearPlume(): void {
    this.state?.model.clearPlume();
  }

  /** Release the derived plume after removing the solver from its world. */
  dispose(): void {
    this.state?.model.dispose();
    this.state = undefined;
    this.disposed = true;
  }

  /** Release the derived plume after removing the solver from its world. */
  [Symbol.dispose](): void {
    this.dispose();
  }

  private acceptedModel(): Eruption {
    const { host, model, summary } = this.requireState();
    const time = view(host, summary)[0]!;
    if (model.time !== time) model.seek(time);
    return model;
  }

  private requireState(): State {
    if (this.disposed)
      throw eruptionError('The eruption solver was disposed. Add a new solver to the world.', 'disposed');
    if (!this.state) throw eruptionError('Add the eruption solver to a physics world before reading it.');
    return this.state;
  }
}
