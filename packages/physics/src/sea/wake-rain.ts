import type { HydrometeorSample, Precipitation, SeaSource } from '@margoengine/math/fields';
import { pow } from '@margoengine/math/pinned';
import type { WakeSourceGrid } from './submerged-wake.js';
import { rainFootprint, rainWater, wakeRainError, type WakeRainWater } from './wake-rain-energy.js';

export type { WakeRainWater } from './wake-rain-energy.js';

const PI = 3.141592653589793;
// ATMO-04 measures liquid-water equivalent using this density in kg/m³.
const rainDensity = 1000;
const millimetresPerHourToMetresPerSecond = 1 / 3_600_000;

/**
 * The wake grid rain falls on: cell counts in X and Z, cell length in metres and the lower corner in metres from
 * the origin cell.
 */
export interface WakeRainGrid {
  /** Wake dimensions, X then Z. */
  readonly cells: readonly [number, number];
  /** Length of one grid cell in metres. */
  readonly cellSize: number;
  /** Lower X and Z corners, metres from the wake's origin cell. */
  readonly origin: readonly [number, number];
}

/** Location and measured or supplied properties of one drop at impact. */
export interface WakeRainDrop {
  /** Horizontal coordinates in metres from the wake's origin cell. */
  readonly x: number;
  readonly z: number;
  /** Equivalent sphere diameter in metres. */
  readonly diameter: number;
  /** Downward impact speed in m/s. Use zero for deposition without a pressure impulse. */
  readonly fallSpeed: number;
  /** Drop density in kg/m³. Default 1000 for liquid rain. */
  readonly density?: number;
}

