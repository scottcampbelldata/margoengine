import { Clustered } from '@margoengine/clustered';
import { Quaternion } from '@margoengine/math/quaternion';
import {
  Environment,
  EnvironmentBackground,
  EnvironmentLighting,
  Fog,
  loadEnvironmentImage,
} from '@margoengine/environment';
import { GTAO } from '@margoengine/post/gtao';
import { SSR } from '@margoengine/post/ssr';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { Bloom } from '@margoengine/post/bloom';
import { PostStack } from '@margoengine/post/stack';
import { Shadows } from '@margoengine/shadows';
import { createStage } from '@margoengine/stage';
import { Tonemap } from '@margoengine/tonemap';
import { Label, Panel, Ui, UiRenderer } from '@margoengine/ui';
import { Water } from '@margoengine/water';

import { ShipWakes } from '@margoengine/water/ships';
import { Underwater } from '@margoengine/water/underwater';
import { makeHarbor } from './harbor.js';
import { makeTrack, shipVoyage } from './sea09.js';
import {
  authoredDuration,
  duration,
  ease,
  filmAt,
  retime,
  surveyHull,
  useVoyage,
  vessel,
  vesselLength,
  vesselTimeFor,
  waterlineOffset,
} from './timeline.js';
import { demoStatus } from '../demo-status.ts';

const viewport = document.querySelector('#viewport');
const status = document.querySelector('#status');
const transport = document.querySelector('#transport');
const seek = document.querySelector('#seek');
const toggle = document.querySelector('#play');
const clock = document.querySelector('#clock');
const query = new URLSearchParams(location.search);
const capture = query.has('capture');
const liveFoam = query.get('foam') === '1';
const wetHullEnabled = query.get('wetHull') === '1';
const surfaceContact = query.get('contactFoam') === 'surface';
const signal = new AbortController();
const seaWind = { speed: 4.4, direction: [0.75, 0.66], fetch: 2700 };
const seaWaves = [
  { direction: [0.36, -0.93], amplitude: 0.083, wavelength: 13.5, steepness: 0.32 },
  { direction: [0.89, -0.45], amplitude: 0.043, wavelength: 6.2, steepness: 0.42 },
  { direction: [0.58, 0.81], amplitude: 0.026, wavelength: 2.75, steepness: 0.39 },
];
const foamLife = 9.5;

const page = demoStatus(viewport, status);

function report(error) {
  status.hidden = false;
  page.error(error);
}

function calibrateSky({ data, width, height }) {
  const luma = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  const horizon = Array.from({ length: width }, (_, x) => luma(4 * (Math.floor(height * 0.47) * width + x))).sort(
    (a, b) => a - b,
  );
  const exposure = 0.44 / Math.max(0.00001, horizon[Math.floor(width * 0.54)]);
  let peak = 0;
  let sun = [-0.56, 0.14, 0.81];
  for (let y = Math.floor(height * 0.29); y < height * 0.5; y++) {
    for (let x = 0; x < width; x++) {
      const brightness = luma(4 * (y * width + x));
      if (brightness > peak) {
        peak = brightness;
        const azimuth = ((x + 0.5) / width - 0.5) * Math.PI * 2;
        const elevation = (0.5 - (y + 0.5) / height) * Math.PI;
        sun = [Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), -Math.cos(azimuth) * Math.cos(elevation)];
      }
    }
  }
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) data[i + c] *= exposure;
  }
  return sun;
}

class EndTitle extends Panel {
  alpha = 0;
  get opacity() {
    return this.alpha;
  }
  show(alpha) {
    if (alpha === this.alpha) return;
    this.alpha = alpha;
    this.visible = alpha > 0;
    this.invalidate(false);
  }
}

