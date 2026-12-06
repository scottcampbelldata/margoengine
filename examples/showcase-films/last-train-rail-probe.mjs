// Probes Last Train's cached rail bake (last-train-rail-bake.mjs): poses every car, bogie and wheelset with
// @margoengine/cinematic/rail RailConsist from the bake at 24 times in each run and checks the poses against the track:
// every value finite, each bogie frame on the rail top under its pivot, each wheelset's axle a wheel radius above its
// bogie's rail level, and each pair of coupled cars at their rest spacing within the coupler's travel. Exits 1 with
// the first failures listed, 2 when the bake is missing or cannot be read (a probe that checks nothing never passes).
// Runs as a render-runner script job after the bake job; Node only, no GPU.
// Usage: node examples/showcase-films/last-train-rail-probe.mjs [--cache=<film cache folder>]
import { join } from 'node:path';
import { RailConsist } from '@margoengine/cinematic/rail';
import { rotateByQuaternion } from '@margoengine/math/quat';
import { readRailBakeCache } from '../../tools/shot/rail-bake.mjs';
import { filmCacheRoot } from '../../vite.config.mjs';

/** The film cache: `--cache=<dir>` (a render job's folder under C:/MargoRenders/<Film>), else MARGO_FILM_CACHE's. */
const cacheRoot = () => process.argv.find((a) => a.startsWith('--cache='))?.slice(8) || filmCacheRoot();
import { lastTrainRailBake } from './last-train-rail-bake.mjs';

/** Probe tolerances, metres: a bogie frame off the rail top, an axle off its wheel radius, a coupled gap off rest. */
export const PROBE_LIMITS = { rail: 0.03, axle: 0.03, coupler: 0.25 };

/** Every failure of `bake` posed by a RailConsist at `samples` times in each run, and the number of poses checked. */
export function probeRailBake(bake, couplers, samples = 24) {
  const consist = new RailConsist({ bake }),
    track = bake.cars[0].track,
    runs = bake.timetable.runs,
    failures = [];
  let poses = 0;
  const add = (v, q, l) => {
    const r = rotateByQuaternion(l, q);
    return [v[0] + r[0], v[1] + r[1], v[2] + r[2]];
  };
  runs.forEach((run, i) => {
    const until = Math.min(runs[i + 1]?.start ?? bake.end, bake.end);
    for (let k = 0; k < samples; k++) {
      const t = run.start + ((until - run.start) * k) / samples;
      consist.at(t);
      consist.vehicles.forEach((v, c) => {
        const at = `run ${i} t ${t.toFixed(2)} car ${c}`;
        const values = [
          v.body.position,
          v.body.quaternion,
          ...v.bogies.flatMap((b) => [b.local.position, b.local.quaternion]),
          ...v.wheelsets.flat().flatMap((w) => [w.local.position, w.local.quaternion]),
        ].flatMap((a) => [...a]);
        if (!values.every(Number.isFinite)) return failures.push(`${at}: a pose is not finite`);
        v.bogies.forEach((b, j) => {
          const world = add(v.body.position, v.body.quaternion, b.local.position);
          const rail = track.at(track.nearest(world)).position;
          const off = Math.hypot(world[0] - rail[0], world[1] - rail[1], world[2] - rail[2]);
          if (off > PROBE_LIMITS.rail) failures.push(`${at} bogie ${j}: ${off.toFixed(3)} m off the rail top`);
          v.wheelsets[j].forEach((w, a) => {
            const radius = bake.cars[c].bogies[j].axles[a].wheelRadius;
            const lift = w.local.position[1];
            if (Math.abs(lift - radius) > PROBE_LIMITS.axle)
              failures.push(`${at} bogie ${j} axle ${a}: axle ${lift.toFixed(3)} m up, wheel radius ${radius}`);
          });
        });
        poses++;
      });
      for (const { front, rear, restDistance } of couplers) {
        const gap = consist.vehicles[front].distance - consist.vehicles[rear].distance - restDistance;
        if (Math.abs(gap) > PROBE_LIMITS.coupler)
          failures.push(`run ${i} t ${t.toFixed(2)} coupler ${front}-${rear}: ${gap.toFixed(3)} m off rest`);
      }
    }
  });
  return { failures, poses };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`) {
  let bake, couplers;
  try {
    const { options, key } = await lastTrainRailBake();
    couplers = options.couplers;
    bake = await readRailBakeCache({ dir: join(cacheRoot(), 'rail'), key, options });
  } catch (error) {
    console.error(`rail probe: cannot read the bake: ${error.message}`);
    process.exit(2);
  }
  const { failures, poses } = probeRailBake(bake, couplers);
  console.log(`rail probe: ${poses} car poses over ${bake.timetable.runs.length} runs, ${failures.length} failures`);
  for (const f of failures.slice(0, 40)) console.log('  ' + f);
  process.exitCode = failures.length || !poses ? 1 : 0;
}
