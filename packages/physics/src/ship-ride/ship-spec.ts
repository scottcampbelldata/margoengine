// The ship spec file (`margo-ship-spec`, version 1): one library ship's physical spec as data, every value carrying where
// it comes from (the rail spec's value rule, `../spec-value.ts`), read into the ShipRide options her model rides with.
// Fail closed (AGENTS.md, "Every mandatory gate fails closed"): a value with no source kind, an unknown source, an
// assumption without its reasoning, a wrong unit, a needed value that is absent, values that disagree with each other,
// or a model whose hull disagrees with them refuses the ship, naming the value. Nothing is ever defaulted.
// Format: docs/vehicle-library.md, "Ships and fleets".

import { MargoError } from '@margoengine/math/errors';
import { checkSpecValue, type SpecKind, type SpecValue } from '../spec-value.js';
import { empiricalModel, type EmpiricalRange } from '../ship/empirical.js';
import type { ManoeuvringModel } from '../ship/mmg.js';
import { readHull, type HullReadOptions, type RideModel } from './offsets.js';

/** Where a ship spec value comes from (as a rail spec's): `measured`, `geometry`, `typical` or `assumed`. */
export type ShipSpecKind = SpecKind;
/** One value: its number, unit and kind, and a `source` id, or `from` ids with the `derived` working; `assumed` gives its reasoning. */
export type ShipSpecValue = SpecValue;

export interface ShipSpecSource {
  readonly title: string;
  readonly publisher?: string;
  readonly url?: string;
  readonly read?: string;
}

export interface ShipSpecFile {
  readonly format: 'margo-ship-spec';
  readonly version: 1;
  /** The ship's name, or her class's. */
  readonly ship?: string;
  readonly fictional?: boolean;
  readonly statement?: string;
  readonly sources: Readonly<Record<string, ShipSpecSource>>;
  readonly values: Readonly<Record<string, ShipSpecValue>>;
  /** Values no source gives yet, by name; the ship is refused while a needed one is listed. */
  readonly missing?: readonly string[];
}

/**
 * The values every ship needs, with their units: `length` between perpendiculars, moulded `beam`, design `draught` and
 * `depth` to the main deck, `block` coefficient at that draught, `displacement` in tonnes in water of `waterDensity`,
 * `metacentricHeight` GM corrected for free surface, the propeller's diameter, the rudder's area and span, and the
 * `serviceSpeed` she rides at and `topSpeed` she may be ordered, in knots.
 */
export const SHIP_SPEC_VALUES: Readonly<Record<string, string>> = Object.freeze({
  length: 'm',
  beam: 'm',
  draught: 'm',
  depth: 'm',
  block: '',
  displacement: 't',
  waterDensity: 'kg/m^3',
  metacentricHeight: 'm',
  propellerDiameter: 'm',
  rudderArea: 'm^2',
  rudderSpan: 'm',
  serviceSpeed: 'kn',
  topSpeed: 'kn',
});

/** Values a ship may give: her centre of gravity forward of midship, and her radii of gyration in roll, pitch and yaw. */
export const SHIP_SPEC_OPTIONAL: Readonly<Record<string, string>> = Object.freeze({
  centre: 'm',
  gyrationRoll: 'm',
  gyrationPitch: 'm',
  gyrationYaw: 'm',
});

/** The international knot, m/s (1852 m an hour). */
export const KNOT = 1852 / 3600; // float division: a unit's definition

/**
 * The least initial metacentric height, m, of a ship 24 m long or more: the 2008 IS Code's general criterion (IMO
 * resolution MSC.267(85), Part A, 2.2.4, "shall not be less than 0.15 m", for cargo and passenger ships of 24 m and
 * over; 2.1.2 has it corrected for free surface). A spec below it is refused as not stable upright; a shorter one needs
 * only a positive GM.
 */
export const SHIP_LEAST_GM = 0.15;

/** How far a model's hull may be from her spec before she is refused: displaced mass and beam, as fractions. */
export const SHIP_MODEL_TOLERANCE = Object.freeze({ displacement: 0.05, beam: 0.02 });

/** A ship spec refusal: a `state` MargoError naming the field. */
export type ShipSpecError = MargoError & { readonly field: string };

