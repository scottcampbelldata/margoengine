// Render one Last Train graphic as footage with the shot tool (tools/shot/page-shot.mjs: the master's settings, or a
// preview's with --draft), passing any arguments after `--` to tools/shot/cli.mjs. Only the film's choices are here:
// which page and query each graphic or explainer renders on, its length and the film's seed and warm-up.
// Usage: node examples/showcase-films/last-train-graphics-shot.mjs --shot=c3-map [--chapter=3] [--seconds=75] [--draft] -- --production --encode
// --shot=<explainer> renders an asset explainer instead (last-train-explainers.js EXPLAINERS): a landscape one in the film
// page itself (last-train.html?explainer=, the film tier, the film's warm-up for its streamed ground), a studio one on
// last-train-explainers.html.
import { pageShotFile, renderPageShot } from '../../tools/shot/page-shot.mjs';

/** The shot file of one graphic or explainer (its page, query, length and warm-up are the film's). */
export async function graphicShot(name, { chapter = null, seconds = null, draft = false } = {}) {
  // Lengths and stills as in last-train-graphics.js GRAPHICS.
  const LENGTHS = {
    'c3-map': 75,
    'c1-gradient': 40,
    'c2-gauge': 34,
    'c6-spiral': 50,
    'c11-planting': 14,
    'c13-coal': 23,
    title: 6,
    chapter: 5,
    'lower-third': 5,
    count: 10,
    end: 10,
  };
  const { EXPLAINERS } = await import('./last-train-explainers.js');
  const explainer = name in EXPLAINERS,
    valley = EXPLAINERS[name]?.where === 'valley';
  if (explainer) LENGTHS[name] = EXPLAINERS[name].seconds;
  if (!(name in LENGTHS)) throw new RangeError(`--shot must be one of ${Object.keys(LENGTHS).join(', ')}`);
  return pageShotFile({
    id: `last-train-${name}${chapter ? '-' + chapter : ''}${draft ? '-draft' : ''}`,
    path: `examples/showcase-films/last-train${valley ? '' : explainer ? '-explainers' : '-graphics'}.html`,
    query: {
      capture: 1,
      ...(valley ? { tier: 'film' } : {}),
      ...(explainer ? { explainer: name } : { shot: name }),
      ...(chapter ? { chapter: Number(chapter) } : {}),
    },
    seconds: Number(seconds ?? LENGTHS[name]),
    draft,
    warmup: valley ? 240 : 8,
    seed: 71180,
  });
}

if (import.meta.main) {
  const arg = (name, fallback) =>
    process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const shot = await graphicShot(arg('shot', null), {
    chapter: arg('chapter', null),
    seconds: arg('seconds', null),
    draft: process.argv.includes('--draft'),
  });
  const rest = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : [];
  process.exit(renderPageShot(shot, { folder: 'test-results/last-train-graphics', args: rest }));
}
