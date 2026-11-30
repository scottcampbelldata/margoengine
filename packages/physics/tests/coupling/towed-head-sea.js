import assert from 'node:assert/strict';
import { Physics } from '../../dist/index.js';
import { SpectralSea } from '../../dist/sea.js';
import { GRAVITY, HullSolver } from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';

const MEMORY = 20;

function headSea(omega, { speed, amplitude, depth, density }) {
  const frequencyHz = omega / (2 * Math.PI);
  const frequencies = Float64Array.of(0.8 * frequencyHz, frequencyHz, 1.2 * frequencyHz);
  const directions = Float64Array.of(0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2);
  const energy = new Float64Array(frequencies.length * directions.length);
  energy[6] = amplitude ** 2 / (2 * (frequencies[2] - frequencyHz) * (Math.PI / 2));
  const sea = new SpectralSea({
    waves: { frequencies, directions, energy, depth, density },
    gravity: GRAVITY,
    seed: 17,
  });
  const component = new Float32Array(4);
  assert.equal(sea.waveComponents(0, component), 1);
  const waveNumber = -component[0];
  assert.ok(waveNumber > 0, 'a head wave propagates against the tow');
  assert.ok(Math.abs(component[2] / amplitude - 1) <= 2 ** -23, 'the incident wave has the prescribed amplitude');
  return { sea, waveNumber, encounter: omega + speed * waveNumber };
}

export function towedHeadSea({
  omega,
  mesh,
  waterline,
  length,
  beam,
  draft,
  pitchRadius,
  mass,
  speed,
  amplitude,
  depth,
  density,
  panels,
  rate = 60,
}) {
  const { sea, waveNumber, encounter } = headSea(omega, { speed, amplitude, depth, density });
  const gravity = [0, -GRAVITY, 0];
  const dt = 1 / rate;
  using physics = new Physics(null, { fixedTimestep: dt, gravity, substeps: 1 });
  const pitchInertia = mass * pitchRadius ** 2;
  const body = physics.addBody(null, {
    position: [0, -waterline, 0],
    linearVelocity: [speed, 0, 0],
    enabledTranslations: [true, true, false],
    enabledRotations: [false, false, true],
    colliders: {
      shape: 'box',
      halfExtents: [length / 2, draft, beam / 2],
      massProperties: { mass, centerOfMass: [0, 0, 0], principalInertia: [1, pitchInertia, pitchInertia] },
    },
  });
  const world = new PhysicsWorld({ rate: { num: rate, den: 1 }, gravity })
    .add(new RigidSolver(), { physics })
    .add(new HullSolver(), {
      hulls: [{ row: body.row, mesh, course: { speed }, ...(panels ? { panels, panelRadiation: 'passive' } : {}) }],
      sea,
      gravity,
      level: Math.log2(rate / 60),
      memory: MEMORY,
      drift: false,
      drag: false,
      greenWater: false,
      rollDamping: false,
      slamming: false,
    })
    .couple(['hull', 'rigid'], 'staggered');

  const span = (5 * 2 * Math.PI) / (encounter * dt);
  const end = Math.ceil(MEMORY / dt + 2 * span);
  const start = end - span;
  // Take the first sinusoidal component, integrating exactly five encounters at the tail.
  const integral = [0, 0, 0, 0];
  let previous = integral.slice();
  for (let step = 1; step <= end; step++) {
    // The carriage holds the horizontal speed; heave and pitch are free.
    body.setLinearVelocity([speed, body.linearVelocity[1], 0]);
    world.advance(step);
    const phase = encounter * step * dt;
    const cos = Math.cos(phase);
    const sin = Math.sin(phase);
    const height = body.position[1] + waterline;
    const angle = 2 * Math.asin(body.rotation[2]);
    const current = [height * cos, height * sin, angle * cos, angle * sin];
    if (step > start) {
      const width = Math.min(1, step - start);
      const middle = 1 - 0.5 * width;
      for (let i = 0; i < integral.length; i++) {
        integral[i] += width * (previous[i] + middle * (current[i] - previous[i]));
      }
    }
    previous = current;
  }
  return {
    heave: (2 * Math.hypot(integral[0], integral[1])) / (span * amplitude),
    pitch: (2 * Math.hypot(integral[2], integral[3])) / (span * amplitude * waveNumber),
  };
}
