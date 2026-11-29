// Eye and skin close up: an eyeball 24 mm across with eye() (refracted, layered iris; limbal ring; veins; tear film
// and meniscus) in lids of skin({radius}) (Burley's profile, per-colour mean free paths of measured skin), lit by a
// studio environment and one key light. The lid margins are the eye()'s own default heights, so its lid shading lines
// up with the skin. Sliders move the view (the iris parallax), the light (the red past the terminator) and the pupil.
import { Engine } from '@margoengine/core';
import { PbrMaterial, createMesh } from '@margoengine/materials';
import { eye } from '@margoengine/materials/eye';
import { skin, skinColor, skinMeanFreePath, skinRoughness } from '@margoengine/materials/skin';
import { sphereGeometry } from '@margoengine/geometry';
import { parametricGeometry } from '@margoengine/geometry/extras';
import { Environment, EnvironmentLighting, loadEnvironmentImage } from '@margoengine/environment';
import { demoStatus } from './demo-status.ts';

declare global {
  interface Window {
    eyeSkin?: { frames: number; set(view: number, light: number): void };
  }
}

const canvas = document.querySelector<HTMLCanvasElement>('#viewport')!,
  status = document.querySelector<HTMLParagraphElement>('#status')!,
  field = (id: string) => document.querySelector<HTMLInputElement & HTMLSelectElement>(`#${id}`)!;
const page = demoStatus(canvas, status);
const R = 0.012; // the eyeball's radius, metres

// The lids: a skin surface from the eye's margins (upper 0.375 + -0.4 s^2, lower -0.45 + 0.3 s^2 radii, eye()'s
// defaults) out to the face, hugging the ball at 1.04 R and standing out in a fold 2 mm thick.
const upper = (s: number) => 0.375 - 0.4 * s * s,
  lower = (s: number) => -0.45 + 0.3 * s * s,
  corner = Math.sqrt((0.375 + 0.45) / 0.7);
function lids(u: number, v: number, out: [number, number, number]) {
  const a = u * 2 * Math.PI,
    s = corner * Math.cos(a),
    y = Math.sin(a) >= 0 ? upper(s) : lower(s),
    hug = 1.04,
    z0 = Math.sqrt(Math.max(hug * hug - s * s - y * y, 0)),
    spread = 1 + 1.9 * v,
    x1 = s * spread,
    up = Math.max(Math.sin(a), 0),
    down = Math.max(-Math.sin(a), 0),
    y1 = y * spread + (0.5 * up - 0.35 * down) * v,
    // The face falls away from the lid margin to a plane 0.35 R in front of the eye's centre.
    t = v * v * (3 - 2 * v),
    z1 = z0 * (1 - t) + 0.35 * t + (0.2 * up + 0.12 * down) * Math.sin(Math.PI * Math.min(v * 2.4, 1));
  out[0] = x1 * R;
  out[1] = y1 * R;
  out[2] = z1 * R;
}

try {
  const engine = await Engine.create(canvas, {
    camera: { position: [0, 0, 0.09], target: [0, 0, 0], fov: 30, near: 0.005, far: 10 },
  });
  const environment = await Environment.attach(
    engine,
    await loadEnvironmentImage('/examples/assets/skinning-ik-workshop.hdr'),
  );
  const lighting = EnvironmentLighting.attach(engine, environment);
  const albedo = skinColor(),
    features = {
      radius: skin({ radius: skinMeanFreePath.map((mm) => mm / 1000) as [number, number, number], albedo }),
      published: skin(),
    },
    face = new PbrMaterial({
      color: [...albedo, 1],
      roughness: skinRoughness.eyes,
      side: 'double',
      features: [features.radius],
    }),
    iris = eye({ irisColor: [0.17, 0.27, 0.36], pupil: 0.32 });
  const ball = createMesh(
      engine,
      sphereGeometry(R, 192, 128),
      new PbrMaterial({
        color: [0.82, 0.78, 0.74, 1],
        roughness: 0.35,
        features: [iris],
      }),
    ),
    skinMesh = createMesh(engine, parametricGeometry(lids, 256, 96), face);
  lighting.add(ball);
  lighting.add(skinMesh);
  const set = (view: number, light: number) => {
    const a = (view * Math.PI) / 180,
      b = (light * Math.PI) / 180;
    engine.camera.position = [0.065 * Math.sin(a), 0.003, 0.065 * Math.cos(a)];
    engine.lighting.direction.set([Math.sin(b), 0.45, Math.cos(b), 3]);
  };
  const update = () => {
    set(+field('view').value, +field('light').value);
    iris.pupil = +field('pupil').value / 100;
    const want = features[field('profile').value as 'radius' | 'published'];
    if (face.features[0] !== want) face.features = [want];
  };
  for (const id of ['view', 'light', 'pupil', 'profile']) field(id).addEventListener('input', update);
  update();
  window.eyeSkin = { frames: 0, set };
  engine.start();
  page.ready('Move the sliders: view, light, skin profile, pupil.');
} catch (cause) {
  page.error(cause);
}
