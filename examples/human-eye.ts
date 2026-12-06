// A human eye, close up, from Margo packages only. The eyeball carries eye() (refracted, layered iris, limbal ring, tear
// film), turned by `follow` so its mesh stays put under the lids; @margoengine/humans/eye-region gives the skin, the
// caruncle, the conjunctiva, the tear meniscus, the lashes and the brow hairs, and eyeRegionSkinMaps the skin's colour,
// relief, roughness and thickness; skin() lights it with a diffusion profile, its GPU micro-relief and the sebum's
// beaded highlight; hair() lights the lashes and brows. A portrait studio's softboxes light it, with shadow maps and a
// little bloom. The eye looks where the pointer is (or wanders on its own with saccades), blinks on its own, and the
// pupil follows the Light slider with its reflex and breathes (hippus), from @margoengine/humans/pupil.
import { Engine } from '@margoengine/core';
import { PbrMaterial, createMesh } from '@margoengine/materials';
import { eye } from '@margoengine/materials/eye';
import { irisTexture, irisTextureAsync, scleraTexture, type IrisPreset } from '@margoengine/materials/iris';
import { skin, skinTones, type SkinTone } from '@margoengine/materials/skin';
import { hair, melaninAbsorption } from '@margoengine/materials/hair';
import { eyeRegion, eyeRegionFov, eyeRegionSkinMaps, eyeballGeometry } from '@margoengine/humans/eye-region';
import { blinkCurve } from '@margoengine/humans/blink';
import { pupil as pupilReflex } from '@margoengine/humans/pupil';
import { Environment, EnvironmentLighting } from '@margoengine/environment';
import { studio } from '@margoengine/environment/studio';
import { Shadows } from '@margoengine/shadows';
import { Bloom } from '@margoengine/post/bloom';
import { warmUp } from '@margoengine/quality/warm';
import { demoStatus } from './demo-status.ts';

declare global {
  interface Window {
    humanEye?: { frames: number; pose(gazeX: number, gazeY: number, blink: number): void; hold: boolean };
  }
}

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!,
  status = document.querySelector<HTMLElement>('#status')!,
  readouts = document.querySelector<HTMLElement>('#readouts')!,
  page = demoStatus(canvas, status);
