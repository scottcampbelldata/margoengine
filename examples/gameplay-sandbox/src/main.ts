import { EngineKernel } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { Sky } from '@margoengine/sky/base';
import { bruneton } from '@margoengine/sky/bruneton';
import { clouds } from '@margoengine/sky/clouds';
import { fog } from '@margoengine/sky/fog';
import { reflection } from '@margoengine/sky/reflection';
import { lighting } from '@margoengine/sky/lighting';
import { Shadows } from '@margoengine/shadows';
import { Water } from '@margoengine/water';
import { VFX } from '@margoengine/vfx/base';
import { Input } from '@margoengine/input';
import { Cinematic } from '@margoengine/cinematic';
import { Bloom } from '@margoengine/post/bloom';
import { submitPrincipalScene } from '@margoengine/post/scene-fade';
import { Stats } from '@margoengine/stats';
import { poseHumanoid } from '@margoengine/procedural';
import { Clustered } from '@margoengine/clustered';
import { createCharacter, createLandscape, terrainHeight } from './scene.js';
import { stepLocomotion, type LocomotionOptions } from '@margoengine/controls';
import { createProceduralSettlement } from './procedural/index.js';
import { applyQualityTier, paceEngine, qualityPreset, redrawAfterRestore, watchQuality } from '@margoengine/quality';
import './style.css';

// Before any engine exists: core reads the tier when it builds pipelines and sizes the canvas. Scene detail follows the
// tier by name: the desktop light tier is single-sampled like a phone but is not a phone.
const tier = applyQualityTier();

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>('scene'),
  status = element('status'),
  controls = element<HTMLFieldSetElement>('controls');
const sunSlider = element<HTMLInputElement>('sun'),
  waveSlider = element<HTMLInputElement>('wave'),
  countSelect = element<HTMLSelectElement>('particles');
const explore = element<HTMLButtonElement>('explore'),
  pause = element<HTMLButtonElement>('pause');

