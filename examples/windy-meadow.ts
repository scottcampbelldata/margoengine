import { createStage } from 'margoengine';
import { GrassField } from '@margoengine/creative/grass';
import { OrbitControls } from '@margoengine/controls';
import { Bloom } from '@margoengine/post/bloom';
import { PostStack } from '@margoengine/post/stack';
import { Tonemap } from '@margoengine/tonemap';
import { NightVision } from '@margoengine/tonemap/night';
import { submitPrincipalScene } from '@margoengine/post/scene-fade';
import { engineRuntime } from '@margoengine/core/extension';
import { Sky } from '@margoengine/sky/base';
import { bruneton } from '@margoengine/sky/bruneton';
import { clouds } from '@margoengine/sky/clouds';
import { lighting } from '@margoengine/sky/lighting';
import { ExposureMeter, NIGHT_COMPENSATION } from '@margoengine/sky/scenes';
import { sceneSamples } from '../packages/shared/quality.js';
import { applyQualityTier, paceEngine, redrawAfterRestore, watchQuality } from '@margoengine/quality';
import { demoStatus } from './demo-status.ts';
const qualityTier = applyQualityTier();

const error = document.querySelector<HTMLElement>('#error')!,
  status = document.querySelector<HTMLElement>('#status')!;
const page = demoStatus(document.querySelector<HTMLElement>('#viewport')!, status, error);
const abort = new AbortController();
let dispose = () => abort.abort();
window.addEventListener('pagehide', () => dispose(), { once: true });
try {
  const stage = await createStage('#viewport', {
    backend: 'webgpu',
    controls: false,
    autoStart: false,
    label: 'Wind-blown meadow with adjustable daylight, clouds and floating seeds',
    camera: { position: [18, 4, 22], target: [0, 1.2, 0], far: 300 },
    onError: (value) => {
      page.error(value);
    },
  });
  dispose = () => stage.dispose();
  if (abort.signal.aborted) {
    stage.dispose();
    abort.signal.throwIfAborted();
  }
  paceEngine(stage.engine);
  const controls = new OrbitControls(stage.engine.camera, stage.canvas);
  controls.minDistance = 3;
  controls.maxDistance = 65;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.saveState();
  stage.use({
    name: 'meadow-controls',
    setup() {},
    dispose: () => {
      controls.dispose();
      abort.abort();
    },
  });
  // Exposed as a light meter reads the scene, not by a figure set by eye: sky/scenes ExposureMeter reads the light on
  // level ground each frame and sets the tonemap, NIGHT_COMPENSATION (two stops) under it by night, the day-for-night
  // practice, blended in by the sky's night factor so dusk has no step (KB-SKY-NIGHTFLOOR1). The page's exposure slider
  // is stops from that reading. By night the meter keys NightVision to the light a scene unit stands for, so the moonlit
  // meadow shows as a dark-adapted eye sees it (rod grey-blue, reds dark) and the day is left as it is.
  const post = new Bloom({ strength: 0.15, threshold: 1.2 }),
    nightVision = new NightVision({ fov: () => stage.engine.camera.fov }),
    tonemap = new Tonemap({ curve: 'agx', extensions: [nightVision] });
  PostStack.attach(stage.engine, [post, tonemap]);
  const sky = Sky.attach(
    stage.engine,
    {
      model: 'bruneton',
      hours: 16,
      timeScale: 0,
      turbidity: 3,
      exposure: -0.35,
      clouds: { coverage: 0.38, speed: 8 },
      lighting: {
        // The day at 3, the night on the lux scale (KB-SKY-AUTOSCALE1), lit by the sky's own measured moon.
        intensity: 'auto',
        dayIntensity: 3,
        color: [1, 0.97, 0.9],
        moon: {},
        // The night's floor is the dark sky's own light (KB-SKY-NIGHTFLOOR1): the moon lights the meadow, not a blue
        // set by eye (it was [0.02, 0.04, 0.09], about 0.28 lux, over the moon).
        ambient: { day: [0.14, 0.19, 0.24], night: 'measured' },
      },
    },
    { bruneton, clouds, lighting },
  );
  const meter = ExposureMeter.attach(stage.engine, sky, tonemap, { night: NIGHT_COMPENSATION, nightVision });
  stage.box({ size: [60, 0.12, 60], position: [0, -0.07, 0], color: '#34451f', roughness: 1 });
  const speed = document.querySelector<HTMLInputElement>('#speed')!,
    strength = document.querySelector<HTMLInputElement>('#strength')!;
  const density = document.querySelector<HTMLSelectElement>('#density')!,
    seeds = document.querySelector<HTMLInputElement>('#seeds')!;
  const mobile = sceneSamples() === 1,
    light = (globalThis as { margoLow?: number }).margoLow;
  watchQuality();
  if (mobile) density.value = '35000';
  document.querySelector<HTMLDetailsElement>('#settings')!.open = !matchMedia('(max-width:600px)').matches;
  document.querySelector<HTMLElement>('#quality')!.textContent =
    qualityTier === 'phone'
      ? 'Mobile · 1× MSAA · DPR capped at 1'
      : !mobile
        ? 'Desktop · 4× MSAA · DPR capped at 1'
        : light
          ? `Desktop light · 1× MSAA · DPR capped at ${light}`
          : 'Desktop light · 1× MSAA · DPR capped at 1';
  let meadow: GrassField;
  const render = () => stage.engine.render({ delta: 0 });
  const populate = () => {
    const time = meadow?.windTime ?? 0;
    meadow?.dispose();
    meadow = GrassField.attach(stage.engine, {
      blades: Number(density.value),
      area: [60, 60],
      bladeHeight: 1.2,
      windSpeed: speed.valueAsNumber,
      windStrength: strength.valueAsNumber,
      drawDistance: 90,
      spores: seeds.checked,
    });
    meadow.windTime = time;
    status.textContent = `WebGPU · ${meadow.blades.toLocaleString('en-US')} blades${seeds.checked ? ' · 240 seeds' : ''}`;
    render();
  };
  populate();
  for (const input of [density, seeds]) input.addEventListener('change', populate, { signal: abort.signal });
  for (const [id, change] of [
    [
      'speed',
      (value: number) => {
        meadow.windSpeed = value;
        sky.options.clouds!.speed = (value * 8) / 1.2;
      },
    ],
    [
      'strength',
      (value: number) => {
        meadow.windStrength = value;
      },
    ],
    [
      'hours',
      (value: number) => {
        sky.options.hours = value;
      },
    ],
    [
      'clouds',
      (value: number) => {
        sky.options.clouds!.coverage = value;
      },
    ],
    [
      'bloom',
      (value: number) => {
        post.options.strength = value;
      },
    ],
    [
      'exposure',
      (value: number) => {
        meter.options.compensation = value;
      },
    ],
  ] as const) {
    const input = document.querySelector<HTMLInputElement>('#' + id)!,
      output = document.querySelector<HTMLOutputElement>('#' + id + '-value')!;
    input.addEventListener(
      'input',
      () => {
        change(input.valueAsNumber);
        output.value =
          id === 'hours' ? `${Math.floor(input.valueAsNumber)}:${input.valueAsNumber % 1 ? '30' : '00'}` : input.value;
        render();
        // Paused, nothing draws the frame after the meter's reading: meter the new light and draw once more.
        if (paused) void meter.meter({ signal: abort.signal }).then(render, () => {});
      },
      { signal: abort.signal },
    );
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)'),
    button = document.querySelector<HTMLButtonElement>('#pause')!;
  let paused = reduced.matches;
  const motion = () => {
    button.textContent = paused ? 'Resume motion' : 'Pause motion';
    button.setAttribute('aria-pressed', String(paused));
    if (paused) {
      stage.engine.stop();
      render();
    } else stage.engine.start();
  };
  button.addEventListener(
    'click',
    () => {
      paused = !paused;
      motion();
    },
    { signal: abort.signal },
  );
  reduced.addEventListener(
    'change',
    () => {
      paused = reduced.matches;
      motion();
    },
    { signal: abort.signal },
  );
  controls.addEventListener('change', () => {
    if (paused) render();
  });
  redrawAfterRestore(stage.engine, () => {
    if (paused) render();
  }); // paused, the meadow draws on demand; a restored GPU device starts empty
  document.querySelector<HTMLButtonElement>('#reset-view')!.addEventListener(
    'click',
    () => {
      controls.reset();
      render();
    },
    { signal: abort.signal },
  );
  stage.canvas.addEventListener(
    'keydown',
    (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === '+' || event.key === '-')
        stage.canvas.dispatchEvent(
          new WheelEvent('wheel', { deltaY: event.key === '+' ? -100 : 100, cancelable: true }),
        );
      else {
        controls.rotateLeft(event.key === 'ArrowLeft' ? 0.1 : event.key === 'ArrowRight' ? -0.1 : 0);
        controls.rotateUp(event.key === 'ArrowUp' ? 0.1 : event.key === 'ArrowDown' ? -0.1 : 0);
        controls.update();
      }
    },
    { signal: abort.signal },
  );
  stage.canvas.tabIndex = 0;
  stage.canvas.setAttribute('aria-describedby', 'navigation-help');
  if (import.meta.hot) import.meta.hot.dispose(() => stage.dispose());
  // One settled reading before the first picture, so it opens metered.
  render();
  await meter.meter({ signal: abort.signal });
  const readiness = await submitPrincipalScene(render, engineRuntime(stage.engine).gpu!.queue, {
    signal: abort.signal,
  });
  Object.assign(window, {
    meadowDemo: {
      stage,
      get meadow() {
        return meadow;
      },
      readiness,
      // The shot tool's time of day (tools/shot shot.page.hour): the hours the sky draws.
      hour: (hours: number) => {
        sky.options.hours = hours;
      },
    },
  });
  motion();
  page.ready();
} catch (value) {
  const leaving = abort.signal.aborted;
  dispose();
  if (!leaving) {
    status.textContent = 'Unable to start the meadow';
    page.error(value);
  }
}
