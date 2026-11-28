import { MargoError } from '@margoengine/math/errors';
import { TurbomachinerySolver } from '@margoengine/physics/turbomachinery';
import { PhysicsWorld } from '@margoengine/physics/world';

/** The cutaway presents two steady, illustrative subsonic settings in 160× slow motion. */
export const turbofanSlowdown = 160;
const samplesPerSecond = 2400;

const settings = {
  demonstration: { fan: 176, compressor: 338, bypass: 29, core: 34, turbine: 77, hot: 665 },
  idle: { fan: 104, compressor: 212, bypass: 19, core: 25, turbine: 55, hot: 570 },
};

const annulus = (outer, inner) => Math.PI * (outer * outer - inner * inner);

// Axial locations and rotor outside radii follow the original model's vertex bounds, in metres.
// Representative hub radii and turning angles are illustrative operating geometry, not survey data.
const row = (z, outer, inner, exitAngle, speedRatio = 0) => ({
  z,
  area: annulus(outer, inner),
  radius: (outer + inner) / 2,
  exitAngle,
  speedRatio,
  relativePressureRetention: 0.9995,
});

export function turbofanPhysics(operating = 'demonstration') {
  if (!Object.hasOwn(settings, operating))
    throw new MargoError('state', 'Set operating to demonstration or idle. See https://margoengine.com/errors#state');
  const mode = settings[operating];
  const world = new PhysicsWorld({ rate: { num: samplesPerSecond * turbofanSlowdown, den: 1 }, seed: 58218 });
  const bypassRows = [row(1.113, 0.74, 0.36, -0.58, 1), row(0.98, 0.71, 0.36, 0.025), row(-0.84, 0.7, 0.36, 0.015)];
  const highRatio = mode.compressor / mode.fan;
  const compressorRows = [row(1.113, 0.35, 0.16, -0.47, 1), row(1.035, 0.335, 0.15, 0.015)];
  for (let i = 0; i < 7; i++) {
    const z = 0.908 - 0.09 * i;
    const tip = 0.325 - 0.009 * i;
    compressorRows.push(row(z, tip, 0.139, -0.86, highRatio), row(z - 0.036, tip, 0.139, 0.025));
  }
  const turbineRows = [];
  for (let i = 0; i < 4; i++) {
    const z = -0.462 - 0.16 * i;
    const tip = 0.29 - 0.005 * i;
    const highPressure = i < 2;
    turbineRows.push(
      row(z + 0.083, tip, 0.145, highPressure ? 0.69 : 0.56),
      row(z, tip, 0.145, highPressure ? -0.62 : -0.36, highPressure ? highRatio : 1),
    );
  }
  turbineRows.push(row(-1.45, 0.239, 0.165, 0));
  function machine(id, axialVelocity, area, rows, temperature = 288.15, pressure = 101325) {
    const solver = new TurbomachinerySolver(id);
    world.add(solver, {
      inlet: { pressure, temperature, axialVelocity, swirlVelocity: 0 },
      inletArea: area,
      shaftSpeed: mode.fan,
      rows,
    });
    return solver;
  }
  const bypass = machine('bypass', mode.bypass, annulus(0.74, 0.36), bypassRows);
  const compressor = machine('compressor', mode.core, annulus(0.35, 0.16), compressorRows);
  // A specified preheated inlet supplies the turbine demonstration. Fuel injection,
  // energy release and the core/bypass mixing outside the nacelle are separate models.
  const turbine = machine('turbine', mode.turbine, annulus(0.29, 0.145), turbineRows, mode.hot, 1.32e5);
  const profile = (solver, inletZ, rows, rotorEntrance) => [
    { z: inletZ, ...solver.station(0) },
    ...(rotorEntrance === undefined ? [] : [{ z: rotorEntrance, ...solver.station(0) }]),
    ...rows.map(({ z }, i) => ({ z, ...solver.station(i + 1) })),
  ];
  const readStations = () => ({
    bypass: profile(bypass, 1.7, bypassRows, 1.357),
    compressor: profile(compressor, 1.58, compressorRows, 1.357),
    exhaust: profile(turbine, -0.16, turbineRows),
  });
  world.advance(0);
  const initial = world.takeSnapshot();
  let frame = 0;
  const speeds = () => {
    const fan = bypass.shaft().speed;
    return { fan, compressor: compressor.shaft().speed * highRatio };
  };

  return {
    stations: readStations(),
    seek(time) {
      const target = Math.round(time * samplesPerSecond);
      if (target < frame) world.restoreSnapshot(initial.bytes);
      world.advance(target);
      frame = target;
      const seconds = time / turbofanSlowdown;
      const accepted = speeds();
      // Downstream rotation about the engine's local -Z axis.
      return { fan: -accepted.fan * seconds, compressor: -accepted.compressor * seconds };
    },
    inspect() {
      const snapshot = world.takeSnapshot();
      return {
        operating,
        slowdown: turbofanSlowdown,
        tick: world.tick,
        shaftSpeed: speeds(),
        shaft: { bypass: bypass.shaft(), compressor: compressor.shaft(), turbine: turbine.shaft() },
        stations: readStations(),
        hash: snapshot.hash,
        bytes: Array.from(snapshot.bytes),
      };
    },
  };
}
