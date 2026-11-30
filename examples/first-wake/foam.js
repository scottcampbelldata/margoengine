import { atan2, hypot } from '@margoengine/math/pinned';
import { FoamSolver, SEA_FOAM_FIELD, SEA_FOAM_LAYOUT } from '@margoengine/physics/foam';
import { bandWidth } from '@margoengine/physics/waves';
import { PhysicsWorld, regionWords } from '@margoengine/physics/world';
import { SeaFoamSurface } from '@margoengine/water/foam-surface';
import { surveyHull, vessel } from './timeline.js';

const rate = 60;
const checkpoint = 6 * rate;
const spacing = 1.5;
// Covers the public path from the berth to the ending, including a ship length of foam astern.
const cells = [240, 72];
const centre = [56, 12];
const origin = centre.map((value, axis) => value - (cells[axis] * spacing) / 2);
const cell = [0, 0, 0];

function authoredSpectrum(waves) {
  // Water advances its authored gravity waves in deep-water dispersion. Convert each input train's
  // variance a²/2 to a directional spectral density without changing the waves Water draws.
  const bands = waves.map(({ amplitude, wavelength, direction }) => ({
    frequency: Math.sqrt(9.81 / (2 * Math.PI * wavelength)),
    variance: (amplitude * amplitude) / 2,
    angle: atan2(direction[1], direction[0]),
  }));
  const frequencies = Float64Array.from(new Set(bands.map(({ frequency }) => frequency))).sort();
  const directions = new Float64Array(16);
  const angleStep = (2 * Math.PI) / directions.length;
  for (let i = 0; i < directions.length; i++) directions[i] = i * angleStep;
  const energy = new Float64Array(frequencies.length * directions.length);
  for (const { frequency, variance, angle } of bands) {
    const i = frequencies.indexOf(frequency);
    const j = (Math.round(angle / angleStep) + directions.length) % directions.length;
    energy[i * directions.length + j] += variance / (bandWidth(frequencies, i) * angleStep);
  }
  // The authored bed box is centred at -10.1 m with 0.8 m thickness.
  const sample = { frequencies, directions, energy, depth: 9.7, density: 1025 };
  return {
    cell,
    sample(_x, _z, out) {
      if (!out) return sample;
      out.energy.set(energy);
      out.depth = sample.depth;
      out.density = sample.density;
      return out;
    },
  };
}

function authoredWind({ speed, direction }) {
  const length = hypot(...direction);
  const ux = (speed * direction[0]) / length;
  const uz = (speed * direction[1]) / length;
  return {
    cell,
    medium: 'air',
    sample(_x, _y, _z, _time, out = { velocity: [0, 0, 0], density: 1.225, temperature: 288.15 }) {
      out.velocity[0] = ux;
      out.velocity[1] = 0;
      out.velocity[2] = uz;
      out.density = 1.225;
      out.temperature = 288.15;
      return out;
    },
  };
}

function track(time) {
  // Differentiate the same waterline reference as ShipWakes, including the fitted offset.
  const start = Math.max(0, time - 1 / (2 * rate));
  const end = time + 1 / (2 * rate);
  const a = vessel.waterline(start);
  const b = vessel.waterline(end);
  return { position: vessel.waterline(time), velocity: [(b[0] - a[0]) / (end - start), (b[1] - a[1]) / (end - start)] };
}

/** Build the film's optional signed foam world independently of the renderer. */
export async function createWakeFoam({ waves, wind, wakePersistence, signal }) {
  const foam = await FoamSolver.load({ signal });
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, seed: 12029 }).add(foam, {
    waves: authoredSpectrum(waves),
    wind: authoredWind(wind),
    windrows: false,
    cells,
    centre,
    cellSize: spacing,
    // Every statistics tile sees the same authored sea.
    statistics: cells[0] * spacing,
    ships: [
      {
        length: surveyHull.length,
        beam: surveyHull.beam,
        waterline: surveyHull,
        // The original survey hull's first aft waterplane section at x = -34.136 m, measured by hullSections.
        sternWidth: 12.14,
        track,
      },
    ],
    wakePersistence,
  });
  const snapshots = new Map([[0, world.takeSnapshot().bytes]]);
  let frame = 0;
  let visible = true;

  function publication() {
    const port = world.fields.port(SEA_FOAM_FIELD.name);
    if (!port || port.region.type !== 'f32' || port.region.layout !== SEA_FOAM_LAYOUT)
      throw new Error('Advance the First Wake foam world with its layout-1 coverage field.');
    return { tick: port.tick, rows: regionWords(world.memory, port.region) };
  }

  function copyFraction(out, channel) {
    if (!visible) {
      out.fill(0);
      return;
    }
    const { rows } = publication();
    for (let i = 0; i < out.length; i++) out[i] = rows[2 * i + channel];
  }

  return {
    source: {
      cells,
      spacing,
      origin,
      copyCoverage(out) {
        copyFraction(out, 0);
      },
      copyActiveCoverage(out) {
        copyFraction(out, 1);
      },
    },
    setTime(seconds, foamVisible = true) {
      visible = foamVisible;
      const target = Math.floor(seconds * rate);
      if (target === frame) return;
      if (target < frame) {
        frame = Math.floor(target / checkpoint) * checkpoint;
        world.restoreSnapshot(snapshots.get(frame));
      }
      for (let next = (Math.floor(frame / checkpoint) + 1) * checkpoint; next <= target; next += checkpoint) {
        world.advance(next);
        if (!snapshots.has(next)) snapshots.set(next, world.takeSnapshot().bytes);
      }
      world.advance(target);
      frame = target;
    },
    read() {
      const { rows, tick: portTick } = publication();
      let open = 0;
      let visibleCells = 0;
      for (let i = 0; i < rows.length; i += 2) {
        open += rows[i];
        if (rows[i] > 0.01) visibleCells++;
      }
      return {
        time: world.time,
        tick: world.tick,
        portTick,
        hash: world.takeSnapshot().hash,
        visibleCells,
        area: open * spacing * spacing,
      };
    },
    dispose() {
      foam.dispose();
    },
  };
}

export async function attachWakeFoam(engine, { surface, ...options }) {
  const foam = await createWakeFoam(options);
  try {
    const adapter = SeaFoamSurface.attach(engine, { surface, source: foam.source });
    return {
      setTime: foam.setTime,
      read: foam.read,
      dispose() {
        adapter.dispose();
        foam.dispose();
      },
    };
  } catch (error) {
    foam.dispose();
    throw error;
  }
}
