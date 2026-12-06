// The `moving` evidence of a probe (docs/shots.md, Look checks): the frame after the probe and each pixel's motion to it,
// for headless/look's shimmerMoving (T4) and motionBlur (T8). The motion is the camera's alone (the world held still), made
// from the page's `depth` mask, the probe's eye and the view-projection of the probe and of the next frame.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePNG } from '@margoengine/headless/compare';
import { depthFromDistance, relativeViewProjections, reprojectionMotion } from '@margoengine/headless/look';

/**
 * reprojectionMotion of a frame's NDC depth from its view-projection `from` (made at `fromEye`) to `to` (at `toEye`),
 * with both matrices moved to the first eye when both eyes are known, so the float32 rounding of far-from-origin
 * matrices reads as no motion (KB-SHOT-SUBVEL1).
 */
const reproject = (ndc, from, fromEye, to, toEye, width, height) => {
  if (!fromEye || !toEye) return reprojectionMotion(ndc, from, to, width, height);
  const pair = relativeViewProjections(from, fromEye, to, toEye);
  return reprojectionMotion(ndc, pair.viewProjection, pair.nextViewProjection, width, height);
};

/** How far away, in metres, a pixel with no geometry and no sea is taken to be (a sky): far enough to move only with the camera's turn. */
export const SKY_DISTANCE = 5000;

/**
 * The distance to the eye of each pixel of a `depth` mask that holds exp(-distance / scale): 0 where nothing is drawn.
 * `value` holds the mask's floats (the shot tool's `depth.f32`); without it `data` is the 8-bit grey RGBA of the PNG,
 * which puts every distance below scale / 510 on 255 (no distance) and steps far ground by metres. Returns a
 * Float32Array, 0 for no geometry.
 * @param {{ width: number, height: number, data?: Uint8Array, value?: Float32Array }} mask
 * @param {number} scale metres
 */
export function distanceFromNearness(mask, scale) {
  const distance = new Float32Array(mask.width * mask.height);
  for (let i = 0; i < distance.length; i++) {
    const nearness = mask.value ? mask.value[i] : mask.data[i * 4] / 255;
    if (nearness > 0 && nearness < 1) distance[i] = -scale * Math.log(nearness);
  }
  return distance;
}

/** `count` float32 values of a file, little-endian as the page's and this machine's are. */
const readFloats = (file, count) => {
  const bytes = readFileSync(file);
  if (bytes.byteLength !== count * 4)
    throw new RangeError(`${file} holds ${bytes.byteLength} bytes, not ${count * 4}; render the shot again`);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};

/** A frame's NDC depth from its depth mask (PNG and, when kept, floats) and its water mask, files of the shot folder. */
async function ndcOf({ out, png, floats, waterPng, eye, viewProjection, shot }) {
  const decode = async (file) => decodePNG(new Uint8Array(readFileSync(join(out, file)))),
    depth = await decode(png),
    water = waterPng ? await decode(waterPng) : null,
    exact = floats && existsSync(join(out, floats)) ? readFloats(join(out, floats), depth.width * depth.height) : null,
    distance = distanceFromNearness(exact ? { ...depth, value: exact } : depth, shot.moving.depthScale);
  return {
    width: depth.width,
    height: depth.height,
    distance,
    ndc: depthFromDistance(distance, eye, viewProjection, depth.width, depth.height, {
      far: SKY_DISTANCE,
      ...(water && shot.horizon ? { water: water.data.filter((_, i) => i % 4 === 0), plane: shot.horizon.y } : {}),
    }),
  };
}

const writeMotion = (out, file, motion) =>
  writeFileSync(join(out, file), Buffer.from(motion.data.buffer, motion.data.byteOffset, motion.data.byteLength));

/** Each pixel's distance in metres as shimmerMoving reads it: a pixel with no geometry is the sky, SKY_DISTANCE off. */
const writeDistance = (out, file, distance) =>
  writeMotion(out, file, { data: distance.map((d) => (d > 0 ? d : SKY_DISTANCE)) });

/**
 * Writes `probes/<name>.next.png` and `probes/<name>.motion.f32` (little-endian float32, x then y per pixel, the
 * frame's size) into the shot folder and returns the manifest's `moving` entry. With `next` (the next frame's eye and
 * its `depth` and `water` mask records, {file, exact}) it also writes `probes/<name>.back.f32`, each pixel of the next
 * frame's motion back to the probe, for shimmerMoving's forward-backward occlusion test. With `velocity` and
 * `next.velocity` (TAA's, as the shot tool records it) it writes `probes/<name>.velocity.f32` and
 * `probes/<name>.next-velocity.f32`, the engine's own motion of each pixel of the probe and of the next frame, in pixels;
 * with `previousViewProjection` (and the next frame's), the camera each one's last draw step began at, the velocity's
 * camera part over that step becomes the camera's motion over the frame interval (velocityInPixels); with each
 * matrix's eye (`eye`, `previousEye`, `next.eye`) every reprojection is made relative to the eye (KB-SHOT-SUBVEL1).
 * With the next frame's `flame` mask record it copies it to `probes/<name>.next-flame.png`.
 * With `next` it also writes `probes/<name>.distance.f32` and `probes/<name>.next-distance.f32`, each pixel's distance
 * from the eye in metres (float32, SKY_DISTANCE where nothing is drawn), for shimmerMoving's parallax blur reach.
 * @param {{ out: string, name: string, nextFile: string, next?: { eye?: number[], depth?: { file: string, exact?: string }, water?: { file: string }, flame?: { file: string }, velocity?: { file: string, jitter: number[], scale: number }, previousViewProjection?: number[], previousEye?: number[] }, velocity?: { file: string, jitter: number[], scale: number }, eye: number[], viewProjection: number[], nextViewProjection: number[], previousViewProjection?: number[], previousEye?: number[], shot: { moving: { depthScale: number }, horizon: { y: number } | null, aovs: string[] } }} options
 */