async function boot(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU is unavailable. Open this local demo in a WebGPU-enabled browser.');
  const events = new AbortController(),
    signal = events.signal;
  let dispose = () => events.abort();
  window.addEventListener('pagehide', () => dispose(), { once: true });
  const engine = await EngineKernel.create(canvas, {
    backend: 'webgpu',
    capacity: 256,
    camera: { position: [8, 7, 25], target: [0, 2, 0], near: 0.15, far: 300, fov: 58 },
  });
  if (signal.aborted) {
    engine.dispose();
    return;
  }
  paceEngine(engine);
  const runtime = engineRuntime(engine);
  let input: Input | undefined,
    shadow: Shadows | undefined,
    disposed = false,
    playing = !matchMedia('(prefers-reduced-motion: reduce)').matches,
    timer: ReturnType<typeof setInterval> | undefined;
  dispose = () => {
    if (disposed) return;
    disposed = true;
    events.abort();
    clearInterval(timer);
    input?.dispose();
    shadow?.dispose();
    engine.dispose();
  };
  if (import.meta.hot) import.meta.hot.dispose(dispose);
  try {
    engine.onError = (error) => {
      engine.stop();
      fail(error);
    };
    runtime.gpu!.addEventListener(
      'uncapturederror',
      (event) => engine.onError((event as GPUUncapturedErrorEvent).error),
      { signal },
    );
    const post = Bloom.attach(engine, { strength: 0.2, threshold: 1.2, exposure: 0.45 });
    let water: Water;
    const sky = Sky.attach(
      engine,
      {
        model: 'bruneton',
        clouds: { coverage: 0.38 },
        fog: { depth: () => water?.depthTexture ?? post.depthTexture, density: 0.008, start: 45 },
        hours: 17.57,
        timeScale: 1 / 120,
        turbidity: 3.2,
        exposure: -0.35,
        lighting: {
          // The day at 6, the night on the lux scale (KB-SKY-AUTOSCALE1), lit by the sky's own measured moon.
          intensity: 'auto',
          dayIntensity: 6,
          color: [1, 0.97, 0.92],
          moon: {},
          ambient: { day: [0.14, 0.19, 0.24], night: [0.02, 0.04, 0.09] },
        },
      },
      { bruneton, clouds, fog, reflection, lighting },
    );
    // Compile the sky and its LUT while the CPU builds the island.
    engine.render({ delta: 0 });
    const shadows = (shadow = new Shadows({
      resolution: tier === 'phone' ? 512 : 1024,
      distance: 115,
      lambda: 0.7,
      lightSize: 0.018,
      normalBias: 0.055,
      casterMargin: 65,
    }));
    const settlement = createProceduralSettlement(engine, shadows, terrainHeight),
      procedural = settlement.scatter;
    procedural.emissiveIntensity = () => sky.nightFactor;
    const landscape = createLandscape(engine, shadows, () => water?.coastalDepthTexture),
      character = createCharacter(engine, shadows);
    let details: ReturnType<typeof import('./landscape-details.js').createLandscapeDetails> | undefined,
      lights: Clustered | undefined;
    const state = new Float32Array([-12, terrainHeight(-12, 37), 37, Math.PI, 0, 0.18, 0, 0]);
    const cameraDistance = 14;
    const actions = new Float32Array(5);
    const locomotion: LocomotionOptions = { bounds: [-69, 69, -69, 69], minHeight: 0.45 };
    const position = state.subarray(0, 3),
      emptyPads: readonly Gamepad[] = [];
    const camera = Cinematic.attach(engine, {
      offset: [4, 3.5, cameraDistance],
      damping: 5,
      lookDamping: 7,
      ground: terrainHeight,
      clearance: 0.65,
    });
    camera.follow(character.focus);
    const cameraDelta = camera.offset;
    water = Water.attach(engine, {
      size: [400, 400],
      segments: 256,
      horizon: true,
      height: 0,
      foamDistance: 1.8,
      color: [0.006, 0.022, 0.05],
      depth: () => post.depthTexture,
      sceneColor: () => post.sceneTexture,
      reflection: () => sky.reflectionTexture,
      lights: sky.lights,
      spray: true,
      terrain: { heightmap: landscape.heightmap, origin: [-80, -80], size: [160, 160] },
      waves: [
        { direction: [1, 0.37], amplitude: 0.35, wavelength: 17.37, steepness: 0.3, phase: 0.43 },
        { direction: [0.87, 0.55], amplitude: 0.18, wavelength: 11.19, steepness: 0.3, phase: 2.17 },
        { direction: [1, 0.13], amplitude: 0.09, wavelength: 7.73, steepness: 0.25, phase: 4.91 },
      ],
    });
    let particles: VFX | undefined;
    const selectParticles = (capacity: number) => {
      if (![0, 100_000, 500_000, 1_000_000].includes(capacity)) throw new RangeError('Unknown particle tier');
      particles?.dispose();
      particles = undefined;
      if (capacity === 0) return;
      particles = VFX.attach(engine, {
        capacity,
        initialCount: capacity,
        rate: capacity / 20,
        position: [0, 4, 0],
        emissionExtent: [80, 3, 80],
        velocity: [0, 0.03, 0],
        gravity: [0, 0, 0],
        spread: 0.08,
        lifetime: [25, 45],
        size: 0.01,
        ground: 0.35,
        turbulence: 0.035,
        frequency: 0.22,
        color: [1, 0.85, 0.4, 0.5],
        intensity: 5,
      });
    };
    // The tier preset's particle count (100k on the light and phone tiers, VFX's 1M default on the full tier).
    countSelect.value = String(qualityPreset().vfx?.capacity ?? 1_000_000);
    input = new Input(
      {
        strafe: [
          { type: 'key', code: 'KeyD' },
          { type: 'key', code: 'ArrowRight' },
          { type: 'key', code: 'KeyA', scale: -1 },
          { type: 'key', code: 'ArrowLeft', scale: -1 },
          { type: 'touch', id: 'move', axis: 'x' },
        ],
        forward: [
          { type: 'key', code: 'KeyW' },
          { type: 'key', code: 'ArrowUp' },
          { type: 'key', code: 'KeyS', scale: -1 },
          { type: 'key', code: 'ArrowDown', scale: -1 },
          { type: 'touch', id: 'move', axis: 'y', scale: -1 },
        ],
        lookX: [{ type: 'pointer', axis: 'x', scale: 0.004 }],
        lookY: [{ type: 'pointer', axis: 'y', scale: 0.004 }],
        touchX: [{ type: 'touch', id: 'look', axis: 'x' }],
        touchY: [{ type: 'touch', id: 'look', axis: 'y' }],
        sprint: [
          { type: 'key', code: 'ShiftLeft' },
          { type: 'key', code: 'ShiftRight' },
        ],
      },
      { target: window, gamepads: () => emptyPads },
    );
    input.createStick(element('touch-controls'), 'move');
    input.createStick(element('touch-controls'), 'look');
    const strafe = input.state('strafe'),
      forward = input.state('forward'),
      lookX = input.state('lookX'),
      lookY = input.state('lookY'),
      sprint = input.state('sprint'),
      touchX = input.state('touchX'),
      touchY = input.state('touchY');
    let dragging = false;
    const timing = new Float32Array(2);
    engine.onFrame((_engine, delta) => {
      input!.update();
      timing[0] = delta;
      actions[0] = strafe.value;
      actions[1] = forward.value;
      actions[4] = sprint.value;
      actions[2] = (dragging || document.pointerLockElement === canvas ? lookX.value : 0) + touchX.value * delta * 1.5;
      actions[3] = (dragging || document.pointerLockElement === canvas ? lookY.value : 0) + touchY.value * delta;
      stepLocomotion(state, actions, timing[0], terrainHeight, locomotion);
      poseHumanoid(character, position, state[3], state[6], state[7]);
      camera.setOrbitOffset(state[4], state[5], cameraDistance, 0.8);
      timing[1]++;
    });
    const stats = Stats.attach(engine, {
      parent: element('telemetry'),
      samples: 120,
      profiling: new URLSearchParams(location.search).has('gpuTiming'),
    });
    const renderStill = () => {
      if (!playing) engine.render({ delta: 0 });
    };
    redrawAfterRestore(engine, renderStill); // paused, the world draws on demand; a restored GPU device starts empty
    sunSlider.addEventListener(
      'input',
      () => {
        sky.options.hours = sunSlider.valueAsNumber;
        renderStill();
      },
      { signal },
    );
    waveSlider.addEventListener(
      'input',
      () => {
        water.setWaveHeight(waveSlider.valueAsNumber);
        element<HTMLOutputElement>('wave-value').value = `${waveSlider.valueAsNumber.toFixed(2)} m`;
        renderStill();
      },
      { signal },
    );
    countSelect.addEventListener(
      'change',
      () => {
        if (details) selectParticles(Number(countSelect.value));
        renderStill();
      },
      { signal },
    );
    element<HTMLInputElement>('wireframe').addEventListener(
      'change',
      (event) => {
        if (details) details.wireframe.visible = (event.target as HTMLInputElement).checked;
        renderStill();
      },
      { signal },
    );
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        dragging = true;
        canvas.focus();
        canvas.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    const release = () => {
      dragging = false;
    };
    canvas.addEventListener('pointerup', release, { signal });
    canvas.addEventListener('pointercancel', release, { signal });
    canvas.addEventListener('lostpointercapture', release, { signal });
    window.addEventListener(
      'blur',
      () => {
        dragging = false;
        input!.reset();
      },
      { signal },
    );
    canvas.addEventListener(
      'dblclick',
      () => {
        void canvas.requestPointerLock()?.catch((error) => {
          status.textContent = `Mouse capture unavailable: ${String(error)}. Drag to look.`;
        });
      },
      { signal },
    );
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.code === 'Escape') {
          document.exitPointerLock();
          document.body.classList.remove('exploring');
        }
        if (
          document.activeElement === canvas &&
          ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)
        )
          event.preventDefault();
      },
      { signal },
    );
    const setPlaying = (value: boolean) => {
      playing = value;
      pause.textContent = playing ? 'Pause' : 'Resume';
      pause.setAttribute('aria-pressed', String(!playing));
      status.textContent = playing
        ? 'All systems online. No assets to download.'
        : 'World paused. Resume or explore when ready.';
      if (playing && !document.hidden) engine.start();
      else engine.stop();
    };
    pause.addEventListener('click', () => setPlaying(!playing), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        input!.reset();
        if (document.hidden) engine.stop();
        else if (playing) engine.start();
      },
      { signal },
    );
    explore.addEventListener(
      'click',
      () => {
        document.body.classList.add('exploring');
        setPlaying(true);
        canvas.focus();
      },
      { signal },
    );
    poseHumanoid(character, position, state[3], state[6], state[7]);
    camera.setOrbitOffset(state[4], state[5], cameraDistance, 0.8);
    // Arm Sky's reflection pass before the first water draw consumes its texture.
    void sky.reflectionTexture;
    const readiness = await submitPrincipalScene(() => engine.render({ delta: 0 }), runtime.gpu!.queue, { signal });
    if (disposed) return;
    const startup = {
      engine,
      landscape,
      settlement,
      character,
      water,
      shadows,
      readiness,
      phase: 'principal',
      get details() {
        return details;
      },
    };
    Object.assign(window, { afterlightStartup: startup });
    controls.disabled = false;
    explore.disabled = false;
    explore.innerHTML = 'Explore the island <span aria-hidden="true">↗</span>';
    setPlaying(playing);
    status.textContent = 'World ready. Full detail is loading.';
    timer = setInterval(() => {
      const hours = sky.options.hours!,
        minutes = Math.floor((hours % 1) * 60);
      element<HTMLOutputElement>('sun-value').value =
        `${String(Math.floor(hours)).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
      element('time-label').textContent = sky.nightFactor > 0.5 ? 'Moon / night' : 'Sun / day';
      sunSlider.setAttribute(
        'aria-valuetext',
        `${element<HTMLOutputElement>('sun-value').value}, ${sky.nightFactor > 0.5 ? 'night' : 'day'}`,
      );
      if (document.activeElement !== sunSlider) sunSlider.value = String(hours);
    }, 500);
    try {
      const { createLandscapeDetails } = await import('./landscape-details.js');
      if (disposed) return;
      details = createLandscapeDetails(engine, settlement.exclusions, landscape.heightmap, tier);
      details.wireframe.visible = element<HTMLInputElement>('wireframe').checked;
      engine.use(shadows);
      lights = Clustered.attach(engine, { grid: [8, 4, 16] });
      // The porch light in candela, on at night, in the sky's units (luxScale: 1 on the night's lux scale).
      lights.intensityScale = () => sky.nightFactor * sky.luxScale;
      lights.setLights([{ position: settlement.porchLightPosition, range: 6, color: [1, 0.8, 0.4], intensity: 18 }]);
      selectParticles(Number(countSelect.value));
      engine.render({ delta: 0 });
      await runtime.gpu!.queue.onSubmittedWorkDone();
      if (disposed) return;
      startup.phase = 'complete';
      setPlaying(playing);
    } catch (error) {
      if (disposed) return;
      startup.phase = 'detail-failed';
      status.textContent = `World ready. Extra detail could not load: ${String(error)}`;
    }
    Object.assign(window, {
      sandbox: {
        engine,
        // The shot tool's time of day (tools/shot shot.page.hour): the hours the sky draws.
        hour: (hours: number) => {
          sky.options.hours = hours;
        },
        stats,
        state,
        actions,
        camera,
        cameraDelta,
        timing,
        sky,
        water,
        shadows,
        lights,
        procedural,
        readiness,
        get particles() {
          return particles;
        },
        dispose,
      },
    });
    watchQuality();
  } catch (error) {
    dispose();
    throw error;
  }
}

function fail(error: unknown): void {
  document.body.classList.add('failed');
  controls.disabled = true;
  explore.disabled = true;
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
  explore.textContent = 'World unavailable';
  status.textContent = message.includes('generated metal:')
    ? 'A GPU shader could not compile. Open technical error details below.'
    : message;
  element('error-message').textContent = message;
  element('error-details').hidden = false;
  console.error(message);
}
void boot().catch((error) => {
  if (!(error instanceof DOMException && error.name === 'AbortError')) fail(error);
});
