// Rods, ropes and cables test page (P7, SOFT-02; three.js `physics_ammo_rope`): a rope from a hook carrying a crate
// (`Rod`), a taut cable strumming in a current (`Rod` with `segmentLoads`), a mooring line from an anchor on the seabed
// to a buoy (`MooringLine`) and a load held over a bollard by capstan friction (`WrappedRope`), each drawn as a line from
// its points and seen in the shared debug view. Each button does what a user would and checks what they would see: the
// winch lifts the load, a faster current bends the cable further downstream, a surging buoy swings the line's tension,
// and a rope cast off drops its crate.
import { ready } from './page-harness';
import { createStage } from '@margoengine/stage';
import { Line, Lines } from '@margoengine/lines';
import { Physics } from '@margoengine/physics';
import { PhysicsDebugView } from '@margoengine/physics/debug-view';
import { segmentLoads } from '@margoengine/physics/loads';
import { MooringLine } from '@margoengine/physics/mooring';
import { Rod } from '@margoengine/physics/rod';
import { WrappedRope } from '@margoengine/physics/wrapped-rope';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const status = document.getElementById('status')!;
const readout = document.getElementById('readout') as HTMLOutputElement;
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const say = (text: string) => (status.textContent = text);
/** A check a user would notice failing: logged as an error, so the page runner reports it. */
const expect = (ok: boolean, what: string) => {
  if (!ok) console.error(`rods page: ${what}`);
  return ok;
};
type Vec3 = [number, number, number];

/** Still sea water up to `surface`, moving along +z at `current` m/s (read when sampled). */
function sea(surface: number, current: () => number) {
  return {
    density: 1025,
    elevation: () => surface,
    water: {
      medium: 'water' as const,
      cell: [0, 0, 0] as const,
      sample(
        _x: number,
        _y: number,
        _z: number,
        _t: number,
        out = { velocity: [0, 0, 0] as Vec3, density: 0, temperature: 0 },
      ) {
        out.velocity[0] = out.velocity[1] = 0;
        out.velocity[2] = current();
        out.density = 1025;
        out.temperature = 288;
        return out;
      },
    },
  };
}

