import { MargoError } from '@margoengine/math/errors';
import { cos, pow, sin } from '@margoengine/math/pinned';

const HALF_PI = 1.5707963267948966;
const F64_TOLERANCE = 16 * Number.EPSILON;

/** Static mean-line state in SI units, with positive axial velocity directed downstream. */
export interface AxialFlowState {
  readonly pressure: number;
  readonly temperature: number;
  readonly axialVelocity: number;
  readonly swirlVelocity: number;
}

/** One adiabatic rotor or stator at its representative radius. */
export interface AxialBladeRow {
  /** Axial exit annulus area, m². */
  readonly area: number;
  /** Representative radius, m, held through the row. */
  readonly radius: number;
  /** Signed relative discharge angle from the axis, radians. Include any turning deviation in this value. */
  readonly exitAngle: number;
  /** Row angular speed divided by shaft angular speed. Default 0 for a stator. */
  readonly speedRatio?: number;
  /** Outlet/inlet relative total pressure. Default 1 for a reversible row. */
  readonly relativePressureRetention?: number;
}

/** Calorically perfect gas. Defaults match dry air near room temperature. */
export interface TurbomachineGas {
  /** Specific gas constant, J/(kg K), default 287.05. */
  readonly constant?: number;
  /** Specific heat ratio, default 1.4. */
  readonly gamma?: number;
}

/** Accepted mean-line station, including absolute stagnation properties and blade-frame Mach. */
export interface TurbomachineStation extends AxialFlowState {
  readonly density: number;
  readonly totalPressure: number;
  readonly totalTemperature: number;
  readonly relativeMach: number;
}

export const turbineFailure = (fix: string): MargoError =>
  new MargoError('state', `${fix} See https://margoengine.com/errors#physics-turbomachinery`);

export interface Gas {
  readonly constant: number;
  readonly gamma: number;
  readonly delta: number;
  readonly heatCapacity: number;
  readonly inverseDelta: number;
  readonly pressureExponent: number;
}

export interface BladeRow {
  readonly area: number;
  readonly radius: number;
  readonly tangent: number;
  readonly axial: number;
  readonly speedRatio: number;
  readonly relativePressureRetention: number;
}

export function bindGas(options: TurbomachineGas): Gas {
  if (!options || typeof options !== 'object') throw turbineFailure('Supply ideal-gas properties as an object.');
  const { constant = 287.05, gamma = 1.4 } = options;
  const delta = gamma - 1;
  const heatCapacity = (gamma * constant) / delta;
  if (!(constant > 0 && Number.isFinite(constant) && delta > 0 && heatCapacity > 0 && Number.isFinite(heatCapacity)))
    throw turbineFailure('Use a finite positive gas constant and a representable heat ratio greater than one.');
  return { constant, gamma, delta, heatCapacity, inverseDelta: 1 / delta, pressureExponent: gamma / delta };
}

export function bindBladeRow(row: AxialBladeRow): BladeRow {
  if (!row || typeof row !== 'object') throw turbineFailure('Supply each axial blade row as a geometry object.');
  const { area, radius, exitAngle, speedRatio = 0, relativePressureRetention = 1 } = row;
  if (
    !(area > 0 && Number.isFinite(area) && radius > 0 && Number.isFinite(radius)) ||
    !(Math.abs(exitAngle) < HALF_PI && Number.isFinite(speedRatio)) ||
    !(relativePressureRetention > 0 && relativePressureRetention <= 1)
  )
    throw turbineFailure(
      'Use positive row area and radius, a finite speed ratio, a forward exit angle and pressure retention in (0, 1].',
    );
  return { area, radius, tangent: sin(exitAngle), axial: cos(exitAngle), speedRatio, relativePressureRetention };
}

export function checkFlow(flow: AxialFlowState): void {
  if (
    !flow ||
    ![flow.pressure, flow.temperature, flow.axialVelocity].every((value) => value > 0 && Number.isFinite(value)) ||
    !Number.isFinite(flow.swirlVelocity)
  )
    throw turbineFailure(
      'Supply finite positive static pressure, temperature and axial velocity, and finite signed swirl.',
    );
}

