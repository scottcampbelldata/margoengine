// The rail spec file (`margo-rail-spec`, version 2): a library vehicle's physical spec as data, every value carrying
// where it comes from, read into the RailCarSpec the solver runs. Fail closed (AGENTS.md, "Every mandatory gate fails
// closed"): a value with no source kind, an unknown source, an assumption without its reasoning, a wrong unit, a value
// the solver needs that is absent, or values that break a consistency check (mass sum, axle load, body bounce
// frequency) refuse the vehicle by name. Nothing is ever defaulted. Format: docs/vehicle-library.md.
import { MargoError } from '@margoengine/math/errors';
import { RAIL_GAUGES, type RailCarSpec, type RailGauge } from './car.js';

/**
 * Where a spec value comes from, in order of preference (coordinator decisions, 2026-12-05): `measured` a published
 * figure for the real class; `geometry` read from the asset itself (for a fictional vehicle geometry follows the model,
 * not the real class); `typical` a cited handbook, standard or benchmark value for that vehicle type; `assumed` a
 * reasoned assumption where no source is found (Scott: "Trains need to run"), carrying its reasoning in `assumed` and
 * checked for consistency with the other values. Typical and assumed values are counted, to be upgraded.
 */
export type RailSpecKind = 'measured' | 'geometry' | 'typical' | 'assumed';
const KINDS: readonly RailSpecKind[] = ['measured', 'geometry', 'typical', 'assumed'];

/**
 * One value: its number (or numbers), unit and kind, and a `source` id, or `from` ids with the `derived` working; an
 * `assumed` value gives its reasoning (what it is scaled or derived from) in `assumed`, sources optional.
 */
export interface RailSpecValue {
  readonly value: number | string | readonly number[];
  readonly unit: string;
  readonly kind: RailSpecKind;
  readonly source?: string;
  readonly from?: readonly string[];
  readonly derived?: string;
  readonly assumed?: string;
  readonly note?: string;
}

export interface RailSpecSource {
  readonly title: string;
  readonly publisher?: string;
  readonly url?: string;
  readonly read?: string;
}

export interface RailSpecVehicle {
  readonly modelledOn?: string;
  readonly values: Readonly<Record<string, RailSpecValue>>;
  /** Values no source gives yet, by name (an explanation may follow the name). The vehicle is refused if one is needed. */
  readonly missing?: readonly string[];
}

export interface RailSpecFile {
  readonly format: 'margo-rail-spec';
  readonly version: 2;
  readonly railway?: string;
  readonly fictional?: boolean;
  readonly statement?: string;
  readonly gauge: RailSpecValue;
  readonly sources: Readonly<Record<string, RailSpecSource>>;
  readonly vehicles: Readonly<Record<string, RailSpecVehicle>>;
}

/**
 * The values a vehicle needs, with their units. Masses are per body (`bogieMass` each bogie frame with what rides on
 * it, `axleMass` each wheelset); `bogiePivots` each bogie pivot from the carbody centre, + forward; every bogie has two
 * axles `bogieWheelbase` apart; torques are per axle at the wheel (`driveTorque` 0 for an unpowered vehicle); primary
 * stiffness and damping per axle, secondary per bogie (as RailCarSpec).
 */
export const RAIL_SPEC_VALUES: Readonly<Record<string, string>> = Object.freeze({
  sprungMass: 'kg',
  bogieMass: 'kg',
  axleMass: 'kg',
  centreHeight: 'm',
  bogiePivots: 'm',
  bogieWheelbase: 'm',
  wheelRadius: 'm',
  driveTorque: 'N m',
  brakeTorque: 'N m',
  conicity: '',
  primaryStiffness: 'N/m',
  primaryDamping: 'N s/m',
  secondaryStiffness: 'N/m',
  secondaryDamping: 'N s/m',
});

/** A rail spec refusal: a `state` MargoError naming the vehicle and field (`vehicle` '' for the file's gauge). */
export type RailSpecError = MargoError & { readonly vehicle: string; readonly field: string };

const refuse = (vehicle: string, field: string, problem: string): RailSpecError =>
  Object.assign(
    new MargoError('state', `Rail spec ${vehicle ? `vehicle "${vehicle}"` : 'file'} value "${field}": ${problem}`),
    {
      vehicle,
      field,
    },
  );

