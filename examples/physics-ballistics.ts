// Showcase for BREAK-04 (exterior ballistics) and BREAK-05 (strikes): a 12-pounder field gun fires round shot at an
// oak wall 40 m off across settled earth, and a rifle fires M855 groups beside it. The shot's flight is Bashforth's
// round shot law; where it meets the ground the glance law bounds it (or buries it, coming down steeply), and the
// Metz law takes it through the oak (or keeps it, in a thicker wall). The debug view (`@margoengine/physics/debug-view` with `BallisticsDebug`) draws each
// shot's trail, every strike coloured by kind with its holes, and the rifle's dispersion cone at two sigma of jump.
import { Physics } from '@margoengine/physics';
import {
  BallisticsDebug,
  BallisticsSolver,
  M855_M4,
  OAK,
  ROUND_SHOT,
  SETTLED_EARTH,
  SHOT_WORDS,
  STRIKE_WORDS,
  disperse,
  dragLaw,
} from '@margoengine/physics/ballistics';
import type { PhysicsDebugView } from '@margoengine/physics/debug-view';
import { PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { createStage } from '@margoengine/stage';
import { demoStatus } from './demo-status.ts';

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!;
const status = demoStatus(canvas, document.querySelector('#status'));
const cannonButton = document.querySelector<HTMLButtonElement>('#cannon')!;
const rifleButton = document.querySelector<HTMLButtonElement>('#rifle')!;
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!;
const elevation = document.querySelector<HTMLInputElement>('#elevation')!;
const elevationOut = document.querySelector<HTMLOutputElement>('#elevation-value')!;
const slow = document.querySelector<HTMLSelectElement>('#slow')!;
const showDebug = document.querySelector<HTMLInputElement>('#debug-view')!;
const lastStrike = document.querySelector<HTMLOutputElement>('#last-strike')!;
const work = document.querySelector<HTMLOutputElement>('#work')!;

const RATE = 960; // steps a second (a rigid framework rate): a 453 m/s ball moves 0.47 m a step
const MUZZLE: [number, number, number] = [0, 1.2, 0];
const RIFLE: [number, number, number] = [0, 1.5, 3];
const WALL_X = 40;
// A 12-pounder's round shot (Ordnance Manual, 1861: 12.3 lb, 4.52 in) and its service charge's 1,486 ft/s.
const BALL = {
  mass: 12.3 * 0.45359237,
  diameter: 4.52 * 0.0254,
  drag: ROUND_SHOT,
};
const BALL_SPEED = 1486 * 0.3048;
// M855 (4.036 g, 5.68 mm), near Cd 0.3 at Mach 2.4 over these ranges; 859.4 m/s from Celmins's M4 (ARL-TR-5540).
const M855 = {
  mass: 4.036e-3,
  diameter: 5.68e-3,
  drag: dragLaw('M855', [0], [0.3]),
};
const RIFLE_SPEED = 859.4;
const KINDS = ['', 'through', 'lodged', 'bounded off', 'bounded off the ground', 'buried', 'collided'];

const life = new AbortController();
let release = () => {};
window.addEventListener(
  'pagehide',
  () => {
    life.abort();
    release();
  },
  { once: true },
);

try {
  const stage = await createStage(canvas, {
    backend: 'webgpu',
    controls: true,
    autoStart: false,
    background: '#b9c8d4',
    camera: {
      position: [14, 6, 24],
      target: [24, 1.2, 0],
      near: 0.1,
      far: 900,
      fov: 48,
    },
    onError: (error) => status.error(error),
  });
  release = () => stage.dispose();
  life.signal.throwIfAborted();
  const { engine } = stage;
  engine.lighting.direction.set([-0.4, 0.8, 0.45, 2.2]);
  engine.lighting.ambient.set([0.42, 0.48, 0.55]);
  stage.box({
    size: [1200, 0.2, 80],
    position: [580, -0.1, 0],
    color: '#7d6a4f',
    roughness: 0.95,
  });
  stage.box({
    size: [0.3, 3, 6],
    position: [WALL_X + 0.15, 1.5, 0],
    color: '#8c6a43',
    roughness: 0.8,
  });
  stage.box({
    size: [1.6, 0.5, 0.6],
    position: [-0.5, 0.75, 0],
    color: '#3b3f44',
    roughness: 0.5,
  });
  stage.box({
    size: [0.8, 0.25, 0.25],
    position: [-0.2, 1.2, 0],
    color: '#2a2c30',
    roughness: 0.4,
  });
  const balls = Array.from({ length: 8 }, () => {
    const mesh = stage.sphere({
      radius: BALL.diameter / 2,
      color: '#26282b',
      roughness: 0.35,
    });
    mesh.visible = false;
    return mesh;
  });

  await Physics.load({ signal: life.signal });
  life.signal.throwIfAborted();
  const world = new PhysicsWorld({ rate: { num: RATE, den: 1 } });
  const physics = new Physics(engine, {
    fixedTimestep: 1 / RATE,
    paused: true,
  });
  // The wall: 0.3 m of white oak, fixed in the ground.
  const wall = physics.addBody(null, {
    type: 'fixed',
    position: [WALL_X + 0.15, 1.5, 0],
    colliders: { shape: 'box', halfExtents: [0.15, 1.5, 3] },
  });
  const cannon = new BallisticsSolver('ballistics', {
    shots: [BALL],
    capacity: 8,
    bodies: true,
    impacts: 64,
    strikes: 64,
    ground: 0,
    surface: SETTLED_EARTH,
  });
  // The rifle's rounds are flown, not struck: the strike laws are a round ball's (docs/limits.md).
  const rifle = new BallisticsSolver('rifle', {
    shots: [M855],
    capacity: 64,
    ground: 0,
  });
  world
    .add(new RigidSolver(), { physics })
    .add(cannon, {
      physics,
      targets: [{ body: { row: wall.row }, medium: OAK }],
    })
    .add(rifle, undefined)
    .couple(['ballistics', 'rigid'], 'staggered');
  world.advance(1);
  const start = world.takeSnapshot();
  const cannonDebug = new BallisticsDebug(cannon);
  const rifleDebug = new BallisticsDebug(rifle, {
    cones: [{ muzzle: RIFLE, direction: [1, 0, 0], dispersion: M855_M4, range: 60 }],
  });
  let debugView: PhysicsDebugView | undefined;
  let request = 0;
  let tick = 1;
  let ahead = 0;
  let previous = 0;
  let round = 0;
  release = () => {
    cancelAnimationFrame(request);
    debugView?.dispose();
    physics[Symbol.dispose]();
    stage.dispose();
  };

  const attachDebug = async () => {
    if (debugView) {
      debugView.enabled = showDebug.checked;
      return;
    }
    if (!showDebug.checked) return;
    showDebug.disabled = true;
    try {
      const { PhysicsDebugView } = await import('@margoengine/physics/debug-view');
      life.signal.throwIfAborted();
      const view = await PhysicsDebugView.attach(engine, physics, {
        world: {},
        width: 2,
        onTop: true,
      });
      if (life.signal.aborted) return view.dispose();
      view.add(cannonDebug);
      view.add(rifleDebug);
      debugView = view;
    } catch (error) {
      if (!life.signal.aborted) status.error(error);
    } finally {
      if (!life.signal.aborted) showDebug.disabled = false;
    }
  };
  showDebug.addEventListener('change', attachDebug, { signal: life.signal });

  const fireCannon = () => {
    const a = (Number(elevation.value) * Math.PI) / 180;
    cannon.fire(0, MUZZLE, [BALL_SPEED * Math.cos(a), BALL_SPEED * Math.sin(a), 0]);
  };
  const fireRifle = () => {
    // Ten rounds of seed 7, each its own by its number: the same group every time from a reset.
    for (let k = 0; k < 10; k++) rifle.fire(0, RIFLE, disperse([RIFLE_SPEED, 0, 0], M855_M4, 7, round++));
  };
  const reset = () => {
    world.restoreSnapshot(start.bytes);
    tick = 1;
    round = 0;
    cannonDebug.clear();
    rifleDebug.clear();
    lastStrike.value = 'No strike yet.';
  };
  const show = () => {
    const rows = cannon.shotRows();
    for (let i = 0; i < balls.length; i++) {
      const o = i * SHOT_WORDS,
        state = rows[o + 9];
      balls[i]!.visible = rows[o]! > 0 && (state === 1 || state === 3);
      if (balls[i]!.visible) balls[i]!.setPosition([rows[o + 2]!, rows[o + 3]!, rows[o + 4]!]);
    }
    const n = cannon.strikesRecorded;
    if (n > 0) {
      const r = cannon.strikeRecords().subarray(((n - 1) % 64) * STRIKE_WORDS);
      lastStrike.value =
        `Strike ${n}: ${KINDS[r[2]!]} at ${r[12]!.toFixed(0)} m/s, left ${r[13]!.toFixed(0)} m/s, ` +
        `${r[16]!.toFixed(2)} m deep, hole ${(r[14]! * 100).toFixed(0)} cm`;
      lastStrike.dataset.kind = String(r[2]);
    }
    const w = cannon.strikeWork;
    work.value = `Flight steps ${cannon.work + rifle.work} · strike casts ${w.reduce((s, k) => s + k.rays, 0)} · glance steps ${w.reduce((s, k) => s + k.steps, 0)}`;
  };

  cannonButton.addEventListener('click', fireCannon, { signal: life.signal });
  rifleButton.addEventListener('click', fireRifle, { signal: life.signal });
  resetButton.addEventListener('click', reset, { signal: life.signal });
  elevation.addEventListener('input', () => (elevationOut.value = `${Number(elevation.value).toFixed(1)}°`), {
    signal: life.signal,
  });
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if (event.code === 'Space') fireCannon();
      else if (event.code === 'KeyG') fireRifle();
      else if (event.code === 'KeyR') reset();
      else return;
      event.preventDefault();
    },
    { signal: life.signal },
  );

  const frame = (now: number) => {
    if (life.signal.aborted || status.failed) return;
    try {
      const delta = previous > 0 ? Math.min(0.1, (now - previous) / 1000) : 0;
      previous = now;
      // Slow motion: the world steps at its own rate, as many steps a frame as the chosen speed asks.
      ahead += delta * Number(slow.value) * RATE;
      const steps = Math.floor(ahead);
      ahead -= steps;
      if (steps > 0) world.advance((tick += steps));
      show();
      engine.render({ delta });
      request = requestAnimationFrame(frame);
    } catch (error) {
      status.error(error);
    }
  };
  await attachDebug();
  show();
  request = requestAnimationFrame(frame);
  cannonButton.disabled = rifleButton.disabled = resetButton.disabled = elevation.disabled = slow.disabled = false;
  showDebug.disabled = false;
  status.ready('');
} catch (error) {
  if (!life.signal.aborted) status.error(error);
}