/** A supplied contact with water, in seconds and metres from the wake's origin cell. */
export interface WakeRainImpact {
  readonly time: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Options for rain wake sources: the precipitation, the ordered impacts, the grid, the wake step in seconds, the
 * origin cell and the metres per cell (default 4096).
 */
export interface WakeRainSourcesOptions {
  readonly precipitation: Precipitation;
  /** The contact times and positions, in their canonical order within each tick. */
  readonly impacts: readonly WakeRainImpact[];
  readonly grid: WakeRainGrid;
  /** Wake step duration in seconds. The callback receives the midpoint of a step of this duration. */
  readonly dt: number;
  /** Water properties used to bound the rain-ring energy. Defaults to fresh water. */
  readonly water?: WakeRainWater;
  /** Impact/wake origin cell. Defaults to the precipitation field's cell. */
  readonly cell?: Precipitation['cell'];
  /** Horizontal and vertical origin-cell length in metres. Default 4096. */
  readonly metresPerCell?: number;
}

function sourceGrid(grid: WakeRainGrid, dt: number): WakeSourceGrid {
  if (!Array.isArray(grid?.cells) || grid.cells.length !== 2 || !Array.isArray(grid.origin) || grid.origin.length !== 2)
    throw wakeRainError('Give rain the wake grid with two dimensions and an XZ origin.');
  const {
    cells: [nx, nz],
    cellSize: dx,
    origin: [x0, z0],
  } = grid;
  if (
    ![nx, nz].every((n) => Number.isInteger(n) && n >= 4 && n <= 4096) ||
    !(
      Number.isFinite(dx) &&
      dx > 0 &&
      Number.isFinite(x0) &&
      Number.isFinite(z0) &&
      Number.isFinite(x0 + nx * dx) &&
      Number.isFinite(z0 + nz * dx)
    ) ||
    !(Number.isFinite(dt) && dt > 0)
  )
    throw wakeRainError('Give rain the actual wake grid and a finite positive wake step in seconds.');
  return { nx, nz, dx, x0, z0 };
}

function dropSource(drop: WakeRainDrop, grid: WakeSourceGrid, dt: number, water: Required<WakeRainWater>): SeaSource {
  if (!drop || typeof drop !== 'object')
    throw wakeRainError('Give the rain impact as a drop with location, diameter and speed.');
  const { x, z, diameter, fallSpeed, density = rainDensity } = drop;
  if (![x, z, diameter, fallSpeed, density].every(Number.isFinite) || !(diameter > 0 && density > 0 && fallSpeed >= 0))
    throw wakeRainError('Give each rain drop a finite location, positive diameter and density, and downward speed.');
  const volume = (PI / 6) * diameter * diameter * diameter;
  const mass = density * volume;
  if (!(volume > 0 && Number.isFinite(volume) && mass > 0 && Number.isFinite(mass)))
    throw wakeRainError('Use a rain drop with positive, finite mass and volume.');
  const { area, radius } = rainFootprint(grid, x, z, diameter, volume, mass, fallSpeed, water);
  const timeArea = area * dt;
  const pressure = (mass * fallSpeed) / timeArea;
  if (!(timeArea > 0 && Number.isFinite(timeArea) && Number.isFinite(pressure)))
    throw wakeRainError('Use a wake spacing and duration with a finite, positive area–time and finite drop pressure.');
  return { x, z, radius, pressure, volume };
}

/**
 * Surface source for one rain impact. The resolved disk deposits the drop's volume
 * and its downward momentum. Its support widens as needed to bound linear wave
 * energy from quiescent water by the drop's kinetic, gravitational and surface energy.
 * Supply matching receiving-water properties and hold the returned pressure for one wake tick.
 * The linear source covers the radiated rings. See Le Méhauté (1988).
 */
export function wakeRainSource(
  drop: WakeRainDrop,
  grid: WakeRainGrid,
  dt: number,
  water: WakeRainWater = {},
): SeaSource {
  return dropSource(drop, sourceGrid(grid, dt), dt, rainWater(water));
}

/** A representative liquid drop preserving volume and kinetic energy per counted impact. Dry samples return undefined. */
export function wakeRainEquivalentDrop(
  x: number,
  z: number,
  { rate, impactRate, energyFlux }: Pick<HydrometeorSample, 'rate' | 'impactRate' | 'energyFlux'>,
): WakeRainDrop | undefined {
  if (![x, z, rate, impactRate, energyFlux].every(Number.isFinite) || rate < 0 || impactRate < 0 || energyFlux < 0)
    throw wakeRainError('Use finite rain location, liquid-water rate, impact count and energy flux.');
  if (rate === 0 && impactRate === 0 && energyFlux === 0) return undefined;
  if (!(rate > 0 && impactRate > 0))
    throw wakeRainError('Give rain with nonzero flux a positive liquid-water rate and impact count.');
  const volumeFlux = rate * millimetresPerHourToMetresPerSecond;
  const volume = volumeFlux / impactRate;
  const fallSpeed = Math.sqrt((2 * energyFlux) / (rainDensity * volumeFlux));
  const diameter = pow((6 * volume) / PI, 1 / 3);
  if (!(diameter > 0 && Number.isFinite(diameter) && Number.isFinite(fallSpeed)))
    throw wakeRainError('You must scale the rain flux and impact count to a finite representative drop.');
  return { x, z, diameter, fallSpeed, density: rainDensity };
}

/** A pure WakeParams.sources callback using supplied contacts and a live precipitation field. */
export function wakeRainSources({
  precipitation,
  impacts,
  grid,
  dt,
  water = {},
  cell = precipitation?.cell,
  metresPerCell = 4096,
}: WakeRainSourcesOptions): (midpoint: number) => readonly SeaSource[] {
  const shape = sourceGrid(grid, dt);
  const properties = rainWater(water);
  if (
    typeof precipitation?.sample !== 'function' ||
    ![cell, precipitation.cell].every(
      (origin) => Array.isArray(origin) && origin.length === 3 && origin.every(Number.isSafeInteger),
    ) ||
    !(Number.isFinite(metresPerCell) && metresPerCell > 0)
  )
    throw wakeRainError('You must supply a precipitation sampler, integer origin cells and a finite cell length.');
  const offset = cell.map((value, i) => (value - precipitation.cell[i]!) * metresPerCell);
  if (!offset.every(Number.isFinite))
    throw wakeRainError('Place the precipitation field within finite offsets of the wake cell.');
  if (!Array.isArray(impacts)) throw wakeRainError('Supply the rain contacts as an ordered array of impact rows.');
  const byTick = new Map<number, WakeRainImpact[]>();
  for (const impact of impacts) {
    if (!impact || typeof impact !== 'object')
      throw wakeRainError('Use rain contact rows with time and X, Y and Z coordinates.');
    const { time, x, y, z } = impact;
    const tick = Math.floor(time / dt);
    if (!Number.isSafeInteger(tick) || tick < 0 || ![x, y, z].every(Number.isFinite))
      throw wakeRainError('Use finite rain impact locations and nonnegative world times on the wake clock.');
    const events = byTick.get(tick);
    if (events) events.push({ time, x, y, z });
    else byTick.set(tick, [{ time, x, y, z }]);
  }
  return (midpoint) => {
    const sources: SeaSource[] = [];
    for (const { time, x, y, z } of byTick.get(Math.floor(midpoint / dt)) ?? []) {
      const { rain } = precipitation.sample(x + offset[0]!, y + offset[1]!, z + offset[2]!, time);
      const drop = wakeRainEquivalentDrop(x, z, rain);
      if (drop) sources.push(dropSource(drop, shape, dt, properties));
    }
    return sources;
  };
}