/** A read spec file: its vehicles, how many values are only `typical`, and each vehicle's RailCarSpec. */
export interface RailSpec {
  readonly file: RailSpecFile;
  readonly vehicles: readonly string[];
  /** Values of kind `typical`, all vehicles and the gauge; certification reports it so they can be upgraded. */
  readonly typical: number;
  /** Values of kind `assumed`, likewise. */
  readonly assumed: number;
  /** `vehicle`'s RailCarSpec without its track and distance. @throws RailSpecError for a needed value missing. */
  car(vehicle: string): Omit<RailCarSpec, 'track' | 'distance'>;
}

function checkValue(file: RailSpecFile, vehicle: string, field: string, v: RailSpecValue | undefined): RailSpecValue {
  if (!v || typeof v !== 'object') throw refuse(vehicle, field, 'give it as { value, unit, kind, source }.');
  if (!KINDS.includes(v.kind))
    throw refuse(
      vehicle,
      field,
      `no source kind; give "kind" as ${KINDS.join(', ')} (a value with none is never used).`,
    );
  if (v.kind === 'assumed' && !(typeof v.assumed === 'string' && v.assumed.trim()))
    throw refuse(
      vehicle,
      field,
      'an assumed value needs its reasoning in "assumed" (what it is scaled or derived from).',
    );
  const ids = v.source !== undefined ? [v.source] : (v.from ?? (v.kind === 'assumed' ? [] : undefined));
  if (!Array.isArray(ids) || (!ids.length && v.kind !== 'assumed'))
    throw refuse(vehicle, field, 'no source; name a "source" id, or "from" ids with the "derived" working.');
  if (v.source === undefined && v.kind !== 'assumed' && !(typeof v.derived === 'string' && v.derived))
    throw refuse(vehicle, field, 'a value "from" sources needs its "derived" working.');
  for (const id of ids)
    if (typeof id !== 'string' || !Object.hasOwn(file.sources, id))
      throw refuse(vehicle, field, `source "${String(id)}" is not in the file's sources.`);
  if (typeof v.unit !== 'string') throw refuse(vehicle, field, 'give its unit ("" for none).');
  return v;
}

const finite = (x: unknown) => typeof x === 'number' && Number.isFinite(x);

/**
 * Reads a `margo-rail-spec` file (version 2). Every value of every vehicle, and the gauge, must carry a kind and a
 * source that the file's `sources` lists.
 * @throws RailSpecError naming the vehicle and field of the first value that does not.
 */
export function readRailSpec(json: unknown): RailSpec {
  const file = json as RailSpecFile;
  if (file?.format !== 'margo-rail-spec')
    throw new MargoError('state', 'Give readRailSpec a margo-rail-spec file (its "format" is "margo-rail-spec").');
  if (file.version !== 2)
    throw new MargoError('state', `Rail spec version ${String(file.version)} is not read; write version 2.`);
  if (!file.sources || typeof file.sources !== 'object')
    throw new MargoError('state', 'Give the rail spec file its "sources".');
  if (!file.vehicles || typeof file.vehicles !== 'object' || !Object.keys(file.vehicles).length)
    throw new MargoError('state', 'Give the rail spec file one or more "vehicles".');
  const gauge = checkValue(file, '', 'gauge', file.gauge);
  if (
    !(typeof gauge.value === 'string'
      ? Object.hasOwn(RAIL_GAUGES, gauge.value)
      : finite(gauge.value) && (gauge.value as number) > 0)
  )
    throw refuse(
      '',
      'gauge',
      `give a named gauge (${Object.keys(RAIL_GAUGES).join(', ')}) or metres between the wheel contact centres.`,
    );
  const count = { measured: 0, geometry: 0, typical: 0, assumed: 0 };
  count[gauge.kind]++;
  for (const [name, vehicle] of Object.entries(file.vehicles)) {
    if (!vehicle?.values || typeof vehicle.values !== 'object')
      throw refuse(name, 'values', 'give the vehicle its "values".');
    for (const [field, v] of Object.entries(vehicle.values)) count[checkValue(file, name, field, v).kind]++;
  }
  return {
    file,
    vehicles: Object.keys(file.vehicles),
    typical: count.typical,
    assumed: count.assumed,
    car: (vehicle) => carSpec(file, vehicle),
  };
}

