// Edmund Fitzgerald film, place 2: Lake Superior in the storm of 10 November 1975 (channel-films
// Docs/fitzgerald-plan.md). One page draws every storm-lake and night-sinking shot by its shot-list row:
//   ?shot=fz001 (the row; its camera from tools/shot/shots/fitzgerald-fzNNN.json), t (seconds into the shot, default
//   its mid), w and h (pixels). window.fitz drives it for tools/shot.
// Everything is a Margo package; the ship is the asset library's Blender model, loaded through gltf/pbr.
import { createStage } from '@margoengine/stage';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { PostStack } from '@margoengine/post/stack';
import { Bloom } from '@margoengine/post/bloom';
import { DOF } from '@margoengine/dof';
import { Tonemap } from '@margoengine/tonemap';
import { TAA } from '@margoengine/taa';
import { Sky } from '@margoengine/sky/base';
import { preetham } from '@margoengine/sky/preetham';
import { night } from '@margoengine/sky/night';
import { reflection } from '@margoengine/sky/reflection';
import { lighting } from '@margoengine/sky/lighting';
import { Weather } from '@margoengine/sky/weather';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { sunPosition, moonPosition } from '@margoengine/sky/astro';
import { degrees } from '@margoengine/sky/sun';
import { Clustered } from '@margoengine/clustered';
import { VolumetricFog } from '@margoengine/environment/volumetric';
import { Water } from '@margoengine/water';
import { SpectralSea } from '@margoengine/physics/sea';
import { jonswap } from '@margoengine/physics/waves';
import { Floater, ShipSplash, ShipWakes } from '@margoengine/water/ships';
import { Spindrift } from '@margoengine/water/spindrift';
import { VFX } from '@margoengine/vfx';
import { Material, createMesh, install } from '@margoengine/materials';
import { macroVariation } from '@margoengine/materials/macro';
import { sphereGeometry } from '@margoengine/geometry';
import { ANDERSON, FITZ, PLACE, SHOTS, STATES, WIND, farLights, forward, inShip } from './course.js';
import { demoStatus } from '../demo-status.ts';

const q = new URLSearchParams(location.search),
  viewport = document.querySelector('#viewport'),
  status = document.querySelector('#status'),
  errors = [];
const page = demoStatus(viewport, status);
const fail = (e) => {
  const text = String(e?.message ?? e);
  errors.push(text);
  page.error(text);
};
const shot = SHOTS.find((s) => s.id === (q.get('shot') ?? 'fz001')) ?? SHOTS[0],
  state = { ...STATES[q.get('state') ?? shot.state], ...shot.weather },
  library = q.get('library') ?? '/asset-library/';
const w = Number(q.get('w') ?? innerWidth),
  h = Number(q.get('h') ?? innerHeight);
viewport.style.width = `${w}px`;
viewport.style.height = `${h}px`;

// Sun and moon for the date and place (sky/astro), world +Z north, +X east.
const when = new Date(state.date),
  observer = { latitude: degrees(PLACE.latitude), longitude: degrees(PLACE.longitude) },
  sun = sunPosition(when, observer),
  moon = moonPosition(when, observer);
const isNight = sun.elevation.degrees < -6;
// The wave clock runs an hour ahead of film time, so a ride's 40 s run-up never reads before the clock's zero.
const SEA0 = 3600;
const lampScale = Number(q.get('lamps') ?? 1);