export async function writeMoving({
  out,
  name,
  nextFile,
  next,
  velocity,
  eye,
  viewProjection,
  nextViewProjection,
  previousViewProjection,
  previousEye,
  shot,
}) {
  const water = shot.aovs.includes('water'),
    { ndc, width, height, distance } = await ndcOf({
      out,
      png: `probes/${name}.depth.png`,
      floats: `probes/${name}.depth.f32`,
      waterPng: water ? `probes/${name}.water.png` : null,
      eye,
      viewProjection,
      shot,
    }),
    motion = reproject(ndc, viewProjection, eye, nextViewProjection, next?.eye, width, height);
  copyFileSync(join(out, nextFile), join(out, 'probes', `${name}.next.png`));
  writeMotion(out, `probes/${name}.motion.f32`, motion);
  const entry = { next: `probes/${name}.next.png`, motion: `probes/${name}.motion.f32` };
  if (!next?.eye || !next.depth?.file) return entry;
  const after = await ndcOf({
    out,
    png: next.depth.file,
    floats: next.depth.exact,
    waterPng: water ? next.water?.file : null,
    eye: next.eye,
    viewProjection: nextViewProjection,
    shot,
  });
  const back = reproject(after.ndc, nextViewProjection, next.eye, viewProjection, eye, width, height);
  writeMotion(out, `probes/${name}.back.f32`, back);
  // Both frames' distances, so the blur reach takes a surface the camera alone moves as smearing only over what lies a
  // depth step behind it (KB-LOOK-TV-POOLFAILS1).
  writeDistance(out, `probes/${name}.distance.f32`, distance);
  writeDistance(out, `probes/${name}.next-distance.f32`, after.distance);
  const moved = {
    ...entry,
    back: `probes/${name}.back.f32`,
    distance: `probes/${name}.distance.f32`,
    nextDistance: `probes/${name}.next-distance.f32`,
  };
  // The next frame's flame mask (the page's `flame` AOV), so shimmerMoving leaves out a pixel that lands on a flame
  // (KB-LOOK-TV-FLAMEMASK1).
  if (next.flame?.file) {
    copyFileSync(join(out, next.flame.file), join(out, 'probes', `${name}.next-flame.png`));
    moved.nextFlame = `probes/${name}.next-flame.png`;
  }
  // Each velocity's own camera part, over its last draw step, is taken out and the camera's motion over the frame
  // interval put in (`camera`), when the probe's record holds the camera that step began at.
  const cameraOf = (frame, from, fromEye, to, toEye, frameMotion) =>
    from ? { step: reproject(frame, to, toEye, from, fromEye, width, height), frame: frameMotion } : undefined;
  if (velocity?.file) {
    writeMotion(
      out,
      `probes/${name}.velocity.f32`,
      velocityInPixels(
        out,
        velocity,
        width,
        height,
        cameraOf(ndc, previousViewProjection, previousEye, viewProjection, eye, motion),
      ),
    );
    moved.velocity = `probes/${name}.velocity.f32`;
  }
  if (next.velocity?.file) {
    const turned = { width, height, data: back.data.map((d) => -d) };
    writeMotion(
      out,
      `probes/${name}.next-velocity.f32`,
      velocityInPixels(
        out,
        next.velocity,
        width,
        height,
        cameraOf(after.ndc, next.previousViewProjection, next.previousEye, nextViewProjection, next.eye, turned),
      ),
    );
    moved.nextVelocity = `probes/${name}.next-velocity.f32`;
  }
  return moved;
}

/**
 * The engine's own motion of each pixel of a frame, from the shot tool's record of TAA's velocity ({file, jitter,
 * scale}: uv over the last sub-frame step, x then y a pixel, the jitter difference in it): (velocity - jitter) times
 * the frame's size and `scale`, pixels over one frame interval, as `motion` is.
 *
 * Scaling the last step to a frame holds only for a camera at an even speed: an eased camera moves at another speed
 * over that step than over the frame interval `motion` spans, so a still surface showed a velocity 0.35 px off its
 * motion on the rail line (14.2 against 14.55 px, the camera still speeding up), most of `animatedAt`'s half pixel
 * (KB-LOOK-TV-POOLFAILS1). With `camera` ({step, frame}: the camera's own motion of each pixel back over that step,
 * from the frame's depth and the camera the step began at, and its motion over the frame interval) the velocity's
 * camera part is replaced: (velocity - jitter + step) times the size and `scale`, plus `frame`. What is left beside
 * `frame` is then the surface's own motion alone, the engine's velocity minus the engine's camera over the same step.
 * @param {string} out
 * @param {{ file: string, jitter: number[], scale: number }} velocity
 * @param {number} width
 * @param {number} height
 * @param {{ step: { data: Float32Array }, frame: { data: Float32Array } }} [camera]
 */
export function velocityInPixels(out, { file, jitter, scale }, width, height, camera) {
  const uv = readFloats(join(out, file), width * height * 2),
    data = new Float32Array(uv.length);
  for (let i = 0; i < width * height; i++) {
    data[i * 2] = (uv[i * 2] - jitter[0]) * width * scale;
    data[i * 2 + 1] = (uv[i * 2 + 1] - jitter[1]) * height * scale;
    if (!camera) continue;
    data[i * 2] += camera.step.data[i * 2] * scale + camera.frame.data[i * 2];
    data[i * 2 + 1] += camera.step.data[i * 2 + 1] * scale + camera.frame.data[i * 2 + 1];
  }
  return { width, height, data };
}