/** A read ship spec: her particulars in SI units, her manoeuvring model, and the ShipRide options for her model. */
export interface ShipSpec {
  readonly file: ShipSpecFile;
  /** Values of kind `typical` and of kind `assumed`, to be upgraded. */
  readonly typical: number;
  readonly assumed: number;
  readonly length: number;
  readonly beam: number;
  readonly draught: number;
  readonly depth: number;
  readonly block: number;
  /** Displacement, t, and the water it floats in, kg/m^3. */
  readonly displacement: number;
  readonly waterDensity: number;
  readonly metacentricHeight: number;
  /** Speeds, m/s. */
  readonly serviceSpeed: number;
  readonly topSpeed: number;
  readonly gyration: { readonly roll?: number; readonly pitch?: number; readonly yaw?: number };
  /** Her MMG model from her dimensions, propeller and rudder (`empiricalModel`); `range` says where she lies against its hulls. */
  readonly manoeuvring: ManoeuvringModel & { readonly range: EmpiricalRange };
  /**
   * The ShipRide options her spec sets, for `model` (her loaded hull): spread them into a ship's options with her
   * `position` (and heading, route, schedule, damage). Her hull is read from the model first and held to the spec.
   * @throws ShipSpecError when the model's hull disagrees with the spec (displaced mass, beam or length).
   */
  rideOptions(model: RideModel, read?: Omit<HullReadOptions, 'draft' | 'depth'>): ShipSpecRide;
}

/** The ShipRide ship options a spec sets. */
export interface ShipSpecRide extends Omit<HullReadOptions, 'draft' | 'depth'> {
  readonly model: RideModel;
  readonly draft: number;
  readonly depth: number;
  readonly speed: number;
  readonly metacentricHeight: number;
  readonly gyration: { readonly roll?: number; readonly pitch?: number; readonly yaw?: number };
  readonly manoeuvring: ManoeuvringModel;
}

const refuse = (ship: string, field: string, problem: string): ShipSpecError =>
  Object.assign(new MargoError('state', `Ship spec ${ship ? `"${ship}" ` : ''}value "${field}": ${problem}`), {
    field,
  });

/**
 * Reads a `margo-ship-spec` file (version 1). Every value must carry a kind and a source the file's `sources` lists,
 * every needed value must be there in its unit, the block coefficient in (0.3, 1), and they must agree: displacement with the block coefficient's
 * volume (within 3 percent), the draught under the depth, a positive GM (and at least {@link SHIP_LEAST_GM} at 24 m or
 * more), the propeller under the waterline, and the service speed no more than the top speed.
 * @throws ShipSpecError naming the first value that does not.
 */