async function start() {
  const stage = await createStage(canvas, {
    backend: 'webgpu',
    background: '#9fb6c8',
    camera: { position: [1, 4, 15], target: [1, 2.4, 0], near: 0.1, far: 300, fov: 50 },
    onError: (error) => console.error(error),
  });
  const { engine } = stage;
  addEventListener('pagehide', () => stage.dispose(), { once: true });
  await Physics.load();
  const physics = new Physics(engine, { fixedTimestep: 1 / 60 });
  // The page's lines first: the debug view then draws into the same Lines plugin rather than adding its own.
  const lines = Lines.attach(engine);
  const debug = await PhysicsDebugView.attach(engine, physics, { enabled: false });
  const drawn = (color: string) => lines.add(new Line({ positions: [0, 0, 0, 0, 0, 0], color, width: 3 }));

  // The ground, and the sea over the right half, its surface a thin sheet at y = 3.
  stage.box({ size: [24, 1, 8], position: [0, -0.5, 0], color: '#6f7468', roughness: 0.9 });
  physics.addBody(null, {
    type: 'fixed',
    position: [0, -0.5, 0],
    colliders: { shape: 'box', halfExtents: [12, 0.5, 4] },
  });
  stage.box({ size: [10, 0.02, 8], position: [5, 3, 0], color: '#3a6ea5', roughness: 0.2 });

  // A load over a bollard: a 0.2 m bollard, friction 0.3, half a turn; the line made fast to a cleat on one side.
  stage.sphere({ radius: 0.2, position: [-8, 4, 0], color: '#555b62' });
  const capstan = new WrappedRope({
    nodes: [
      { position: [-8.2, 3, 0], fixed: true },
      { position: [-7.8, 3, 0], mass: 50 },
    ],
    wraps: [{ center: [-8, 4, 0], axis: [0, 0, 1], radius: 0.2, friction: 0.3, turn: -1 }],
  });
  const loadMesh = stage.box({ size: [0.3, 0.3, 0.3], position: [-7.8, 2.85, 0], color: '#a5503a' });
  const capstanLine = drawn('#e9d8a6');

  // A rope from a hook carrying a crate: nylon line, 3 m, 24 links.
  stage.box({ size: [0.6, 0.1, 0.1], position: [-4, 5.5, 0], color: '#555b62' });
  const crateMesh = stage.box({ size: [0.5, 0.5, 0.5], position: [-4, 2.25, 0], color: '#8a6d4b', roughness: 0.7 });
  const crate = physics.addBody(crateMesh, {
    position: [-4, 2.25, 0],
    colliders: { shape: 'box', halfExtents: [0.25, 0.25, 0.25], density: 400 },
  });
  const rope = new Rod(physics, {
    start: [-4, 5.5, 0],
    end: [-4, 2.5, 0],
    segments: 24,
    radius: 0.01,
    attachStart: 'fixed',
    attachEnd: crate,
  });
  const ropeLine = drawn('#f2e8cf');

  // A taut cable across a current: 4 m between two posts, 28 mm, tensioned by stretching it 3 % as it is set up, in sea
  // water moving along z; its wakes lock to its swing across the flow.
  let current = 0.8;
  const water = sea(3, () => current);
  const L = 4,
    EA = 2e4,
    L0 = L / 1.03,
    D = 0.0284,
    posts = [
      physics.addBody(null, { type: 'fixed', position: [-L0 / 2, 1.5, 0], colliders: [] }),
      physics.addBody(null, { type: 'fixed', position: [L0 / 2, 1.5, 0], colliders: [] }),
    ];
  stage.box({ size: [0.1, 1.5, 0.1], position: [-L / 2, 0.75, 0], color: '#555b62' });
  stage.box({ size: [0.1, 1.5, 0.1], position: [L / 2, 0.75, 0], color: '#555b62' });
  const cable = new Rod(physics, {
    start: [-L0 / 2, 1.5, 0],
    end: [L0 / 2, 1.5, 0],
    segments: 32,
    radius: D / 2,
    density: (1.24 * 1.03) / ((Math.PI * D * D) / 4),
    bendStiffness: 58.6,
    twistStiffness: 58.6,
    axialStiffness: EA,
    damping: 0.002,
    attachStart: posts[0],
    attachEnd: posts[1],
    loads: segmentLoads(water, { period: Infinity }),
    body: { canSleep: false },
  });
  const cableLine = drawn('#2b2d42');

  // A mooring line: 7 m of 2 kg/m chain from an anchor on the seabed to a buoy at the surface.
  const anchor: Vec3 = [3, 0, 0],
    buoyRest: Vec3 = [8.5, 3, 0];
  const mooring = new MooringLine({
    start: anchor,
    end: buoyRest,
    length: 7,
    massPerLength: 2,
    axialStiffness: 1e6,
    segments: 30,
    water: sea(3, () => 0),
    seabed: { friction: 0.7 },
    drag: { normal: 2.4, tangential: 1.15 },
  });
  const buoy = stage.sphere({ radius: 0.25, position: buoyRest, color: '#e9c46a' });
  const mooringLine = drawn('#3d405b');
  let surge = 0;

  // Every fixed step: ramp the cable's posts apart over the first second, step the standalone solvers with the world.
  let step = 0;
  const across: number[] = [];
  const tensions: number[] = [];
  physics.on('afterstep', () => {
    step++;
    if (step <= 60) {
      const h = (L0 + ((L - L0) * step) / 60) / 2;
      posts[0]!.setPosition([-h, 1.5, 0]);
      posts[1]!.setPosition([h, 1.5, 0]);
    }
    const t = step / 60,
      x = buoyRest[0] + surge * Math.sin(1.2 * t),
      v = surge * 1.2 * Math.cos(1.2 * t);
    mooring.setEnd('end', [x, buoyRest[1], 0], [v, 0, 0]);
    mooring.step(1 / 60);
    capstan.step(1 / 60);
    tensions.push(mooring.tension(29));
    if (tensions.length > 600) tensions.shift();
    // The cable's middle across the flow (y) over the last 4 s, for its swing about its own mean there.
    across.push(cable.points()[3 * 16 + 1]!);
    if (across.length > 240) across.shift();
  });
  const steps = (count: number) =>
    new Promise<void>((resolve) => {
      let n = 0;
      const off = physics.on('afterstep', () => {
        if (++n >= count) {
          off();
          resolve();
        }
      });
    });

  engine.onFrame(() => {
    ropeLine.setPositions(rope.valid ? rope.points() : [0, 0, 0, 0, 0, 0]);
    cableLine.setPositions(cable.points());
    const chain: number[] = [];
    for (let i = 0; i <= 30; i++) chain.push(...mooring.position(i));
    mooringLine.setPositions(chain);
    buoy.setPosition(mooring.position(30));
    // The capstan line: cleat, up over the bollard's top half, down to the load.
    const [cleat, load] = [capstan.position(0), capstan.position(1)],
      arc: number[] = [...cleat];
    for (let k = 0; k <= 12; k++) {
      const a = Math.PI - (Math.PI * k) / 12;
      arc.push(-8 + 0.2 * Math.cos(a), 4 + 0.2 * Math.sin(a), 0);
    }
    arc.push(...load);
    capstanLine.setPositions(arc);
    loadMesh.setPosition([load[0], load[1] - 0.15, load[2]]);
    const [held, hanging] = capstan.tension(0),
      mean = across.reduce((a, b) => a + b, 0) / Math.max(1, across.length),
      swing = Math.sqrt(across.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, across.length));
    readout.value =
      `cleat holds ${held.toFixed(0)} N of the load's ${hanging.toFixed(0)} N · ` +
      `cable swings ${(swing / D).toFixed(2)} D RMS across a ${current} m/s current · ` +
      `mooring line ${(mooring.tension(29) / 1000).toFixed(2)} kN at the buoy`;
  });

  button('btnHaul').addEventListener('click', async () => {
    const before = capstan.position(1)[1],
      cleat = capstan.position(0);
    for (let k = 1; k <= 60; k++) {
      capstan.setNodePosition(0, [cleat[0], cleat[1] - (0.5 * k) / 60, cleat[2]]);
      await steps(1);
    }
    await steps(60);
    const after = capstan.position(1)[1];
    if (expect(Math.abs(after - before - 0.5) < 0.05, `hauling 0.5 m lifted the load ${(after - before).toFixed(3)} m`))
      say(`Hauled 0.5 m: the load rose ${(after - before).toFixed(2)} m over the bollard.`);
  });

  button('btnCurrent').addEventListener('click', async () => {
    const before = cable.points()[3 * 16 + 2]!;
    current = 1.2;
    button('btnCurrent').disabled = true;
    await steps(180);
    const after = cable.points()[3 * 16 + 2]!;
    if (
      expect(
        after > before + 0.005,
        `a faster current did not bend the cable further (${before.toFixed(3)} to ${after.toFixed(3)} m)`,
      )
    )
      say(`The current at 1.2 m/s bows the cable ${((after - before) * 100).toFixed(1)} cm further downstream.`);
  });

  button('btnSurge').addEventListener('click', async () => {
    surge = 1;
    tensions.length = 0;
    button('btnSurge').disabled = true;
    await steps(330);
    const high = Math.max(...tensions),
      low = Math.min(...tensions);
    if (
      expect(
        high > low * 1.2 && high > 0,
        `the surging buoy left the line's tension steady (${low.toFixed(0)} to ${high.toFixed(0)} N)`,
      )
    )
      say(`The surging buoy swings the line's tension from ${low.toFixed(0)} to ${high.toFixed(0)} N.`);
  });

  button('btnCastOff').addEventListener('click', async () => {
    const before = crate.position[1];
    rope.release('end');
    button('btnCastOff').disabled = true;
    await steps(45);
    const after = crate.position[1];
    if (
      expect(
        after < before - 0.5,
        `the crate did not fall when its rope was cast off (${before.toFixed(2)} to ${after.toFixed(2)} m)`,
      )
    )
      say(`Cast off: the crate dropped ${(before - after).toFixed(2)} m to the ground.`);
  });

  button('btnDebug').addEventListener('click', () => {
    debug.enabled = !debug.enabled;
    button('btnDebug').textContent = `Debug view: ${debug.enabled ? 'on' : 'off'}`;
    const count = debug.collect().vertices.length / 6;
    if (debug.enabled) expect(count > 0, 'the debug view drew no lines');
    say(`Debug view ${debug.enabled ? `on: ${count} lines` : 'off'}.`);
  });

  await steps(180);
  expect(rope.held('end') && crate.position[1] < 2.6, 'the crate does not hang on its rope');
  expect(capstan.tension(0)[0] < capstan.tension(0)[1], 'the bollard takes none of the load');
  say('Ready: use the buttons.');
  canvas.focus();
}

ready(start());