function attachTitle(engine) {
  const ui = new Ui({ scale: { reference: [1920, 1080], match: 0.5 } });
  const title = new EndTitle({
    visible: false,
    anchor: 'bottom-left',
    margin: [0, 0, 91, 104],
    background: 'none',
    pointerEvents: 'none',
    gap: 2,
    children: [
      new Label({ text: 'MARGO ENGINE', color: '#efd1aa', size: 25, outline: true, wrap: false }),
      new Label({ text: 'First Wake', color: '#f8f2e7', size: 75, outline: true, wrap: false }),
    ],
  });
  ui.add(title);
  UiRenderer.attach(engine, ui);
  const message = new Label({
    text: '',
    color: '#fff5e4',
    size: 37,
    outline: true,
    wrap: false,
  });
  const annotation = new EndTitle({
    visible: false,
    anchor: 'bottom-left',
    margin: [0, 0, 96, 104],
    background: 'none',
    pointerEvents: 'none',
    children: [message],
  });
  ui.add(annotation);
  return { title, annotation, message };
}

// Authored on the scripted departure's film; re-timed to the physics ship's.
const cues = [
  [0.1, 4.2, 'Watch the water climb the bow.'],
  [4.65, 9.15, 'Moments earlier · Berth 04'],
  [19.5, 24.3, 'A 72 m survey ship eases into the channel.'],
  [35.5, 40.6, 'Water rolls away from the hull.'],
  [44.0, 49.25, 'The trail from the dock.'],
  [51.2, 55.7, 'Underwater along the starboard side'],
  [61.1, 64.7, 'The propeller drives water past the rudder.'],
  [67.2, 73.2, 'Farther astern, the foam breaks up.'],
  [83.1, 88.7, 'The wake thins as the ship pulls away.'],
].map(([from, until, text]) => [retime(from), retime(until), text]);
const moorings = [retime(4.25), retime(11.25)];
const lamp = [retime(56.5), retime(61.5)];
const titleIn = [retime(90.25), retime(91.5)];

/**
 * The physics ship's voyage: the seakeeping run ./bake-voyage.mjs records into ./assets/voyage-track.bin, or, without it,
 * the same voyage sailed here on a level sea (no heave, pitch or roll), a few seconds' work. `?voyage=scripted` keeps
 * the scripted ship at the physics ship's pace instead.
 */
async function loadVoyage(signal, report) {
  const choice = new URLSearchParams(location.search).get('voyage');
  if (choice === 'scripted') return null;
  if (choice !== 'live') {
    const response = await fetch(new URL('./assets/voyage-track.bin', import.meta.url), { signal }).catch(() => null);
    if (response?.ok) {
      const bytes = await response.arrayBuffer(),
        [magic, rate, end] = new Float64Array(bytes, 0, 3);
      if (magic === 0x4d475654) return makeTrack(Float64Array.from(new Float32Array(bytes, 24)), rate, end);
    }
  }
  report('Sailing the voyage on a level sea (bake-voyage.mjs records the seakeeping one)');
  return shipVoyage({ end: Math.ceil(vesselTimeFor(authoredDuration - 4.25)) + 2, seakeeping: false, signal });
}