export function station(flow: AxialFlowState, gas: Gas, bladeSpeed = 0): TurbomachineStation {
  const { pressure, temperature, axialVelocity, swirlVelocity } = flow;
  const density = pressure / (gas.constant * temperature);
  const totalTemperature =
    temperature + (axialVelocity * axialVelocity + swirlVelocity * swirlVelocity) / (2 * gas.heatCapacity);
  const totalPressure = pressure * pow(totalTemperature / temperature, gas.pressureExponent);
  const spin = swirlVelocity - bladeSpeed;
  const relativeMach = Math.sqrt(
    (axialVelocity * axialVelocity + spin * spin) / (gas.gamma * gas.constant * temperature),
  );
  if (![density, totalTemperature, totalPressure, relativeMach].every((value) => value > 0 && Number.isFinite(value)))
    throw turbineFailure(
      'Reduce the flow speed or use gas properties that keep the static and stagnation state finite.',
    );
  return {
    pressure,
    temperature,
    axialVelocity,
    swirlVelocity,
    density,
    totalPressure,
    totalTemperature,
    relativeMach,
  };
}

function subsonicSpeed(target: number, delta: number, inverseDelta: number): number {
  if (target >= 1) return 1;
  // The density ratio varies from rho0/rho* at rest to 1 at choke. Bracket in units of
  // the target, keeping relative accuracy even when the throughflow is tiny.
  let low = target / pow(1 + delta / 2, inverseDelta);
  let high = target;
  for (let i = 0; i < 54; i++) {
    const speed = (low + high) / 2;
    if (speed === low || speed === high) break;
    const density = pow(1 + (delta / 2) * (1 - speed * speed), inverseDelta);
    if (speed * density >= target) high = speed;
    else low = speed;
  }
  return (low + high) / 2;
}

/**
 * Adiabatic, same-radius blade row. Relative stagnation enthalpy follows rothalpy conservation and
 * pressure retention sets entropy. Continuity takes the subsonic branch of the relative mass-flow function.
 * Dixon and Hall 2014, ch. 1 and 4. Veres 2009, NASA/TM-2009-215585.
 */
export function solveBladeRow(
  inlet: TurbomachineStation,
  row: BladeRow,
  gas: Gas,
  shaftSpeed: number,
  massFlow: number,
): { readonly outlet: TurbomachineStation; readonly torque: number } {
  const bladeSpeed = shaftSpeed * row.speedRatio * row.radius;
  const incomingSpin = inlet.swirlVelocity - bladeSpeed;
  const incomingSquare = inlet.axialVelocity * inlet.axialVelocity + incomingSpin * incomingSpin;
  if (!(incomingSquare <= gas.gamma * gas.constant * inlet.temperature * (1 + F64_TOLERANCE)))
    throw turbineFailure('Use a subsonic blade-frame inlet or a compressible shock-resolving model.');
  const relativeTotal = inlet.temperature + incomingSquare / (2 * gas.heatCapacity);
  const sonicTemperature = relativeTotal / (1 + gas.delta / 2);
  const sonicSpeed = Math.sqrt(gas.gamma * gas.constant * sonicTemperature);
  const sonicDensity =
    inlet.density * row.relativePressureRetention * pow(sonicTemperature / inlet.temperature, gas.inverseDelta);
  const sonicMass = sonicDensity * row.area * row.axial * sonicSpeed;
  const target = massFlow / sonicMass;
  if (!(target > 0 && target <= 1 + F64_TOLERANCE && Number.isFinite(sonicMass) && sonicMass > 0))
    throw turbineFailure(
      'Reduce inlet flow, increase the row area, or change its turning and pressure loss to avoid choke.',
    );
  const relativeFraction = subsonicSpeed(target, gas.delta, gas.inverseDelta);
  const ratio = 1 + (gas.delta / 2) * (1 - relativeFraction * relativeFraction);
  const temperature = sonicTemperature * ratio;
  const speed = sonicSpeed * relativeFraction;
  const density = sonicDensity * pow(ratio, gas.inverseDelta);
  const flow = {
    pressure: density * gas.constant * temperature,
    temperature,
    axialVelocity: row.axial * speed,
    swirlVelocity: bladeSpeed + row.tangent * speed,
  };
  checkFlow(flow);
  // Check the constitutive state independently of the continuity search, including extreme inputs that underflow.
  const continuity = density * row.area * flow.axialVelocity;
  const torque = massFlow * row.radius * (inlet.swirlVelocity - flow.swirlVelocity) * row.speedRatio;
  if (!Number.isFinite(torque) || Math.abs(continuity - massFlow) > 512 * Number.EPSILON * massFlow)
    throw turbineFailure(
      'Scale the blade row and volume flow so steady continuity and shaft torque remain representable.',
    );
  return { outlet: station(flow, gas, bladeSpeed), torque };
}
