import { probeFrames } from './shot-file.mjs';

/** Derive a short capture around an authored moment. The source scene keeps its original clock and pre-roll. */
export function productionProof(input, { at, seconds = 1 } = {}) {
  const file = structuredClone(input);
  const shot = file?.shot;
  const fps = shot?.fps;
  if (!shot || !Number.isSafeInteger(fps) || fps < 1 || !(Number.isFinite(shot.seconds) && shot.seconds > 0))
    throw new TypeError('A production proof needs the source shot frame rate and running time');
  const sourceFrames = Math.round(shot.seconds * fps);
  if (sourceFrames < 3 || !Number.isFinite(seconds) || seconds <= 0)
    throw new RangeError('A production proof needs at least three source frames and a positive window');
  const centre = at ?? shot.seconds / 2;
  if (!Number.isFinite(centre) || centre < 0 || centre >= shot.seconds)
    throw new RangeError('The proof moment must be inside the source shot');
  const count = Math.min(sourceFrames, Math.max(3, Math.round(seconds * fps)));
  const first = Math.max(0, Math.min(sourceFrames - count, Math.round(centre * fps) - Math.floor(count / 2)));
  const absolute = (shot.from ?? 0) + first / fps;
  shot.id += '-proof';
  shot.from = absolute;
  shot.seconds = count / fps;
  shot.probes = { before: 0, during: Math.floor(count / 2) / fps, after: (count - 1) / fps };
  // The source's named probe bounds and comparison frame requests belong to its full cut.
  delete shot.probeLookBounds;
  delete shot.probePool;
  return { file, first, count };
}

/** Plan opening, middle and closing picture checks alongside a short moving production proof. */
export function productionPreflight(input, options) {
  const { fps, seconds, from = 0 } = input?.shot ?? {};
  const frames = Math.round(seconds * fps);
  const stillOnly = Number.isSafeInteger(fps) && fps > 0 && Number.isFinite(seconds) && (frames === 1 || frames === 2);
  const motion = stillOnly ? null : productionProof(input, options);
  const reviewFrames = { opening: 0, middle: Math.floor(frames / 2), closing: frames - 1 };
  const pictures = [];
  for (const [name, frame] of Object.entries(reviewFrames)) {
    if (motion && frame >= motion.first && frame < motion.first + motion.count) {
      const time = (frame - motion.first) / fps;
      if (!Object.values(motion.file.shot.probes).includes(time)) motion.file.shot.probes[name] = time;
      continue;
    }
    const file = structuredClone(input);
    const shot = file.shot;
    shot.id += '-preflight-' + name;
    shot.from = from + frame / fps;
    shot.seconds = 1 / fps;
    shot.probes = { [name]: 0 };
    const own = Object.entries(input.shot.probes ?? {}).find(
      ([label, time]) => Math.round(time * fps) === frame && shot.probeLookBounds?.[label],
    );
    const bounds = own && shot.probeLookBounds[own[0]];
    delete shot.probeLookBounds;
    if (bounds) shot.probeLookBounds = { [name]: bounds };
    // Still pictures have no adjoining or pooled frames; the full shot retains those checks.
    delete shot.moving;
    delete shot.probePool;
    pictures.push({ name, frame, file });
  }
  return { reviewFrames, pictures, motion };
}

/** Run the shared picture and replay checks before a film renders a full take. */
export async function verifyProductionPreflight(input, { at, captureStills, captureMotion }) {
  const plan = productionPreflight(input, { at, seconds: 0.6 });
  if (plan.pictures.length) {
    // Capture all required stills in one pass so the scene is loaded and stepped only once.
    const file = structuredClone(input);
    const shot = file.shot;
    shot.id += '-preflight';
    shot.probes = Object.fromEntries(plan.pictures.map(({ name, frame }) => [name, frame / shot.fps]));
    shot.probeLookBounds = Object.assign({}, ...plan.pictures.map(({ file }) => file.shot.probeLookBounds));
    delete shot.moving;
    delete shot.probePool;
    const stills = await captureStills(file);
    if (stills?.look?.pass !== true || plan.pictures.some(({ name, frame }) => stills.stills?.[name]?.frame !== frame))
      throw new Error(`${input.shot.id}: preflight stills did not pass; see preflight/look.md`);
  }
  if (plan.motion) {
    const { file, count } = plan.motion;
    const result = await captureMotion(file);
    const replay = result?.manifest?.determinism;
    const required = Object.values(probeFrames(file));
    if (
      result?.look?.pass !== true ||
      result.manifest?.frames !== count ||
      replay?.identical !== true ||
      replay.runs !== 2 ||
      !Array.isArray(replay.checked) ||
      required.some((frame) => !replay.checked.includes(frame))
    )
      throw new Error(`${input.shot.id}: preflight motion did not pass; see preflight-motion/look.md`);
  }
}
