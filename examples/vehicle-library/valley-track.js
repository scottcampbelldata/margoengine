// The timber valley's rail line as a railway, for the vehicle library's whole-scene pages: the route the rail physics
// runs (@margoengine/physics/rail railTrack), made from the scene's rail polyline at its graded floor (the relief cuts
// the grade into the valley floor, so the floor under the centreline is the formation), the generated track laid on it
// (@margoengine/vehicles/track buildTrack, contact model `rail_track`, which the kit's rolling trucks target), and the
// pose of a vehicle standing on it: its treads on the rail heads, its +x along the route, its +y the route's up.
import { parseGLTFAsync } from '@margoengine/gltf/pbr';
import { railTrack } from '@margoengine/physics/rail';
import { buildTrack, trackFindings, trackSection } from '@margoengine/vehicles/track';
import { installWear, polyHavenScans } from '@margoengine/vehicles/wear-install';

/**
 * The route of the scene's rail line over `from` to `to` metres along its polyline (the line's own stations, 16 m
 * apart, one past each end), its top of rail the era's formation depth over the graded floor, and `start`, the
 * polyline distance where the route begins: a point `d` metres along the line is `route.at(d - start)`.
 */
export function valleyRoute(scene, { from, to, era }) {
  const line = scene.layout.rail,
    formation = trackSection(era).formation,
    stations = [];
  let start;
  for (let k = 0, s = 0; k < line.length; k++) {
    if (k) s += Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]);
    if (s < from - 16 || s > to + 16) continue;
    start ??= s;
    const [x, z] = line[k];
    stations.push({ centre: [x, scene.height(x, z) + formation, z] });
  }
  if (stations.length < 3) throw new Error(`The rail line has no stretch from ${from} to ${to} m`);
  return { route: railTrack(stations), start };
}

/**
 * Lays the generated track of `era` on `route` over the scene's ground, gated by trackFindings (a finding throws),
 * parsed in memory and weathered with the track scans under `scans` (a URL folder).
 */
export async function layTrack(engine, scene, route, { era, scans, signal }) {
  const track = buildTrack(route, { era, ground: (x, z) => scene.height(x, z), id: 'rail_track' });
  const findings = trackFindings(track, route);
  if (findings.length) throw new Error(findings.map((f) => f.message).join('; '));
  const model = await parseGLTFAsync(engine, track.glb, { signal });
  await installWear(model, { scans: polyHavenScans((id) => new URL(`${id}/`, scans), { size: '1k' }), signal });
  return { track, model };
}

/**
 * Where a vehicle stands `s` metres along `route`: its root position (the rail-head centre less `rail`, the height of
 * the vehicle's tread contact in its own frame, along the route's up) and its rotation (x forward, y up, z forward x up).
 */
export function standOn(route, s, rail) {
  const { position: p, forward: f, up: u } = route.at(s),
    z = [f[1] * u[2] - f[2] * u[1], f[2] * u[0] - f[0] * u[2], f[0] * u[1] - f[1] * u[0]];
  const m00 = f[0],
    m11 = u[1],
    m22 = z[2],
    trace = m00 + m11 + m22;
  let q;
  // Shepperd's method on the matrix whose columns are x = f, y = u, z.
  if (trace > 0) {
    const t = 2 * Math.sqrt(1 + trace);
    q = [(u[2] - z[1]) / t, (z[0] - f[2]) / t, (f[1] - u[0]) / t, t / 4];
  } else if (m00 > m11 && m00 > m22) {
    const t = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [t / 4, (u[0] + f[1]) / t, (z[0] + f[2]) / t, (u[2] - z[1]) / t];
  } else if (m11 > m22) {
    const t = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(u[0] + f[1]) / t, t / 4, (z[1] + u[2]) / t, (z[0] - f[2]) / t];
  } else {
    const t = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(z[0] + f[2]) / t, (z[1] + u[2]) / t, t / 4, (f[1] - u[0]) / t];
  }
  return { position: [0, 1, 2].map((k) => p[k] - u[k] * rail), quaternion: q };
}
