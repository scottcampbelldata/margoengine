// The setup pass a render runs before its full take (cli.mjs): the shot's page loaded, set up and warmed up, and one
// frame drawn at a small size, so what only a GPU shows (a page that never becomes ready, a hook that throws, a frame
// verifier that refuses the first frame, a 404) fails in seconds with its real error, not after the full take's setup at
// full size. Nothing it draws is kept.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseShot } from './shot-file.mjs';

/** The width the setup pass draws at; the height keeps the shot's aspect. */
export const SETUP_WIDTH = 384;

/** The shot's one-frame, small, single-sample copy for the setup pass: same page, query, warm-up and camera. */
export function setupShot(file) {
  const json = structuredClone(file),
    shot = json.shot;
  shot.size = [SETUP_WIDTH, Math.max(2, Math.round((SETUP_WIDTH * shot.size[1]) / shot.size[0] / 2) * 2)];
  shot.supersample = 1;
  shot.subframes = 1;
  shot.seconds = 1 / shot.fps;
  shot.probes = {};
  for (const key of ['probePool', 'probeLookBounds', 'moving']) delete shot[key];
  return parseShot(json);
}

/**
 * Runs the setup pass through `shoot` (render.mjs) into `<out>/setup-pass`, removed afterwards whatever happens.
 * Rejects with the page's own error.
 */
export async function setupPass(file, { out, shoot }) {
  const dir = join(out, 'setup-pass');
  try {
    await shoot(setupShot(file), { out: dir, runs: 1, check: 'every' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