try {
  const stage = await createStage(viewport, {
    backend: 'webgpu',
    controls: false,
    autoStart: false,
    label: 'Lake Superior in a November gale, a laker in the snow',
    camera: { position: [0, 8, -200], target: [0, 8, 0], fov: 32, near: 0.3, far: 30000 },
    onError: fail,
  });
  const engine = stage.engine;
  engine.gpu?.addEventListener?.('uncapturederror', (e) => fail(e.error.message));

  // Bloom felt, not noticed: strength 0.05 is a glow of 5% of the frame's light, Unreal BloomIntensity 0.38 by the
  // rules gate's measure (channel-films margo_audit UE_BLOOM_SHARE), under its post_bloom_max 0.4.
  const bloom = new Bloom({ strength: 0.05, threshold: 1.2, radius: 0.8 }),
    // A real lens: f/8 for a 222 m ship (rules section 18, f/8 to f/11 for subjects of 20 m or more), on the 14 mm
    // gauge the shot files' focal lengths assume (fov = 2 atan(7 / mm)); apply() focuses on each frame's target.
    dof = new DOF({ aperture: 8, focalDistance: 300, filmGauge: 14 }),
    // The camera balanced for the ships' tungsten lamps in the storm's grey light (about 4,300 K), as night film was.
    tonemap = new Tonemap({
      curve: 'agx',
      exposure: Number(q.get('ev') ?? (isNight ? 1.5 : 0.6)),
      contrast: 1.08,
      temperature: Number(q.get('kelvin') ?? 4300),
    }),
    stack = PostStack.attach(engine, [dof, bloom, tonemap]);
  TAA.attach(engine, { depth: () => stack.depthTexture });

  const sky = Sky.attach(
    engine,
    {
      model: 'preetham',
      sunDirection: sun.direction,
      timeScale: 0,
      turbidity: 8,
      exposure: isNight ? -0.6 : 0,
      night: {
        zenithColor: [0.003, 0.004, 0.007],
        horizonColor: [0.012, 0.014, 0.018],
        hazeDensity: 1.6,
        moonDirection: moon.direction,
        moonPhase: moon.illumination,
        starIntensity: 0,
      },
      lighting: {
        intensity: 1,
        moon: { intensity: 0.05, color: [0.6, 0.68, 0.9], cloudCover: 1 },
        ambient: { day: [0.05, 0.055, 0.06], night: [0.004, 0.0045, 0.006] },
      },
    },
    { preetham, night, reflection, lighting },
  );
  // A low November overcast, nearly closed: stratocumulus base about 400 m, snow showers under it.
  VolumetricClouds.attach(engine, {
    sky,
    coverage: 0.97,
    bottom: 420,
    top: 2400,
    density: 0.045,
    scale: 5000,
    wind: [forward(WIND.toward)[0] * 22, forward(WIND.toward)[2] * 22],
    evolution: 4,
    steps: 96,
    lightSteps: 4,
    temporal: true,
    maxDistance: 25000,
    depth: () => stack.depthTexture,
  });
  const lights = Clustered.attach(engine);

  // The sea: the Water's fetch-limited JONSWAP sea of the gale, a gale's foam streaks and chop.
  const toward = forward(WIND.toward);
  // The waves: a short-crested JONSWAP storm sea (Hasselmann et al. 1973) of 6.7 m significant height (22 ft) and a 10 s
  // peak, spread about the wind by Donelan, Hamilton and Hui (1985), in fresh water 200 m deep. Water draws it and the
  // ships ride it (water.sample), so a hull lifts on the crest the camera sees.
  const spectrum = {
    frequencies: Float64Array.from({ length: 34 }, (_, i) => 0.04 * 25 ** (i / 33)),
    directions: Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24),
    energy: new Float64Array(34 * 24),
    depth: 200,
    density: 1000,
  };
  jonswap({ height: 6.7, period: 10, direction: Math.atan2(toward[2], toward[0]), spread: 'donelan' }, spectrum);
  const lake = new SpectralSea({ waves: spectrum, seed: 1975 });
  const water = Water.attach(engine, {
    sea: lake,
    size: [1400, 1400],
    segments: 512,
    horizon: true,
    height: 0,
    // Lake Superior's storm water reads grey-green in the gale photographs (R1, R2): the deep colour of open water with
    // the lake's fine sediment stirred up, about twice the clear-lake value in green.
    color: [0.012, 0.035, 0.03],
    // The wind sets the foam by Callaghan et al. (2008)'s coverage for 24 m/s, its threshold scaled to the sea's slope.
    wind: { speed: WIND.speed, fetch: WIND.fetch, direction: [toward[0], toward[2]] },
    chop: 0.85,
    depth: () => stack.depthTexture,
    sceneColor: () => stack.sceneTexture,
    reflection: () => sky.reflectionTexture,
    lights: sky.lights,
  });

  // Spume and spindrift torn off the breaking crests by the gale, a function of the wave clock (seeks exactly).
  const spindrift = Spindrift.attach(engine, {
    sea: lake,
    wind: { speed: WIND.speed, direction: [toward[0], toward[2]] },
    whitecaps: 0.9,
    radius: 220,
    cell: 3,
    visibility: state.visibility,
    reflection: () => sky.reflectionTexture, // lit by the overcast it flies under, as the foam is
  });

  // Snow squalls: blowing snow near the camera and the squall's air beyond it.
  Weather.attach(engine, {
    precipitation: 'snow',
    intensity: state.snow,
    particles: 60000,
    radius: 30,
    height: 30,
    wind: [toward[0] * WIND.speed * 0.8, toward[2] * WIND.speed * 0.8],
    brightness: isNight ? 0.6 : 1.6,
    opacity: 0.7,
    // The shot's lens on the pipeline's 24.89 mm filmback at f/4, focused on its subject (default 150 m): flakes near
    // the lens draw as the faint blur discs a real lens makes of them.
    lens: { focalDistance: shot.focus ?? 150, aperture: 4, filmGauge: 24.89 },
  });
  VolumetricFog.attach(engine, {
    density: 3 / state.visibility,
    heightFalloff: 0.004,
    height: 0,
    anisotropy: 0.2,
    color: [0.66, 0.71, 0.78],
    ambient: isNight ? [0.0016, 0.002, 0.003] : [0.014, 0.017, 0.022],
    noise: 0.5,
    noiseScale: 60,
    wind: [toward[0] * 20, 0, toward[2] * 20],
    range: 1500,
    grid: [160, 90, 96],
    temporal: 0.9,
    lights,
    depth: () => water.depthTexture ?? stack.depthTexture,
  });

  // The Fitzgerald: the Blender model (bow toward -X, port +Z) under a pose node the Floater moves.
  const fitzRoot = engine.createMesh();
  const ship = await loadGLTF(engine, `${library}edmund-fitzgerald/${encodeURIComponent('SS Edmund Fitzgerald - exterior v2 (1971-75).glb')}`);
  ship.root.setParent(fitzRoot);
  ship.root.setRotation([0, Math.PI / 2, 0]); // model -X (bow) to +Z, model +Z (port) to +X: the Floater's frame
  lights.add(ship);
  // Macro variation on the painted steel (@margoengine/materials/macro): the paint and plate maps repeat every few
  // metres, so a 40 m, 10 m and 2.5 m change of colour (12%) and roughness (0.08) breaks the stamp along the 222 m hull.
  // Glass, lit glow, lamp lenses, flags and the painted names keep their own look. It rides her frame (follow, below).
  const macro = macroVariation({ size: 40, colour: 0.12, roughness: 0.08 }),
    plain = /glow|glazing|glass|lens|lamp|flag|stencil|name/i,
    painted = [...new Set((ship.asset?.doc?.materials ?? []).map((m) => m.name).filter((n) => n && !plain.test(n)))];
  install(ship, { features: Object.fromEntries(painted.map((n) => [n, [macro]])) });
  const radars = ship.nodes.filter((n) => /Radar scanner .* pivot$/.test(n.name)).map((n) => ({ node: n, y: Number(n.rotation.y ?? n.rotation[1] ?? 0) }));
  const showFitz = shot.fitz !== false;
  fitzRoot.visible = showFitz;

  // The Anderson stands in as lights only: masthead, range, sidelights and stern light on her hull's frame.
  const lens = (color, k) => new Material({ color: '#111111', emissive: color, emissiveIntensity: k });
  const andersonLamps = [
    { at: [-100, 22, 0], color: '#fff3dc', kind: 'masthead' },
    { at: [95, 25, 0], color: '#fff3dc', kind: 'range' },
    { at: [-98, 13, 10], color: '#ff2a12', kind: 'port' },
    { at: [-98, 13, -10], color: '#27ff6a', kind: 'starboard' },
    { at: [100, 18, 0], color: '#fff3dc', kind: 'stern' },
    { at: [80, 9, 0], color: '#ffc27a', kind: 'cabin' },
  ].map((l) => ({ ...l, mesh: createMesh(engine, sphereGeometry(0.35, 12, 8), lens(l.color, l.kind === 'cabin' ? 6 : 30)) }));

  const fitz = new Floater({ hull: FITZ.hull, heading: FITZ.heading, position: [0, 0, 0] }),
    anderson = new Floater({ hull: ANDERSON.hull, heading: ANDERSON.heading, position: [0, 0, 0] });

  // Wakes and bow seas on the water for both ships.
  const wakes = ShipWakes.attach(engine, {
    surface: water,
    ships: [
      { hull: FITZ.hull, path: (t) => { const p = inShip(FITZ, t - SEA0, 0, 0, 0); return [p[0], p[2]]; } },
      { hull: ANDERSON.hull, path: (t) => { const p = inShip(ANDERSON, t - SEA0, 0, 0, 0); return [p[0], p[2]]; } },
    ],
  });
  // Bow spray off the Fitzgerald: a VFX emitter ShipSplash places and feeds each frame.
  const spray = VFX.attach(engine, {
    capacity: 60000,
    rate: 0,
    size: 0.18,
    lifetime: [1.2, 2.6],
    velocity: [0, 6, 0],
    spread: 4,
    color: [0.8, 0.84, 0.86, 0.5],
    gravity: [0, -9.81, 0],
    turbulence: 1.5,
    wind: [toward[0] * WIND.speed, 0, toward[2] * WIND.speed],
  });
  const splash = new ShipSplash({ floater: fitz, particles: spray, sprayRate: 6000, slamBurst: 3000 });

  // Rides a Floater on the drawn sea to film time `to`, deterministically: from rest 40 s before the shot starts, in
  // fixed 1/20 s steps on one grid, so the pose at T depends on T alone (a later frame carries on from the last grid
  // step; a seek back starts again from rest).
  const STEP = 1 / 120, // a 24 fps frame of any shot falls on this grid (its start is whole 1/120 s)
    origin = shot.start - 40;
  const rides = new Map();
  const ride = (floater, who, to) => {
    let r = rides.get(floater);
    if (!r || r.n * STEP + origin > to + 1e-9) {
      const p0 = inShip(who, origin, 0, 0, 0);
      floater.resetTime?.();
      floater.position = [p0[0], 0, p0[2]];
      r = { n: 0 };
      rides.set(floater, r);
    }
    const sample = (t) => ({ sample: (x, z) => water.sample(x, z, t + SEA0) });
    while ((r.n + 1) * STEP + origin <= to + 1e-9) {
      r.n++;
      const t = origin + r.n * STEP;
      floater.update(sample(t), STEP, { position: inShip(who, t, 0, 0, 0), heading: who.heading });
    }
    // the part step past the grid, on a copy-free basis: ride it, then remember to start over if asked earlier
    const rest = to - (origin + r.n * STEP);
    if (rest > 1e-9) {
      floater.update(sample(to), rest, { position: inShip(who, to, 0, 0, 0), heading: who.heading });
      rides.delete(floater); // the pose is now off the grid: the next call integrates again from rest
    }
  };
  const quat = (m) => {
    // the rotation of a column-major 4x4 as a quaternion [x, y, z, w]
    const [a, b, c, , d, e, f, , g, hh, i] = m;
    const tr = a + e + i;
    if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; return [(f - hh) / s, (g - c) / s, (b - d) / s, s / 4]; }
    if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; return [s / 4, (d + b) / s, (g + c) / s, (f - hh) / s]; }
    if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; return [(d + b) / s, s / 4, (hh + f) / s, (g - c) / s]; }
    const s = Math.sqrt(1 + i - a - e) * 2;
    return [(g + c) / s, (hh + f) / s, s / 4, (b - d) / s];
  };
  const apply3 = (m, v) => [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
  ];
  const qmul = (p, r) => [
    p[3] * r[0] + p[0] * r[3] + p[1] * r[2] - p[2] * r[1],
    p[3] * r[1] - p[0] * r[2] + p[1] * r[3] + p[2] * r[0],
    p[3] * r[2] + p[0] * r[1] - p[1] * r[0] + p[2] * r[3],
    p[3] * r[3] - p[0] * r[0] - p[1] * r[1] - p[2] * r[2],
  ];

  let filmTime = shot.start,
    last = -1;
  // The scene at film time T: sea, ships, lamps, radars. `camera` (from the shot) is ridden on the ship for ride shots.
  const place = (T, camera) => {
    water.setTime(T + SEA0);
    spindrift.setTime(T + SEA0);
    wakes.advanceTime?.(T - (last < 0 ? T : last));
    ride(fitz, FITZ, T);
    ride(anderson, ANDERSON, T);
    const fm = fitz.matrix();
    fitzRoot.setPosition([fm[12], fm[13], fm[14]]).setQuaternion(quat(fm));
    macro.follow(fm);
    // Radar scanners turn at about 22 rpm.
    for (const r of radars) r.node.setRotation([0, r.y + T * 2.3, 0]);
    const am = anderson.matrix();
    for (const l of andersonLamps) {
      // course.js's lamp places are model frame (+X aft, +Z port); the Floater frame is +Z forward, +X port.
      l.mesh.root.setPosition(apply3(am, [l.at[2], l.at[1], -l.at[0]]));
    }
    // Under way at night a laker runs her navigation lights, cabin lights and her deck lamps; the cargo floodlights on
    // the Texas deck and the aft house (20,000 cd spots) stay off, as they would blind the pilothouse, which is dark
    // (Scott's rule: no light in or on the wheelhouse). The model's lamps are photometric (masthead and range 94 cd,
    // sidelights and stern 12, deck lamps 2,500, cabin glow 130); `lampScale` (?lamps=) scales them for a test only.
    const shipLights = showFitz
      ? ship
          .clusteredLights()
          .filter((l) => !('direction' in l && l.intensity >= 1e4))
          .map((l) => ({ ...l, intensity: l.intensity * lampScale, range: Math.max(1, (l.range ?? 100) * Math.sqrt(lampScale)) }))
      : [];
    const anderLights = andersonLamps
      .filter((l) => l.kind !== 'cabin')
      .map((l) => ({ position: apply3(am, [l.at[2], l.at[1], -l.at[0]]), range: 1500, color: [1, 0.9, 0.75], intensity: 600 }));
    const far = isNight ? farLights(T).map((l) => ({ ...l, range: 4000 })) : [];
    lights.setLights([...shipLights, ...anderLights, ...far]);
    if (showFitz) splash.update(FITZ.speed);
    if (camera && shot.ride) {
      // The deck camera rides with her: the keys are in the world of her unlifted path; add her lift and tilt.
      const rest = inShip(FITZ, T, 0, 0, 0),
        rel = (p) => [p[0] - rest[0], p[1], p[2] - rest[2]],
        // heading-only frame of the unlifted ship, inverted, then her full matrix
        a = (FITZ.heading * Math.PI) / 180,
        local = (p) => { const r = rel(p); return [-r[0] * Math.cos(a) + r[2] * Math.sin(a), r[1], r[0] * Math.sin(a) + r[2] * Math.cos(a)]; };
      camera.position = apply3(fm, local(camera.position));
      camera.target = apply3(fm, local(camera.target));
    }
    last = T;
  };

  const keysFor = (s, u) => s.camera(s.start + u, u, s.length);
  const mid = Number(q.get('t') ?? shot.length / 2);
  // Opened on its own the page frames the shot at t; under tools/shot the driver moves the camera and calls apply.
  const apply = (_state, { time } = {}) => {
    filmTime = shot.start + (time ?? 0);
    const cam = engine.camera;
    const c = { position: [...cam.position], target: [...cam.target] };
    place(filmTime, c);
    cam.position = c.position;
    cam.target = c.target;
    dof.options.focalDistance = Math.max(1, Math.hypot(...c.target.map((v, i) => v - c.position[i])));
  };
  if (!globalThis.__margoShot) {
    const c = keysFor(shot, mid);
    engine.camera.fov = Number(q.get('fov') ?? (2 * Math.atan(7 / shot.mm) * 180) / Math.PI);
    engine.camera.position = c.position;
    engine.camera.target = c.target;
    apply(null, { time: mid });
  }
  window.fitz = {
    engine,
    apply,
    errors,
    water,
    fitz,
    ship,
    async still(frames = 30) {
      engine.stop();
      for (let i = 0; i < frames; i++) {
        engine.render({ delta: 0 });
        if (i % 6 === 5) await engine.gpu.queue.onSubmittedWorkDone();
      }
      await engine.gpu.queue.onSubmittedWorkDone();
      return { errors, sun: sun.elevation.degrees, filmTime, pose: [...fitz.position], pitch: fitz.pitch, roll: fitz.roll };
    },
  };
  status.hidden = true;
  engine.start();
  page.ready();
} catch (e) {
  fail(e);
  throw e;
}