async function start() {
  const stage = await createStage(viewport, {
    autoStart: false,
    controls: false,
    backend: 'webgpu',
    camera: { ...filmAt(0), near: 0.18, far: 1050 },
    label: 'A survey ship clears a harbor berth at dawn',
    onError: report,
  });
  const { engine } = stage;
  const abort = signal.signal;
  const gltfOptions = { signal: abort, maxAnisotropy: 8 };
  let textures = [];
  let foam;
  let wetHull;
  window.addEventListener(
    'pagehide',
    () => {
      signal.abort();
      wetHull?.dispose();
      foam?.dispose();
      stage.dispose();
      for (const texture of textures) texture.dispose();
    },
    { once: true },
  );

  const [source, harbor, survey, screw, foamModule, wetHullModule, voyage] = await Promise.all([
    loadEnvironmentImage(new URL('./assets/dawn.hdr', import.meta.url), { signal: abort }),
    makeHarbor(engine, gltfOptions),
    loadGLTF(engine, new URL('./assets/survey-hull.glb', import.meta.url), gltfOptions),
    loadGLTF(engine, new URL('./assets/survey-screw.glb', import.meta.url), gltfOptions),
    liveFoam ? import('./foam.js') : undefined,
    wetHullEnabled ? import('./wet-hull.js') : undefined,
    loadVoyage(abort, (text) => {
      status.textContent = text;
      status.hidden = false;
    }),
  ]);
  useVoyage(voyage);
  textures = harbor.textures;
  const sun = calibrateSky(source);
  engine.lighting.direction.set([...sun, 2.18]);
  engine.lighting.radiance.set([1, 0.72, 0.48, 0.47]);
  engine.lighting.ambient.set([0.71, 0.78, 0.88]);
  const environment = await Environment.attach(engine, source, {
    size: 512,
    specularSize: 256,
    float32: false,
    intensity: 0.86,
    signal: abort,
  });
  EnvironmentBackground.attach(engine, environment);
  const imageLight = EnvironmentLighting.attach(engine, environment);
  const fog = Fog.attach(engine, { color: '#929da1', density: 0.005, near: 27 });
  const shadows = Shadows.attach(engine, {
    resolution: 2048,
    distance: 144,
    lightSize: 0.085,
    normalBias: 0.026,
    casterMargin: 24,
  });
  const ssr = new SSR({ maxRoughness: 0.48, thickness: 0.18, maxDistance: 108, steps: 56, stochastic: true });
  // A local horizon search catches crevices under the bridge and between the crane braces.
  const contact = new GTAO({ radius: 0.32, slices: 3, steps: 8 });
  const stack = PostStack.attach(engine, [
    contact,
    ssr,
    new Bloom({ threshold: 1.18, strength: 0.07, radius: 0.53 }),
    new Tonemap({ curve: 'agx', exposure: 0.06, contrast: 1.11 }),
  ]);
  const surface = Water.attach(engine, {
    // The horizon grid follows the camera. Use 0.375 m cells to resolve the bow crest in the close shots.
    size: [192, 128],
    segments: 512,
    height: 0,
    horizon: true,
    depth: () => stack.depthTexture,
    sceneColor: () => stack.sceneTexture,
    reflectionEnvironment: environment,
    shadows,
    color: [0.017, 0.052, 0.064],
    shallowColor: [0.041, 0.094, 0.085],
    foamDistance: 0.16,
    ...(surfaceContact && { contactFoam: 'surface' }),
    glitterRoughness: 0.225,
    wind: seaWind,
    waves: seaWaves,
    chop: 0.61,
    whitecaps: liveFoam ? 0 : 0.035,
    lights: [],
  });
  ssr.add(surface);
  const underwater = Underwater.attach(engine, {
    surface,
    skyEnvironment: environment,
    enabled: false,
    absorption: [0.12, 0.06, 0.036],
    scattering: [0.012, 0.022, 0.022],
    anisotropy: 0.78,
    maxDistance: 95,
    shaftDistance: 26,
    raySteps: 154,
    steps: 22,
    shaftExtent: 36,
    shafts: 1.45,
    waterline: 4,
  });

  // The Tripo hull uses Water's opaque-depth contact foam. ShipWakes supplies the traveling waves and stern trail.
  const wakes = ShipWakes.attach(engine, {
    surface,
    ships: [{ hull: surveyHull, path: vessel.waterline, wake: 1.24 }],
    trail: 12,
    look: {
      wakeHeight: 0.39,
      waterlineFoam: 0,
      bowWave: 0.8,
      turbulentWake: liveFoam ? 0 : 0.88,
      foamLife,
      wakeLife: 45,
    },
  });
  foam = await foamModule?.attachWakeFoam(engine, {
    surface,
    waves: seaWaves,
    wind: seaWind,
    wakePersistence: foamLife,
    signal: abort,
  });

  const [minX, minY, minZ, maxX, maxY, maxZ] = survey.bounds;
  const scale = [surveyHull.beam / (maxX - minX), 25.9 / (maxY - minY), vesselLength / (maxZ - minZ)];
  survey.root
    .setParent(harbor.ship)
    .setScale(scale)
    .setPosition([
      -0.5 * (minX + maxX) * scale[0],
      -minY * scale[1] - surveyHull.draft,
      -0.5 * (minZ + maxZ) * scale[2] - waterlineOffset,
    ]);
  wetHull = wetHullModule?.attachWetHull(survey, {
    water: surface,
    wakes,
    length: vesselLength,
    beam: surveyHull.beam,
  });
  screw.root.setParent(harbor.ship).setPosition([-0.02, -4.63, -28.61 - waterlineOffset]);
  for (const model of [...harbor.models, survey, screw]) {
    contact.add(model);
    imageLight.add(model);
    fog.add(model);
  }
  for (const mesh of harbor.casters) shadows.add(mesh);
  shadows.add(survey);
  shadows.add(screw);
  ssr.add(survey);
  const inspectionLights = Clustered.attach(engine, { maxLights: 1 });
  inspectionLights.add(survey);
  inspectionLights.add(screw);
  // A floodlight on the underwater inspection camera picks out the rudder and turning screw.
  const inspectionLamp = {
    position: [0, 0, 0],
    direction: [0, 0, -1],
    color: [0.93, 0.98, 1],
    radius: 0.16,
    range: 24,
    intensity: 255,
    innerAngle: 0.25,
    outerAngle: 0.76,
  };
  const { title, annotation, message } = attachTitle(engine);

  const hullRotation = new Quaternion();
  const apply = ({ time, foamVisible = true, wetHullVisible = true, contactLighting = true }) => {
    contact.enabled = contactLighting;
    const t = Math.min(duration, Math.max(0, time));
    const camera = filmAt(t);
    engine.camera.position = camera.position;
    engine.camera.target = camera.target;
    engine.camera.fov = camera.fov;
    const pose = vessel.pose(camera.vesselTime);
    const { heading } = pose;
    if (pose.quaternion) hullRotation.set(...pose.quaternion);
    else hullRotation.setFromEuler({ x: pose.euler[0], y: heading, z: pose.euler[2], order: 'YXZ' });
    harbor.ship.setPosition(pose.position).setQuaternion(hullRotation.toArray());
    screw.root.setRotation([0, 0, vessel.screw(camera.vesselTime)]);
    for (const line of harbor.moorings) line.visible = t >= moorings[0] && t < moorings[1];
    surface.setTime(camera.sceneTime);
    wakes.setTime(camera.vesselTime);
    wetHull?.update({ position: pose.position, heading, visible: wetHullVisible });
    foam?.setTime(camera.vesselTime, foamVisible);
    underwater.options.enabled = camera.submerged;
    if (camera.submerged) {
      const [x, y, z] = camera.position;
      inspectionLamp.position = [x - 0.68, y + 0.84, z - 0.56];
      inspectionLamp.intensity = 140 + 350 * ease(t, lamp[0], lamp[1]);
      inspectionLamp.direction = camera.target.map((value, axis) => value - inspectionLamp.position[axis]);
      inspectionLights.setLights([inspectionLamp]);
    } else {
      inspectionLights.setLights([]);
    }
    const cue = cues.find(([from, until]) => t >= from && t < until);
    if (cue) message.text = cue[2];
    annotation.show(cue ? ease(t, cue[0], cue[0] + 0.22) * (1 - ease(t, cue[1] - 0.3, cue[1])) : 0);
    title.show(ease(t, titleIn[0], titleIn[1]));
  };

  let time = 0;
  let frameCount = 0;
  let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  function updateTransport() {
    seek.value = String(time);
    const seconds = Math.floor(time);
    clock.value = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' / 1:37';
    toggle.textContent = playing ? 'Pause' : time === duration ? 'Replay' : 'Play';
  }
  toggle.addEventListener('click', () => {
    if (time === duration) time = 0;
    playing = !playing;
    updateTransport();
  });
  seek.max = String(duration);
  seek.addEventListener('input', () => {
    playing = false;
    time = Number(seek.value);
    apply({ time });
    updateTransport();
  });
  engine.onFrame((_, delta) => {
    if (!capture && playing) {
      time = Math.min(duration, time + delta);
      if (time === duration) playing = false;
      apply({ time });
      updateTransport();
    }
    if (++frameCount === 5 && !page.failed) {
      status.hidden = true;
      transport.hidden = capture;
      page.ready();
    }
  });
  apply({ time });
  updateTransport();
  window.firstWake = {
    engine,
    apply,
    ...(foam && { foamState: foam.read }),
    ...(wetHull && { wetHullState: wetHull.read }),
  };
  engine.start();
}

await start().catch((error) => {
  report(error);
  throw error;
});
