import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { SpectralSea } from '../../dist/sea.js';
import { HullSolver, stillWaterline } from '../../dist/seakeeping.js';
import { PhysicsWorld, RigidSolver } from '../../dist/world.js';
import { s175Hull } from './s175-hull.js';

const SCALE = 1 / 40;
const LENGTH = 175 * SCALE;
const BEAM = 25.4 * SCALE;
const DRAFT = 9.5 * SCALE;
const GRAVITY = 9.81;
const DENSITY = 1000;
const MASS = DENSITY * (24_742_000 / 1025) * SCALE ** 3;
const SPEED = 0.25 * Math.sqrt(GRAVITY * LENGTH);
const DT = 1 / 60;
const MEMORY = 20;
// The source does not specify the amplitude or tank depth of these small-wave RAOs.
const AMPLITUDE = 0.006;
const DEPTH = 12;

function headSea(frequency) {
  const omega = frequency * Math.sqrt(GRAVITY / LENGTH);
  const frequencyHz = omega / (2 * Math.PI);
  const frequencies = Float64Array.of(0.8 * frequencyHz, frequencyHz, 1.2 * frequencyHz);
  const directions = Float64Array.of(0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2);
  const energy = new Float64Array(frequencies.length * directions.length);
  energy[6] = AMPLITUDE ** 2 / (2 * (frequencies[2] - frequencyHz) * (Math.PI / 2));
  const sea = new SpectralSea({
    waves: { frequencies, directions, energy, depth: DEPTH, density: DENSITY },
    gravity: GRAVITY,
    seed: 17,
  });
  const component = new Float32Array(4);
  assert.equal(sea.waveComponents(0, component), 1);
  const waveNumber = -component[0];
  assert.ok(waveNumber > 0, 'a head wave propagates against the tow');
  assert.ok(Math.abs(component[2] / AMPLITUDE - 1) <= 2 ** -23, 'the incident wave has the prescribed amplitude');
  return { sea, waveNumber, encounter: omega + SPEED * waveNumber };
}

function transfer(frequency, mesh) {
  const nominalWaterline = (9.5 - 8.5) * SCALE;
  const waterline = stillWaterline(mesh, MASS, DENSITY);
  // Loft convergence at 12, 16, 24 and 32 profile divisions gives 66, 46, 31 and 27 mm
  // corrections at full scale. Preserve the prescribed displacement without fitting responses.
  assert.ok(Math.abs(waterline - nominalWaterline) < 0.07 * SCALE, 'the loft resolves the published draft');
  const { sea, waveNumber, encounter } = headSea(frequency);
  const gravity = [0, -GRAVITY, 0];
  using physics = new Physics(null, { fixedTimestep: DT, gravity, substeps: 1 });
  const pitchInertia = MASS * (0.24 * LENGTH) ** 2;
  const body = physics.addBody(null, {
    position: [0, -waterline, 0],
    linearVelocity: [SPEED, 0, 0],
    enabledTranslations: [true, true, false],
    enabledRotations: [false, false, true],
    colliders: {
      shape: 'box',
      halfExtents: [LENGTH / 2, DRAFT, BEAM / 2],
      massProperties: { mass: MASS, centerOfMass: [0, 0, 0], principalInertia: [1, pitchInertia, pitchInertia] },
    },
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 }, gravity })
    .add(new RigidSolver(), { physics })
    .add(new HullSolver(), {
      hulls: [{ row: body.row, mesh, course: { speed: SPEED } }],
      sea,
      gravity,
      memory: MEMORY,
      drift: false,
      drag: false,
      greenWater: false,
      rollDamping: false,
      slamming: false,
    })
    .couple(['hull', 'rigid'], 'staggered');

  const span = (5 * 2 * Math.PI) / (encounter * DT);
  const end = Math.ceil(MEMORY / DT + 2 * span);
  const start = end - span;
  // Take the first sinusoidal component, integrating exactly five encounters at the tail.
  const integral = [0, 0, 0, 0];
  let previous = integral.slice();
  for (let step = 1; step <= end; step++) {
    // The carriage holds the horizontal speed; heave and pitch are free.
    body.setLinearVelocity([SPEED, body.linearVelocity[1], 0]);
    world.advance(step);
    const phase = encounter * step * DT;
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
    heave: (2 * Math.hypot(integral[0], integral[1])) / (span * AMPLITUDE),
    pitch: (2 * Math.hypot(integral[2], integral[3])) / (span * AMPLITUDE * waveNumber),
  };
}

await Physics.load();

test('S175 measured head-sea motion below resonance matches the published prediction at Froude 0.25', (context) => {
  // Fonseca and Guedes Soares, 2004, measured points reproduced by Tezdogan et al. (2016),
  // Fig. 2. Read each blue centre and the red VERES line at the same abscissa. These four
  // points cover the approaching shoulder. The heave peak and descending side stay open.
  const comparisons = [
    ['heave', 1.987, 1.048, 1.15],
    ['heave', 2.114, 1.201, 1.275],
    ['pitch', 1.991, 1.257, 1.203],
    ['pitch', 2.128, 1.278, 1.198],
  ];
  const mesh = s175Hull(SCALE);
  for (const [axis, frequency, observed, published] of comparisons) {
    const actual = transfer(frequency, mesh)[axis];
    const message = `${axis} at ω′=${frequency}: Margo ${actual.toFixed(3)}, measured ${observed}, VERES ${published}`;
    context.diagnostic(message);
    assert.ok(Math.abs(actual - observed) <= Math.abs(published - observed), message);
  }
});