export function readShipSpec(json: unknown): ShipSpec {
  const file = json as ShipSpecFile;
  if (file?.format !== 'margo-ship-spec')
    throw new MargoError('state', 'Give readShipSpec a margo-ship-spec file (its "format" is "margo-ship-spec").');
  if (file.version !== 1)
    throw new MargoError('state', `Ship spec version ${String(file.version)} is not read; write version 1.`);
  if (!file.sources || typeof file.sources !== 'object')
    throw new MargoError('state', 'Give the ship spec file its "sources".');
  if (!file.values || typeof file.values !== 'object')
    throw new MargoError('state', 'Give the ship spec file its "values".');
  const ship = typeof file.ship === 'string' ? file.ship : '';
  const no = (field: string, problem: string) => refuse(ship, field, problem);
  const count = { measured: 0, geometry: 0, typical: 0, assumed: 0 };
  for (const [field, v] of Object.entries(file.values))
    count[checkSpecValue(file.sources, v, (p) => no(field, p)).kind]++;
  const missing = new Set((file.missing ?? []).map((m) => String(m).split(/[\s(]/)[0]));
  const num = (field: string, unit: string, needed: boolean): number | undefined => {
    const v = file.values[field];
    if (v === undefined) {
      if (!needed) return undefined;
      throw no(field, missing.has(field) ? 'listed as missing: no source gives it yet.' : 'absent; every needed value is given, never defaulted.');
    }
    if (v.unit !== unit) throw no(field, `unit "${v.unit}", expected "${unit}".`);
    if (typeof v.value !== 'number' || !Number.isFinite(v.value)) throw no(field, 'give a finite number.');
    return v.value;
  };
  const need = (field: string) => num(field, SHIP_SPEC_VALUES[field]!, true)!;
  const may = (field: string) => num(field, SHIP_SPEC_OPTIONAL[field]!, false);
  const [L, B, T, D, Cb, displacement, rho, GM, Dp, area, span] = [
    'length',
    'beam',
    'draught',
    'depth',
    'block',
    'displacement',
    'waterDensity',
    'metacentricHeight',
    'propellerDiameter',
    'rudderArea',
    'rudderSpan',
  ].map(need) as number[];
  for (const [field, v] of Object.entries({ length: L, beam: B, draught: T, depth: D, displacement, waterDensity: rho, propellerDiameter: Dp, rudderArea: area, rudderSpan: span }))
    if (!(v! > 0)) throw no(field, 'must be above 0.');
  // empiricalModel's regressions hold from C_B 0.3 to under 1 (a box has none: no hull ends to turn).
  if (!(Cb! > 0.3 && Cb! < 1)) throw no('block', `${Cb} is outside the (0.3, 1) her manoeuvring model is made for.`);
  if (!(T! < D!)) throw no('draught', `${T} m is not under the depth of ${D} m; she would float with her deck under.`);
  // Displacement is the water her underwater volume displaces: rho C_B L B T (the block coefficient's definition).
  const volumeMass = (rho! * Cb! * L! * B! * T!) / 1000; // float division: kg to t
  if (Math.abs(displacement! - volumeMass) > 0.03 * displacement!)
    throw no('displacement', `${displacement} t, but C_B L B T in ${rho} kg/m^3 water is ${volumeMass.toFixed(1)} t; check the block coefficient, dimensions and displacement.`);
  if (!(GM! > 0)) throw no('metacentricHeight', 'GM must be above 0 m; she would not float upright.');
  if (L! >= 24 && GM! < SHIP_LEAST_GM)
    throw no('metacentricHeight', `${GM} m is under the ${SHIP_LEAST_GM} m the 2008 IS Code (Part A, 2.2.4) asks of a ship 24 m or more.`);
  if (!(Dp! < T!)) throw no('propellerDiameter', `${Dp} m is not under the draught of ${T} m; her propeller would break the surface.`);
  const service = need('serviceSpeed') * KNOT,
    top = need('topSpeed') * KNOT;
  if (!(service > 0)) throw no('serviceSpeed', 'must be above 0 kn.');
  if (!(top >= service)) throw no('topSpeed', 'must be at least the service speed.');
  const gyration: { roll?: number; pitch?: number; yaw?: number } = {};
  for (const [axis, field] of [['roll', 'gyrationRoll'], ['pitch', 'gyrationPitch'], ['yaw', 'gyrationYaw']] as const) {
    const k = may(field);
    if (k === undefined) continue;
    if (!(k > 0)) throw no(field, 'must be above 0 m.');
    gyration[axis] = k;
  }
  const centre = may('centre');
  const manoeuvring = empiricalModel({
    length: L!,
    beam: B!,
    draught: T!,
    block: Cb!,
    ...(centre === undefined ? {} : { centre }),
    propeller: { diameter: Dp! },
    rudder: { area: area!, span: span! },
    speed: service,
    density: rho!,
  });
  const spec: ShipSpec = Object.freeze({
    file,
    typical: count.typical,
    assumed: count.assumed,
    length: L!,
    beam: B!,
    draught: T!,
    depth: D!,
    block: Cb!,
    displacement: displacement!,
    waterDensity: rho!,
    metacentricHeight: GM!,
    serviceSpeed: service,
    topSpeed: top,
    gyration: Object.freeze(gyration),
    manoeuvring,
    rideOptions(model: RideModel, read: Omit<HullReadOptions, 'draft' | 'depth'> = {}): ShipSpecRide {
      const hull = readHull(model, { ...read, draft: T!, depth: D! }),
        mass = (hull.hydrostatics.volume * rho!) / 1000; // float division: kg to t
      if (Math.abs(mass - displacement!) > SHIP_MODEL_TOLERANCE.displacement * displacement!)
        throw no('displacement', `the model's hull displaces ${mass.toFixed(1)} t at the ${T} m draught, not the spec's ${displacement} t; the model and the spec are not the same ship.`);
      if (Math.abs(hull.beam - B!) > SHIP_MODEL_TOLERANCE.beam * B!)
        throw no('beam', `the model's hull is ${hull.beam.toFixed(2)} m wide, not the spec's ${B} m.`);
      if (hull.length < L! * 0.98)
        throw no('length', `the model's hull is ${hull.length.toFixed(2)} m long overall, shorter than the spec's ${L} m between perpendiculars.`);
      return Object.freeze({
        ...read,
        model,
        draft: T!,
        depth: D!,
        speed: service,
        metacentricHeight: GM!,
        gyration: spec.gyration,
        manoeuvring,
      });
    },
  });
  return spec;
}