function carSpec(file: RailSpecFile, vehicle: string): Omit<RailCarSpec, 'track' | 'distance'> {
  const entry = Object.hasOwn(file.vehicles, vehicle) ? file.vehicles[vehicle] : undefined;
  if (!entry) throw refuse(vehicle, '', `no such vehicle; the file has ${Object.keys(file.vehicles).join(', ')}.`);
  const missing = new Set((entry.missing ?? []).map((m) => String(m).split(/[\s(]/)[0]));
  const get = (field: string): number | readonly number[] => {
    const v = entry.values[field];
    if (v === undefined)
      throw refuse(
        vehicle,
        field,
        missing.has(field)
          ? 'listed as missing: no source gives it yet.'
          : 'absent; every needed value is given, never defaulted.',
      );
    if (v.unit !== RAIL_SPEC_VALUES[field])
      throw refuse(vehicle, field, `unit "${v.unit}", expected "${RAIL_SPEC_VALUES[field]}".`);
    const ok =
      field === 'bogiePivots'
        ? Array.isArray(v.value) && v.value.length >= 2 && v.value.every(finite)
        : finite(v.value);
    if (!ok)
      throw refuse(
        vehicle,
        field,
        field === 'bogiePivots' ? 'give two or more pivot positions, m.' : 'give a finite number.',
      );
    return v.value as number | readonly number[];
  };
  const num = (field: string) => get(field) as number;
  const half = num('bogieWheelbase') / 2; // float division: axles either side of the pivot
  const axle = {
    wheelRadius: num('wheelRadius'),
    mass: num('axleMass'),
    driveTorque: num('driveTorque'),
    brakeTorque: num('brakeTorque'),
  };
  const bogieMass = num('bogieMass');
  const pivots = get('bogiePivots') as readonly number[];
  consistent(
    entry,
    vehicle,
    num('sprungMass'),
    bogieMass,
    axle.mass,
    pivots.length,
    num('primaryStiffness'),
    num('secondaryStiffness'),
  );
  return {
    mass: num('sprungMass'),
    gauge: file.gauge.value as number | RailGauge,
    centreHeight: num('centreHeight'),
    bogies: pivots.map((at) => ({
      at,
      mass: bogieMass,
      axles: [half, -half].map((a) => ({ at: a, ...axle })),
    })),
    conicity: num('conicity'),
    primaryStiffness: num('primaryStiffness'),
    primaryDamping: num('primaryDamping'),
    secondaryStiffness: num('secondaryStiffness'),
    secondaryDamping: num('secondaryDamping'),
  };
}

/**
 * The carbody bounce frequency a rail vehicle's suspension may give, Hz. Passenger coaches are designed near 1 Hz (the
 * Manchester Benchmarks coach of {@link readRailSpec}'s sources gives 1.08 Hz: 32 t on 2 x 860 kN/m secondary in
 * series with 2 x 4,880 kN/m primary); locomotives run stiffer. Below 0.5 Hz a body sways into motion sickness, above
 * 4 Hz it rides on its springs like a wagon on its axleboxes (ISO 2631-1:1997 weights 0.5 to 80 Hz for comfort and
 * below 0.5 Hz for motion sickness). Outside this band an assumption is refused, not run.
 */
export const RAIL_BOUNCE_BAND: readonly [number, number] = Object.freeze([0.5, 4]) as readonly [number, number];

function consistent(
  entry: RailSpecVehicle,
  vehicle: string,
  sprung: number,
  bogieMass: number,
  axleMass: number,
  bogies: number,
  kp: number,
  ks: number,
) {
  const parts = sprung + bogies * (bogieMass + 2 * axleMass);
  for (const total of ['serviceMass', 'tareMass']) {
    const t = entry.values[total];
    if (t && typeof t.value === 'number' && Math.abs(parts - t.value) > 1e-3 * t.value)
      throw refuse(
        vehicle,
        'sprungMass',
        `body, bogies and wheelsets sum to ${parts} kg, not the ${total} of ${t.value} kg.`,
      );
  }
  const limit = entry.values.axleLoad;
  if (limit && typeof limit.value === 'number' && parts / (2 * bogies) > limit.value * 1.001)
    throw refuse(vehicle, 'axleLoad', `${parts / (2 * bogies)} kg on each axle is over the stated ${limit.value} kg.`); // float division: even shares
  // The body on each bogie's secondary in series with its two axles' primary: k = ks kp2 / (ks + kp2), kp2 = 2 kp.
  const k = (bogies * ks * 2 * kp) / (ks + 2 * kp); // float division: springs in series
  const f = Math.sqrt(k / sprung) / (2 * Math.PI); // float division: undamped natural frequency
  if (!(f >= RAIL_BOUNCE_BAND[0] && f <= RAIL_BOUNCE_BAND[1]))
    throw refuse(
      vehicle,
      'secondaryStiffness',
      `the body bounces at ${f.toFixed(2)} Hz, outside ${RAIL_BOUNCE_BAND.join(' to ')} Hz for a rail vehicle.`,
    );
}
