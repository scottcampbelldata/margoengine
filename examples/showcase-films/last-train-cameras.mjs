// Last Train's camera check: every camera of the full cut drawn once in a 640 x 360 draft (CUTS.cameras, its first
// span in the cut), at its start, middle and end, with what @margoengine/cameras' sightClearance measures of each view
// against the trees that frame drew and the measured ground (the page's ?qa=1): the share of the subject seen, the
// share on screen, the foreground cover, the nearest trunk to the lens, the lens's height over the ground and the
// horizon's tilt. Writes the stills, a labelled contact sheet and the report, and the record the film's test reads:
//   node examples/showcase-films/last-train-cameras.mjs --out=<folder> [--record]
// Exit 1 when an outside view fails (a camera inside the train is measured only for its tilt).
import { fileURLToPath } from 'node:url';
import { checkShot as checkShotFor, judge, runCameraCheck } from '../../tools/shot/camera-check.mjs';
import { parseShot } from '../../tools/shot/shot-file.mjs';
import { cameraCheck } from './last-train-full.js';

export { judge };
/** The shot file of Last Train's camera check: its cameras cut (CUTS.cameras) on last-train.html. */
export const checkShot = (spans = cameraCheck()) =>
  checkShotFor(spans, { id: 'last-train-cameras', path: 'examples/showcase-films/last-train.html', cut: 'cameras' });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
  if (!out) throw new TypeError('name the folder: --out=<folder>');
  const record = process.argv.includes('--record') ? new URL('last-train-camera-qa.json', import.meta.url) : null;
  const { failures } = await runCameraCheck(parseShot(JSON.stringify(checkShot())), { out, record });
  process.exitCode = failures.length ? 1 : 0;
}
