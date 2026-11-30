// Push recovery across figures: each of the seven balance-test figures (tests/figures.js) stands for 120 frames, its upper
// body is set moving at each speed in four directions, and after `--frames` more it has stood or fallen. Each seed rounds
// the hull points differently (tests/figures.js roundDifferently, 4 rounding steps), so a count is not one lucky rounding.
// It prints the falls per figure and speed, with which pushes fell (F forward, B backward, L to its left, R to its right,
// then the seed), and the totals. The KB2208 band table in docs/known-bugs.md is this script's output with --bands.
//
//   node packages/ragdoll/scripts/push-sweep.mjs [options]
//
//   --speeds=0.5,1,1.5        push speeds, m/s
//   --bands                   the KB2208 speed bands in place of --speeds: 0.4 to 0.6, 0.9 to 1.1 and 1.4 to 1.6 m/s in
//                             steps of 0.05, 140 pushes a band a seed over the seven figures; prints each band's falls too
//   --seeds=1,2               rounding seeds
//   --figures=Knight,Mage     which figures (default all seven)
//   --dirs=f,b,l,r            push directions
//   --frames=240              frames after the push
//   --json=file.json          also write every case as JSON
//
// Needs the ragdoll and physics packages built from the sources checked out (node scripts/build-modern.js --precompiled
// --only=physics,ragdoll). It refuses, with MARGO_DIST_STALE and that command, a dist built from other sources or a
// physics kernel blueprint the kernel sources no longer make (scripts/measured-dist.mjs, KB-RAGDOLL-STALEDIST1). It checks the
// dist its imports resolve to, not a folder it expects: a physics copy a harness reaches through node_modules is checked
// against the commit it was frozen from (scripts/freeze-dist.mjs makes one; a rebase of the checkout does not strand
// it), and a copy with no record or no commit is refused. A harness
// that copies this sweep gets the check with it. A full
// run of the matrix, 7 figures x 4 directions x 2 seeds x 3 speeds, takes some minutes; run figures in parallel with
// --figures.
import { writeFileSync } from 'node:fs';
import { assertLoadedDists } from '../../../scripts/measured-dist.mjs';

// Where the sweep's imports resolve to, wherever that is: a checkout's packages, a node_modules link into another one or
// a copy made by scripts/freeze-dist.mjs. The sweep checks what it will load, not the folder it expects (it needs no
// harness to remember to).
const resolved = (specifier, fallback) => {
  try {
    return import.meta.resolve(specifier);
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return new URL(fallback, import.meta.url).href;
  }
};

// Before the built packages load: a sweep of a stale dist measures other sources and says nothing of it.
await assertLoadedDists([
  resolved('@margoengine/physics', '../../physics/dist/index.js'),
  new URL('../dist/index.js', import.meta.url).href,
]);
const { figure, figures, kin } = await import('../tests/figures.js');

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, value = '1'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }),
);
if (args.bands && args.speeds) throw new RangeError('Give --bands or --speeds, not both.');
const bands = [0.4, 0.9, 1.4].map((low) => [0, 1, 2, 3, 4].map((i) => Math.round((low + i * 0.05) * 100) / 100));
const all = { Knight: kin('Knight'), ...figures },
  speeds = args.bands ? bands.flat() : (args.speeds ?? '0.5,1,1.5').split(',').map(Number),
  seeds = (args.seeds ?? '1,2').split(',').map(Number),
  names = (args.figures ?? Object.keys(all).join(',')).split(','),
  frames = Number(args.frames ?? 240),
  directions = { f: [0, 1], b: [0, -1], l: [1, 0], r: [-1, 0] },
  dirs = (args.dirs ?? 'f,b,l,r').split(',');
for (const name of names)
  if (!all[name]) throw new RangeError(`No figure ${name}; one of ${Object.keys(all).join(', ')}.`);
for (const dir of dirs) if (!directions[dir]) throw new RangeError(`No direction ${dir}; one of f, b, l, r.`);

const cases = [],
  totals = speeds.map(() => 0);
for (const name of names) {
  const row = [];
  for (const [i, speed] of speeds.entries()) {
    const fell = [];
    for (const seed of seeds)
      for (const dir of dirs) {
        const [x, z] = directions[dir],
          { rig, ragdoll, keeper } = await figure(all[name], { ulps: 4, seed }),
          upper = ragdoll.bones.filter((part) => !/leg|foot|toes|thigh|shin/i.test(part.node.name));
        rig.frames(120);
        const quiet = keeper.steps;
        for (const { body } of upper) {
          const v = body.linearVelocity;
          body.setLinearVelocity([v[0] + x * speed, v[1], v[2] + z * speed]);
        }
        rig.frames(frames);
        const fallen = keeper.state === 'fallen';
        if (fallen) fell.push(`${dir.toUpperCase()}${seed}`);
        cases.push({ figure: name, speed, seed, direction: dir, fallen, steps: keeper.steps - quiet });
        rig.dispose();
      }
    totals[i] += fell.length;
    row.push(`${speed}: ${fell.length}/${seeds.length * dirs.length} ${fell.join(' ')}`.trimEnd());
  }
  console.log(name.padEnd(13), row.join(' | '));
}
const each = names.length * seeds.length * dirs.length;
console.log('TOTAL'.padEnd(13), speeds.map((speed, i) => `${speed}: ${totals[i]}/${each}`).join(' | '));
if (args.bands)
  console.log(
    'BANDS'.padEnd(13),
    bands
      .map((band, b) => {
        const fell = band.reduce((sum, _, i) => sum + totals[b * band.length + i], 0);
        return `${band[0]} to ${band[band.length - 1]}: ${fell}/${each * band.length}`;
      })
      .join(' | '),
  );
if (args.json) writeFileSync(args.json, JSON.stringify(cases, null, 2));