const R = 0.012;
try {
  const starting = Engine.create(canvas, {
    antialias: true,
    powerPreference: 'high-performance',
    camera: { position: [0.001, 0.0018, 0.084], target: [0, 0.0018, 0.008], fov: 25, near: 0.01, far: 2 },
  });
  // A failed start is reported where it is awaited, below, not as unhandled while the bakes run.
  starting.catch(() => undefined);
  // The skin, sclera and iris bake on the CPU while the GPU device starts: a turn between bakes lets it move on.
  const turn = () => new Promise((done) => setTimeout(done, 0)),
    // ?tone= picks one of the measured skin tones (veryLight, light, intermediate, tan, brown, dark).
    tone = new URLSearchParams(location.search).get('tone'),
    physiology =
      tone && tone in skinTones
        ? { ...skinTones[tone as SkinTone] }
        : { melanin: 0.016, melaninBlend: 0.66, hemoglobin: 0.0082, oxygenation: 0.78 },
    region = eyeRegion({ side: 'left' });
  await turn();
  const maps = eyeRegionSkinMaps({ physiology });
  await turn();
  // The sclera turns with the eye: eye() draws it in its own frame, which follow() moves.
  const sclera = scleraTexture({ side: 'left' });
  await turn();
  const firstIris = irisTexture({ preset: 'blue', seed: 5 });
  const engine = await starting;
  engine.scene.background = '#0d0c0e';
  // A portrait studio: a large key softbox high to the left, a cool fill above, a small rim on the right, a warm floor
  // bounce and a back light.
  const environment = await Environment.attach(
    engine,
    studio({
      width: 512,
      floor: [0.08, 0.07, 0.07],
      walls: [0.16, 0.15, 0.16],
      ceiling: [0.28, 0.27, 0.29],
      lights: [
        {
          direction: [-0.56, 0.56, 0.78],
          width: 0.42,
          height: 0.44,
          intensity: 11.5,
          color: [1, 0.98, 0.95],
          softness: 0.52,
        },
        {
          direction: [-0.18, 0.68, 0.72],
          width: 0.92,
          height: 0.58,
          intensity: 2.8,
          color: [0.92, 0.96, 1],
          softness: 0.62,
        },
        {
          direction: [0.62, 0.34, 0.78],
          width: 0.16,
          height: 0.18,
          intensity: 5.5,
          color: [0.9, 0.95, 1],
          softness: 0.48,
        },
        // The bounce is a broad, dim glow fading in from its edges: a bright card with a hard top edge stood in the
        // cornea as a grey slab across the pupil whenever the eye looked down.
        { direction: [0.06, -0.8, 0.6], width: 1.4, height: 0.8, intensity: 1.7, color: [1, 0.86, 0.75], softness: 1 },
        {
          direction: [0.88, 0.35, -0.35],
          width: 0.42,
          height: 0.85,
          intensity: 2.2,
          color: [1, 0.92, 0.84],
          softness: 0.48,
        },
      ],
    }),
  );
  const lighting = EnvironmentLighting.attach(engine, environment);
  engine.lighting.direction.set([-0.52, 0.48, 0.86, 2.55]);
  engine.lighting.radiance.set([1, 0.96, 0.92, 0.19]);
  const shadows = Shadows.attach(engine, { resolution: 2048 });
  Bloom.attach(engine, { threshold: 1.35, strength: 0.14, radius: 0.38 });

  const face = new PbrMaterial({
      color: [1, 1, 1, 1],
      map: maps.map,
      normalMap: maps.normalMap,
      normalScale: 0.56,
      roughness: 1,
      roughnessMap: maps.roughnessMap,
      subsurface: 0.54,
      subsurfaceColor: [1, 0.2, 0.1],
      subsurfaceThickness: 1,
      subsurfaceThicknessMap: maps.thicknessMap,
      features: [
        skin({ ...physiology, thickness: 0.0024, micro: 1, microSpace: 'uv1', poreMap: maps.poreMap, fuzz: 0.5 }),
      ],
    }),
    caruncle = new PbrMaterial({
      color: [0.42, 0.14, 0.13, 1],
      roughness: 0.1,
      clearcoat: 0.92,
      clearcoatRoughness: 0.03,
      subsurface: 0.55,
      subsurfaceColor: [1, 0.18, 0.12],
      subsurfaceThickness: 0.5,
    }),
    conjunctiva = new PbrMaterial({
      color: [0.28, 0.08, 0.08, 1],
      roughness: 0.12,
      clearcoat: 0.85,
      clearcoatRoughness: 0.05,
      subsurface: 0.45,
      subsurfaceColor: [1, 0.18, 0.12],
      subsurfaceThickness: 0.55,
    }),
    tear = new PbrMaterial({
      color: [1, 0.98, 0.99, 0.12],
      roughness: 0.008,
      clearcoat: 1,
      clearcoatRoughness: 0.005,
      transparent: true,
      ior: 1.337,
    }),
    strands = hair({
      direction: 'v',
      absorption: melaninAbsorption(4.2, 0.25),
      shift: 0.08,
      width: 0.14,
      roughness: 0.3,
      specular: 0.65,
      strands: 220,
    }),
    lashMaterial = new PbrMaterial({ color: [0.022, 0.016, 0.012, 1], roughness: 0.34, features: [strands] }),
    browMaterial = new PbrMaterial({ color: [0.085, 0.056, 0.036, 1], roughness: 0.36, features: [strands] });
  let yaw = 0,
    pitch = 0;
  // The ball turns inside the head as the region was posed: region.turn, yaw then the gaze, up positive.
  const follow = () => region.turn;
  const iris = eye({
    ...firstIris,
    scleraMap: sclera.map,
    scleraNormalMap: sclera.normalMap,
    scleraNormalScale: 0.24,
    pupil: 0.3,
    lid: { ...region.lid },
    lowerLid: { ...region.lowerLid },
    follow,
    // The lids stay in the head while the ball turns, so their shading reads the head frame.
    lidFollow: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  });
  let picture = firstIris,
    baking: AbortController | undefined;
  const ballMaterial = new PbrMaterial({
    color: [1, 1, 1, 1],
    roughness: 0.11,
    subsurface: 0.22,
    subsurfaceColor: [0.96, 0.38, 0.28],
    subsurfaceThickness: 0.65,
    features: [iris],
  });
  const ball = createMesh(engine, eyeballGeometry(R), ballMaterial),
    skinMesh = createMesh(engine, region.skin, face),
    caruncleMesh = createMesh(engine, region.caruncle, caruncle),
    conjunctivaMesh = createMesh(engine, region.conjunctiva, conjunctiva),
    tearMesh = createMesh(engine, region.meniscus, tear, { renderOrder: 4 }),
    lashMesh = createMesh(engine, region.lashes, lashMaterial),
    browMesh = createMesh(engine, region.brows, browMaterial);
  for (const m of [ball, skinMesh, caruncleMesh, conjunctivaMesh, tearMesh, lashMesh, browMesh]) lighting.add(m);
  shadows.add(ball, { castShadow: false, receiveShadow: true });
  for (const m of [skinMesh, caruncleMesh, lashMesh, browMesh]) shadows.add(m);

  // Gaze: the pointer, or fixations joined by saccades (peak speed by the main sequence, about 400 to 500 deg/s for
  // 10 to 20 degrees), with small drift between them.
  let targetYaw = 0,
    targetPitch = 0,
    auto = true,
    slow = 1,
    blinkStart = -10,
    nextBlink = 2,
    nextFix = 1.2,
    clock = 0,
    hold = false;
  const rand = (a: number, b: number) => a + Math.random() * (b - a);
  // The eye follows the pointer while it moves; Auto Gaze's own glances come back 2.5 s after it stops.
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    targetYaw = ((e.clientX - r.left) / r.width - 0.5) * 0.8;
    targetPitch = -((e.clientY - r.top) / r.height - 0.5) * 0.5;
    nextFix = clock + 2.5;
  });
  const blink = () => {
    blinkStart = clock;
  };
  canvas.addEventListener('click', blink);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') blink();
    if (e.key === 'h' || e.key === 'H') document.querySelector<HTMLElement>('#hud')!.hidden ^= 1 as never;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-iris]').forEach((b) =>
    b.addEventListener('click', () => {
      // The new iris bakes a slice at a time while the eye keeps moving, then swaps in on the same eye: no new shader.
      document.querySelectorAll('[data-iris]').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      baking?.abort();
      const stop = new AbortController();
      baking = stop;
      irisTextureAsync({ preset: b.dataset.iris as IrisPreset, seed: 5, signal: stop.signal }).then(
        (next) => {
          const old = picture;
          iris.irisMap = next.irisMap;
          picture = next;
          old.dispose();
        },
        (cause) => {
          if (!stop.signal.aborted) page.error(cause);
        },
      );
    }),
  );
  document.querySelector('#btn-blink')!.addEventListener('click', blink);
  const autoButton = document.querySelector<HTMLButtonElement>('#btn-auto')!;
  autoButton.addEventListener('click', () => {
    auto = !auto;
    autoButton.textContent = `Auto Gaze: ${auto ? 'On' : 'Off'}`;
    autoButton.setAttribute('aria-pressed', String(auto));
  });
  // The light the eye sees, 0.1 to 10,000 cd/m^2 on a log slider: the pupil follows with its reflex (humans/pupil).
  const reflex = pupilReflex({ luminance: 100 }),
    lightInput = document.querySelector<HTMLInputElement>('#light')!,
    lightValue = document.querySelector<HTMLElement>('#light-value')!;
  lightInput.addEventListener('input', () => {
    const luminance = 10 ** Number(lightInput.value);
    reflex.luminance = luminance;
    lightValue.textContent = `${luminance < 10 ? luminance.toFixed(1) : Math.round(luminance)} cd/m²`;
  });
  const slowButton = document.querySelector<HTMLButtonElement>('#btn-slow')!;
  slowButton.addEventListener('click', () => {
    slow = slow === 1 ? 0.25 : 1;
    slowButton.setAttribute('aria-pressed', String(slow !== 1));
  });

  let last = performance.now(),
    frames = 0,
    shown = [NaN, NaN, NaN],
    lastBlink = 0,
    flex = 0,
    flexSpeed = 0;
  const pose = (b: number, dt: number) => {
    // The lashes lag a blink a little and spring back (a damped spring driven by the lid's speed).
    const speed = dt > 0 ? (b - lastBlink) / dt : 0;
    lastBlink = b;
    flexSpeed += (-speed * 0.035 - flex * 240 - flexSpeed * 18) * dt;
    flex = Math.max(-0.22, Math.min(0.22, flex + flexSpeed * dt));
    region.pose({ blink: b, gaze: pitch, yaw, flex, lag: b > 0.1 && b < 0.9 ? 0.08 : 0 });
    for (const [mesh, g] of [
      [skinMesh, region.skin],
      [tearMesh, region.meniscus],
      [lashMesh, region.lashes],
      [browMesh, region.brows],
    ] as const)
      mesh.setGeometry(g);
    iris.lidHeight = region.lidHeight;
    iris.lowerLidHeight = region.lowerLidHeight;
  };
  // A wide window narrows the view so its corners stay on the skin sheet.
  const fit = () => {
    engine.camera.fov = eyeRegionFov(engine.canvas.clientWidth / Math.max(1, engine.canvas.clientHeight));
  };
  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000) * slow;
    last = now;
    fit();
    if (!hold) {
      clock += dt;
      if (auto && clock > nextFix) {
        targetYaw = rand(-0.3, 0.3);
        targetPitch = rand(-0.12, 0.18);
        nextFix = clock + rand(0.6, 2.6);
      }
      if (clock > nextBlink) {
        blinkStart = clock;
        nextBlink = clock + rand(2.2, 5.5);
      }
      const step = Math.min(1, dt * 28);
      yaw += (targetYaw - yaw) * step;
      pitch += (targetPitch - pitch) * step;
    }
    // The pupil's light reflex and its hippus.
    reflex.update(dt);
    iris.pupil = reflex.share();
    const b = hold ? shown[2] : blinkCurve(clock - blinkStart);
    if (b !== shown[2] || pitch !== shown[1] || yaw !== shown[0] || Math.abs(flex) > 1e-4) {
      pose(b, dt);
      shown = [yaw, pitch, b];
    }
    frames++;
    if (window.humanEye) window.humanEye.frames = frames;
    if (frames % 15 === 0)
      readouts.textContent = `Gaze ${((yaw * 180) / Math.PI).toFixed(1)}° / ${((pitch * 180) / Math.PI).toFixed(1)}° · Blink ${Math.round(b * 100)}% · Pupil ${(iris.pupil * 11.6).toFixed(1)} mm`;
    requestAnimationFrame(tick);
  };
  window.humanEye = {
    frames: 0,
    get hold() {
      return hold;
    },
    set hold(v: boolean) {
      hold = v;
    },
    pose(gx: number, gy: number, b: number) {
      hold = true;
      yaw = targetYaw = gx;
      pitch = targetPitch = gy;
      flex = flexSpeed = 0;
      shown = [gx, gy, b];
      pose(b, 0);
    },
  };
  pose(0, 0);
  // Every pipeline compiles off the main thread before the first frame shows, so a cold shader cache does not freeze it.
  await warmUp(engine);
  engine.start();
  requestAnimationFrame(tick);
  document.querySelector<HTMLElement>('#hud')!.hidden = false;
  page.ready('Move the pointer to steer the eye · click or Space to blink · H hides this');
} catch (cause) {
  page.error(cause);
}
