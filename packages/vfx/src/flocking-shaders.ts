// WGSL of @margoengine/vfx/flocking: the eight compute passes of one step, the instanced boid draw and the debug
// overlay. The step is the CPU twin's (flocking-sim.ts) in f32, pass for pass. Buffers:
// - boids: two per boid vec4f (x, y, z, phase) and (vx, vy, vz, bank), ping-ponged between two buffers;
// - grid: u32 bucket counts [0, G), bucket starts [G, 2G), block sums [2G, 2G + 256), block starts [2G + 256, 2G + 512);
// - keys: u32 boid bucket [0, N), slot in bucket [N, 2N), unranked ids [2N, 3N), ranked ids [3N, 4N);
// - sorted: the boids in bucket order, ascending index within a bucket.
// The build strips the comments inside the WGSL strings (docs/conventions.md, "Shader comments").

/**
 * Floats of the simulation uniform: ten vec4 of parameters, then 32 attractor, 32 predator and 64 obstacle vec4, then
 * the high tier's vec4, then the flow lattice: origin, spacing with an on flag and 64 velocities, then 4 field
 * obstacles of five vec4 each, then wander's vec4, then the path: two vec4 of parameters and 16 points.
 */
export const FLOCK_SIM_FLOATS = (10 + 32 + 32 + 64 + 1 + 2 + 64 + 20 + 1 + 2 + 16) * 4;
/** First float of wander's vec4 in the simulation uniform. */
export const FLOCK_SIM_WANDER_AT = (10 + 32 + 32 + 64 + 1 + 2 + 64 + 20) * 4;
/** First float of the path in the simulation uniform: two vec4 of parameters, then 16 points. */
export const FLOCK_SIM_PATH_AT = FLOCK_SIM_WANDER_AT + 4;
/** First float of the field obstacles in the simulation uniform: five vec4 a field. */
export const FLOCK_SIM_FIELDS_AT = (10 + 32 + 32 + 64 + 1 + 2 + 64) * 4;

const SIM_HEADER = /* wgsl */ `
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct Sim {
  // count, buckets G, bucket mask, max neighbours
  counts: vec4u,
  // bounds centre, shape (0 box, 1 sphere)
  boundsCenter: vec4f,
  // box half size, sphere radius
  boundsHalf: vec4f,
  // neighbour radius, separation radius, cos of half the vision angle, 1 / cell size
  radii: vec4f,
  // separation, alignment, cohesion, bounds strength
  weights: vec4f,
  // min speed, max speed, max force, max turn acceleration
  speeds: vec4f,
  // dt, bounds margin, mesh scale, cell size
  limits: vec4f,
  // bank strength, flap frequency, bank factor, unused
  anim: vec4f,
  // attractors, predators, obstacles, tier (0 fast, 1 high)
  entities: vec4u,
  // debug on, inspected boid, field obstacles, PCG hash of the seed (wander's root)
  debug: vec4u,
  // per attractor: (position, strength), (radius, 0, 0, 0)
  attractors: array<vec4f, 32>,
  // per predator: (position, radius), (strength, velocity)
  predators: array<vec4f, 32>,
  // per obstacle: (position, radius), (strength, 0, 0, 0)
  obstacles: array<vec4f, 64>,
  // high tier: orientation radius, cruise speed, 1 / response time, prediction time
  zonal: vec4f,
  // flow lattice origin; spacing and an on flag (w 1); 4 x 4 x 4 velocities, x fastest
  flowBox: vec4f,
  flowStep: vec4f,
  flow: array<vec4f, 64>,
  // per field obstacle: (grid min, first sample), (samples per axis, margin or 0), (spacing, strength),
  // (position, 0), rotation quaternion
  fields: array<vec4f, 20>,
  // wander weight (a fraction of max force), 1 / wander scale, unused, unused
  wander: vec4f,
  // path: points (0 off), loop (0 or 1), tube radius, lookahead; seek strength, prediction time, length, unused
  pathA: vec4f,
  pathB: vec4f,
  // path points: position, arc length from the first point
  path: array<vec4f, 16>,
}
@group(0) @binding(0) var<uniform> sim: Sim;
// StarDisplay (Hildenbrandt, Carere & Hemelrijk 2010; social forces and speed control of Hemelrijk & Hildenbrandt 2015,
// Table S1), the CPU twin's SD: mass kg, hard sphere m, separation / heading alignment / cohesion / random weights N,
// speed relaxation s, drag at cruise N, roll rate 1/s, cos of half the 324 degree view (36 degree blind angle), gravity
// m/s^2. The separation radius is sim.radii.y.
const SD_MASS = 0.08;
const SD_HARD = 0.2;
const SD_WS = 1.0;
const SD_WA = 2.0;
const SD_WC = 1.0;
const SD_WRAND = 0.01;
const SD_TAU = 10.0;
const SD_DRAG0 = 0.24;
const SD_ROLL = 10.0;
const SD_COS_VIEW = -0.95105652;
const SD_G = 9.81;
// The medium's velocity at p, trilinear on the lattice the CPU samples over the bounds each step call and held at
// its edge outside it (the CPU twin's flowAt); zero when the flock has no flow.
fn flowAt(p: vec3f) -> vec3f {
  if (sim.flowStep.w < 0.5) { return vec3f(0.0); }
  let g = clamp((p - sim.flowBox.xyz) / sim.flowStep.xyz, vec3f(0.0), vec3f(3.0));
  let c = min(vec3u(floor(g)), vec3u(2u));
  let t = g - vec3f(c);
  var u = vec3f(0.0);
  for (var k = 0u; k < 8u; k = k + 1u) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let w = select(1.0 - t.x, t.x, o.x == 1u) * select(1.0 - t.y, t.y, o.y == 1u) * select(1.0 - t.z, t.z, o.z == 1u);
    let q = c + o;
    u = u + sim.flow[q.x + 4u * q.y + 16u * q.z].xyz * w;
  }
  return u;
}
// PCG hash (O'Neill 2014, as Jarzynski and Olano 2020 give it): the CPU twin's pcgHash.
fn pcgWander(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
// A smooth (C1) wave of period 1 from -1 to 1, polynomial so it matches the CPU to rounding.
fn wanderWave(x: f32) -> f32 {
  let t = abs(fract(x) * 2.0 - 1.0);
  return 2.0 * t * t * (3.0 - 2.0 * t) - 1.0;
}
// Boid i's wander direction at p: per axis the mean of two waves along fixed directions over the wander scale,
// shifted by phases hashed from the seed and the index (the CPU twin's flockWanderAt).
fn wanderAt(i: u32, p: vec3f) -> vec3f {
  var dirs = array<vec3f, 6>(
    vec3f(0.8, 0.6, 0.0), vec3f(0.0, 0.8, 0.6), vec3f(0.6, 0.0, 0.8),
    vec3f(-0.6, 0.8, 0.0), vec3f(0.0, -0.6, 0.8), vec3f(0.8, 0.0, -0.6),
  );
  let q = p * sim.wander.y;
  let root = pcgWander(i ^ sim.debug.w);
  var w = vec3f(0.0);
  for (var j = 0u; j < 6u; j = j + 1u) {
    let phase = f32(pcgWander(root + j)) / 4294967296.0;
    w[j / 2u] = w[j / 2u] + 0.5 * wanderWave(dot(q, dirs[j]) + phase);
  }
  return w;
}
// Reynolds 1999 path following for a boid predicted at f (the CPU twin's flockPathTarget): the nearest point of the
// path to f, the first segment winning a tie; off the tube, the point lookahead further along the path (wrapped on a
// loop, held at the last point otherwise) in xyz and 1 in w; inside it, w 0.
fn pathTarget(f: vec3f) -> vec4f {
  let n = u32(sim.pathA.x);
  let closed = sim.pathA.y > 0.5;
  let total = sim.pathB.z;
  let segs = select(n - 1u, n, closed);
  var best = 3.4e38;
  var bestS = 0.0;
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let e = b.xyz - a.xyz;
    let l2 = dot(e, e);
    var t = 0.0;
    if (l2 > 0.0) { t = clamp(dot(f - a.xyz, e) / l2, 0.0, 1.0); }
    let dv = f - a.xyz - e * t;
    let d2 = dot(dv, dv);
    if (d2 < best) {
      best = d2;
      bestS = a.w + t * sqrt(l2);
    }
  }
  if (best <= sim.pathA.z * sim.pathA.z) { return vec4f(0.0); }
  var s = bestS + sim.pathA.w;
  if (closed) { s = s - floor(s / total) * total; } else { s = min(s, total); }
  var goalPt = vec3f(0.0);
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let sB = select(b.w, total, j + 1u == n);
    if (s <= sB || j == segs - 1u) {
      let l = sB - a.w;
      var t = 0.0;
      if (l > 0.0) { t = clamp((s - a.w) / l, 0.0, 1.0); }
      goalPt = a.xyz + (b.xyz - a.xyz) * t;
      break;
    }
  }
  return vec4f(goalPt, 1.0);
}
// Teschner et al. (2003): three large primes, XOR, then the table mask.
fn hashCell(c: vec3i) -> u32 {
  return ((bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u)) & sim.counts.z;
}
fn cellOf(p: vec3f) -> vec3i {
  return vec3i(floor(p * sim.radii.w));
}
`;

/** Pass 1: clears the bucket counts. */
export const FLOCK_CLEAR_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < sim.counts.y) {
    grid[id.x] = 0u;
  }
}
`;

/** Pass 2: hashes each boid into its bucket and takes a slot there by an atomic add (in any order). */
export const FLOCK_COUNT_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@group(0) @binding(2) var<storage, read_write> grid: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> keys: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let b = hashCell(cellOf(boids[i].pos.xyz));
  keys[i] = b;
  keys[n + i] = atomicAdd(&grid[b], 1u);
}
`;

/** Pass 3: Blelloch (1990) exclusive scan of each 256-bucket block of counts into bucket starts and block sums. */
export const FLOCK_SCAN_BLOCKS_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
var<workgroup> temp: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wg: vec3u) {
  let g = sim.counts.y;
  let tid = lid.x;
  let gid = wg.x * 256u + tid;
  temp[tid] = select(0u, grid[gid], gid < g);
  // Up-sweep: partial sums in place.
  var offset = 1u;
  for (var d = 128u; d > 0u; d = d >> 1u) {
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      temp[bi] = temp[bi] + temp[ai];
    }
    offset = offset << 1u;
  }
  workgroupBarrier();
  if (tid == 0u) {
    grid[2u * g + wg.x] = temp[255u];
    temp[255u] = 0u;
  }
  // Down-sweep: exclusive prefix sums.
  for (var d = 1u; d < 256u; d = d << 1u) {
    offset = offset >> 1u;
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      let t = temp[ai];
      temp[ai] = temp[bi];
      temp[bi] = temp[bi] + t;
    }
  }
  workgroupBarrier();
  if (gid < g) {
    grid[g + gid] = temp[tid];
  }
}
`;

/** Pass 4: one workgroup scans the block sums (at most 256 blocks, so 65,536 buckets) into block starts. */
export const FLOCK_SCAN_SUMS_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
var<workgroup> temp: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3u) {
  let g = sim.counts.y;
  let tid = lid.x;
  let blocks = g >> 8u;
  temp[tid] = select(0u, grid[2u * g + tid], tid < blocks);
  var offset = 1u;
  for (var d = 128u; d > 0u; d = d >> 1u) {
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      temp[bi] = temp[bi] + temp[ai];
    }
    offset = offset << 1u;
  }
  workgroupBarrier();
  if (tid == 0u) {
    temp[255u] = 0u;
  }
  for (var d = 1u; d < 256u; d = d << 1u) {
    offset = offset >> 1u;
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      let t = temp[ai];
      temp[ai] = temp[bi];
      temp[bi] = temp[bi] + t;
    }
  }
  workgroupBarrier();
  if (tid < blocks) {
    grid[2u * g + 256u + tid] = temp[tid];
  }
}
`;

/** Pass 5: adds each block's start to its buckets' starts. */
export const FLOCK_ADD_OFFSETS_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let g = sim.counts.y;
  if (id.x < g) {
    grid[g + id.x] = grid[g + id.x] + grid[2u * g + 256u + (id.x >> 8u)];
  }
}
`;

/** Pass 6: writes each boid's index at its bucket start plus its slot (an order that varies run to run). */
export const FLOCK_SCATTER_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read> grid: array<u32>;
@group(0) @binding(2) var<storage, read_write> keys: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  keys[2u * n + grid[sim.counts.y + keys[i]] + keys[n + i]] = i;
}
`;

/**
 * Pass 7: ranks each boid among its bucket by index and copies it there, so a bucket lists its boids by ascending
 * index on every run: the step then visits neighbours in one fixed order and its result is the same every time.
 */
export const FLOCK_RANK_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@group(0) @binding(2) var<storage, read> grid: array<u32>;
@group(0) @binding(3) var<storage, read_write> keys: array<u32>;
@group(0) @binding(4) var<storage, read_write> sorted: array<Boid>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let b = keys[i];
  let start = grid[sim.counts.y + b];
  let m = grid[b];
  var rank = 0u;
  for (var k = 0u; k < m; k = k + 1u) {
    if (keys[2u * n + start + k] < i) { rank = rank + 1u; }
  }
  sorted[start + rank] = boids[i];
  keys[3u * n + start + rank] = i;
}
`;

/** Pass 8: the rules over the 3 x 3 x 3 cell neighbourhood, attractors, predators, obstacles, bounds and integration. */
export const FLOCK_STEP_WGSL =
  SIM_HEADER +
  /* wgsl */ `
@group(0) @binding(1) var<storage, read> boidsIn: array<Boid>;
@group(0) @binding(2) var<storage, read> sorted: array<Boid>;
@group(0) @binding(3) var<storage, read> keys: array<u32>;
@group(0) @binding(4) var<storage, read> grid: array<u32>;
@group(0) @binding(5) var<storage, read_write> boidsOut: array<Boid>;
@group(0) @binding(6) var<storage, read_write> debugOut: array<vec4f, 8>;
// Every field obstacle's samples, one after another (one zero when there are none).
@group(0) @binding(7) var<storage, read> fieldSamples: array<f32>;
// v rotated by the unit quaternion q (s 1) or its inverse (s -1): v + w t + u x t, t = 2 u x v.
fn rotateBy(q: vec4f, s: f32, v: vec3f) -> vec3f {
  let u = q.xyz * s;
  let t = 2.0 * cross(u, v);
  return v + q.w * t + cross(u, t);
}
// The CPU twin's sampleFlockField: distance to field f's surface (w, negative inside) and its unit outward gradient
// (xyz, world space); trilinear in the cell, plus the way to the grid outside it.
fn fieldAt(f: u32, p: vec3f) -> vec4f {
  let h0 = sim.fields[5u * f];
  let h1 = sim.fields[5u * f + 1u];
  let h2 = sim.fields[5u * f + 2u];
  let place = sim.fields[5u * f + 3u];
  let rot = sim.fields[5u * f + 4u];
  let q = rotateBy(rot, -1.0, p - place.xyz);
  let size = vec3u(h1.xyz);
  let hi = h0.xyz + h2.xyz * (h1.xyz - vec3f(1.0));
  let c = clamp(q, h0.xyz, hi);
  let away = q - c;
  let g = (c - h0.xyz) / h2.xyz;
  let base = min(vec3u(floor(g)), size - vec3u(2u));
  let t = g - vec3f(base);
  let sx = size.x;
  let sxy = size.x * size.y;
  let o = u32(h0.w) + base.x + base.y * sx + base.z * sxy;
  let c000 = fieldSamples[o];
  let c100 = fieldSamples[o + 1u];
  let c010 = fieldSamples[o + sx];
  let c110 = fieldSamples[o + sx + 1u];
  let c001 = fieldSamples[o + sxy];
  let c101 = fieldSamples[o + sxy + 1u];
  let c011 = fieldSamples[o + sxy + sx];
  let c111 = fieldSamples[o + sxy + sx + 1u];
  let x00 = c000 + (c100 - c000) * t.x;
  let x10 = c010 + (c110 - c010) * t.x;
  let x01 = c001 + (c101 - c001) * t.x;
  let x11 = c011 + (c111 - c011) * t.x;
  let y0 = x00 + (x10 - x00) * t.y;
  let y1 = x01 + (x11 - x01) * t.y;
  let dist = y0 + (y1 - y0) * t.z;
  let outLen = length(away);
  var grad = vec3f(
    ((1.0 - t.z) * ((1.0 - t.y) * (c100 - c000) + t.y * (c110 - c010)) + t.z * ((1.0 - t.y) * (c101 - c001) + t.y * (c111 - c011))),
    (1.0 - t.z) * (x10 - x00) + t.z * (x11 - x01),
    y1 - y0,
  ) / h2.xyz;
  // Outside the grid, on the axes it is outside on, the slope is the way out.
  if (outLen > 0.0) { grad = select(grad, away / outLen, away != vec3f(0.0)); }
  let gl = length(grad);
  let n = select(vec3f(0.0, 1.0, 0.0), rotateBy(rot, 1.0, grad / max(gl, 1e-12)), gl > 1e-12);
  return vec4f(n, dist + outLen);
}
// The high tiers' predator rule (SchoolSolver's, the CPU twin's predictedEscape): a predator whose predicted closest
// approach within the prediction time falls inside its radius is fled along the outward normal of that approach, the
// nearest winning. Returns the escape direction and 1, or 0 in w when nothing is fled.
fn escapeFrom(i: u32, myPos: vec3f, myVel: vec3f) -> vec4f {
  var nearest = 3.4e38;
  var escape = vec3f(0.0);
  for (var q = 0u; q < sim.entities.y; q = q + 1u) {
    let pp = sim.predators[2u * q];
    let pq = sim.predators[2u * q + 1u];
    if (pq.x <= 0.0) { continue; }
    let delta = myPos - pp.xyz;
    let rel = myVel - pq.yzw;
    let q2 = dot(rel, rel);
    var t = 0.0;
    if (q2 > 0.0) { t = clamp(-dot(delta, rel) / q2, 0.0, sim.zonal.w); }
    let closest = delta + rel * t;
    let dist = length(closest);
    if (dist < pp.w && dist < nearest) {
      nearest = dist;
      if (dist > 0.0) {
        escape = closest / dist;
      } else {
        // A head-on course has no outward normal: a fixed perpendicular, or a row axis when both are still.
        var side = vec3f(0.0, rel.z, -rel.y);
        if (abs(rel.x) > abs(rel.y)) { side = vec3f(-rel.z, 0.0, rel.x); }
        let sl = length(side);
        if (sl > 0.0) {
          escape = side / sl;
        } else {
          escape = vec3f(f32(i % 3u == 0u), f32(i % 3u == 1u), f32(i % 3u == 2u));
        }
      }
    }
  }
  return vec4f(escape, select(0.0, 1.0, nearest < 3.4e38));
}
// The total order of kept neighbours: nearer first, then the lower index.
fn closer(d2: f32, j: u32, otherD2: f32, otherJ: u32) -> bool {
  return d2 < otherD2 || (d2 == otherD2 && j < otherJ);
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let me = boidsIn[i];
  let myPos = me.pos.xyz;
  let myVel = me.vel.xyz;
  let h = sim.limits.x;
  let spd = length(myVel);
  let fwd = select(vec3f(0.0, 0.0, 1.0), myVel / max(spd, 1e-5), spd > 1e-5);
  let neighR2 = sim.radii.x * sim.radii.x;
  let sepR = sim.radii.y;
  let cosHalfVision = sim.radii.z;
  let maxN = sim.counts.w;
  // Tier: 0 fast, 1 the fish high tier (SchoolSolver's zones), 2 the bird high tier (StarDisplay).
  let zonal = sim.entities.w == 1u;
  let flight = sim.entities.w == 2u;
  // The fast tier sees any neighbour closer than half the separation radius; the fish high tier, as the physics school,
  // feels every neighbour inside its repulsion zone; StarDisplay's birds rank neighbours in every direction.
  let seeAll = select(select(sepR * 0.5, sepR, zonal), 3.4e38, flight);
  let g = sim.counts.y;
  let c = cellOf(myPos);

  var sepSum = vec3f(0.0);
  var sepCount = 0u;
  var aliSum = vec3f(0.0);
  var cohSum = vec3f(0.0);
  var neighCount = 0u;
  // Centrality sums: the unit vectors to every neighbour in the radius, in fixed point (1/4096), so the sum is exact in
  // any order, and their count.
  var cenSum = vec3i(0);
  var cenN = 0u;
  var seen: array<u32, 27>;
  var nSeen = 0u;
  // Topological neighbours (Ballerini et al. 2008): the maxN nearest seen inside the neighbour radius, ranked by
  // distance and then index, so the choice does not depend on the buckets or the boid order. A boid sees a neighbour
  // in its vision cone, or any neighbour closer than half the separation radius.
  var rankD2: array<f32, 128>;
  var rankId: array<u32, 128>;
  var kept = 0u;
  // Cells z, then y, then x, from -1 to 1: the CPU twin's order.
  for (var dz = -1; dz <= 1; dz = dz + 1) {
    for (var dy = -1; dy <= 1; dy = dy + 1) {
      for (var dx = -1; dx <= 1; dx = dx + 1) {
        let b = hashCell(c + vec3i(dx, dy, dz));
        // Two of the 27 cells can share a bucket; its boids are counted once.
        var dup = false;
        for (var s = 0u; s < nSeen; s = s + 1u) {
          if (seen[s] == b) { dup = true; }
        }
        if (dup) { continue; }
        seen[nSeen] = b;
        nSeen = nSeen + 1u;
        let start = grid[g + b];
        let cnt = grid[b];
        for (var k = 0u; k < cnt; k = k + 1u) {
          let j = keys[3u * n + start + k];
          if (j == i) { continue; }
          let other = sorted[start + k];
          let diff = other.pos.xyz - myPos;
          let d2 = dot(diff, diff);
          if (d2 <= 1e-8 || d2 > neighR2) { continue; }
          let d = sqrt(d2);
          cenSum = cenSum + vec3i(floor(diff / d * 4096.0 + vec3f(0.5)));
          cenN = cenN + 1u;
          if (dot(diff / d, fwd) < cosHalfVision && d >= seeAll) { continue; }
          if (kept == maxN && !closer(d2, j, rankD2[maxN - 1u], rankId[maxN - 1u])) { continue; }
          var at = kept;
          if (kept == maxN) { at = maxN - 1u; } else { kept = kept + 1u; }
          while (at > 0u && closer(d2, j, rankD2[at - 1u], rankId[at - 1u])) {
            rankD2[at] = rankD2[at - 1u];
            rankId[at] = rankId[at - 1u];
            at = at - 1u;
          }
          rankD2[at] = d2;
          rankId[at] = j;
        }
      }
    }
  }

  // The rules over the kept neighbours, nearest first: the same sums whatever order the boids were found in.
  for (var r = 0u; r < kept; r = r + 1u) {
    let other = boidsIn[rankId[r]];
    let diff = other.pos.xyz - myPos;
    let d = sqrt(rankD2[r]);
    let dir = diff / d;
    if (d < sepR) {
      sepSum = sepSum - dir * ((sepR - d) / (sepR * max(d, 0.05)));
      sepCount = sepCount + 1u;
    }
    if (dot(dir, fwd) >= cosHalfVision) {
      aliSum = aliSum + other.vel.xyz;
      cohSum = cohSum + other.pos.xyz;
      neighCount = neighCount + 1u;
    }
  }

  let minSpeed = sim.speeds.x;
  let maxSpeed = sim.speeds.y;
  let maxForce = sim.speeds.z;
  let maxTurn = sim.speeds.w;

  // Reynolds steering: desired velocity at max speed along each rule, minus the velocity, times the rule's weight.
  var sf = vec3f(0.0);
  var fleeing = false;
  if (flight) {
    // StarDisplay's social forces as revised in 2015 (Hemelrijk & Hildenbrandt, S1 Equ. S5-S9), per unit mass (the CPU
    // twin's SD table). s(d): smootherstep of (d - hard sphere) / (separation radius - hard sphere) clamped to [0, 1].
    // Separation pushes from the single nearest neighbour by 1 - s(d); over the neighbours outside the rear blind angle,
    // dbar is the mean unit direction to them, cohesion wc |dbar|^2 times the mean of s(d) times the unit directions,
    // and heading alignment wah times the mean of (heading_j - heading_i).
    // Cohesion is scaled by C^2, C the centrality of Hildenbrandt et al. 2010 (Equ. 7): the length of the mean unit
    // vector to every neighbour, all directions, within 2 R_i, R_i the farthest kept neighbour's distance (capped at the
    // neighbour radius), summed in fixed point (1/4096) over the buckets the search saw: the CPU twin's sum.
    let sepSpan = max(sepR - SD_HARD, 1e-6);
    var gs = vec3f(0.0);
    var xs = vec3f(0.0);
    var hs = vec3f(0.0);
    var nCo = 0u;
    for (var r = 0u; r < kept; r = r + 1u) {
      let other = boidsIn[rankId[r]];
      let diff = other.pos.xyz - myPos;
      let d = sqrt(rankD2[r]);
      let u = diff / d;
      let x = clamp((d - SD_HARD) / sepSpan, 0.0, 1.0);
      let s = x * x * x * (x * (6.0 * x - 15.0) + 10.0);
      if (r == 0u) { gs = -u * (1.0 - s); }
      if (dot(u, fwd) >= SD_COS_VIEW) {
        xs = xs + u * s;
        let w = length(other.vel.xyz);
        if (w > 0.0) { hs = hs + other.vel.xyz / w; }
        nCo = nCo + 1u;
      }
    }
    sf = gs * (SD_WS / SD_MASS);
    if (nCo > 0u) {
      let rg = min(2.0 * sqrt(rankD2[kept - 1u]), sim.radii.x);
      let rg2 = rg * rg;
      var gSum = vec3i(0);
      var gN = 0u;
      for (var s = 0u; s < nSeen; s = s + 1u) {
        let start = grid[g + seen[s]];
        let cnt = grid[seen[s]];
        for (var k = 0u; k < cnt; k = k + 1u) {
          let j = keys[3u * n + start + k];
          if (j == i) { continue; }
          let e = sorted[start + k].pos.xyz - myPos;
          let e2 = dot(e, e);
          if (e2 <= 1e-8 || e2 > rg2) { continue; }
          gSum = gSum + vec3i(floor(e / sqrt(e2) * 4096.0 + vec3f(0.5)));
          gN = gN + 1u;
        }
      }
      let cen = min(length(vec3f(gSum)) / (4096.0 * f32(max(gN, 1u))), 1.0);
      sf = sf + xs * ((cen * cen * SD_WC) / (SD_MASS * f32(nCo))) + (hs - fwd * f32(nCo)) * (SD_WA / (SD_MASS * f32(nCo)));
    }
    // Speed control back to the cruise speed over tau, along the heading.
    sf = sf + fwd * ((sim.zonal.y - spd) / SD_TAU);
    // A small seeded random force: a unit vector from the boid's index and its position's f32 bits (the CPU's draw).
    let h1 = pcgWander(sim.debug.w ^ (i * 0x9e3779b9u) ^ bitcast<u32>(myPos.x));
    let h2 = pcgWander(h1 ^ bitcast<u32>(myPos.z));
    let rz = f32(h1) / 4294967296.0 * 2.0 - 1.0;
    let rphi = f32(h2) / 4294967296.0 * 6.283185307;
    let rr = sqrt(max(0.0, 1.0 - rz * rz));
    sf = sf + vec3f(rr * cos(rphi), rz, rr * sin(rphi)) * (SD_WRAND / SD_MASS);
    let escape = escapeFrom(i, myPos, myVel);
    if (escape.w > 0.5) {
      fleeing = true;
      sf = sf + escape.xyz * maxForce;
    }
  } else if (zonal) {
    // The high tier: SchoolSolver's rule, the zones of Couzin et al. (2002) over the kept neighbours. A neighbour in
    // the repulsion zone repels first; else a predator whose predicted closest approach falls inside its radius is
    // fled; else unit(alignment) + unit(attraction). The boid steers to the cruise speed along it over the response.
    var rep = vec3f(0.0);
    var ori = vec3f(0.0);
    var att = vec3f(0.0);
    var repelling = false;
    for (var r = 0u; r < kept; r = r + 1u) {
      let other = boidsIn[rankId[r]];
      let d = sqrt(rankD2[r]);
      let u = (other.pos.xyz - myPos) / d;
      if (d < sepR) {
        repelling = true;
        rep = rep - u;
      } else if (dot(u, fwd) >= cosHalfVision) {
        if (d <= sim.zonal.x) {
          let w = length(other.vel.xyz);
          if (w > 0.0) { ori = ori + other.vel.xyz / w; }
        } else {
          att = att + u;
        }
      }
    }
    var goal = fwd;
    if (repelling) {
      let l = length(rep);
      if (l > 0.0) { goal = rep / l; }
    } else {
      let escape = escapeFrom(i, myPos, myVel);
      if (escape.w > 0.5) {
        fleeing = true;
        goal = escape.xyz;
      } else {
        let ol = length(ori);
        let tl = length(att);
        var social = vec3f(0.0);
        if (ol > 0.0) { social = social + ori / ol; }
        if (tl > 0.0) { social = social + att / tl; }
        let sl = length(social);
        if (sl > 0.0) { goal = social / sl; }
      }
    }
    sf = (goal * sim.zonal.y - myVel) * sim.zonal.z;
  } else if (sepCount > 0u && sim.weights.x > 0.0) {
    let sl = length(sepSum);
    if (sl > 1e-5) { sf = (sepSum * (maxSpeed / sl) - myVel) * sim.weights.x; }
  }
  var af = vec3f(0.0);
  var cf = vec3f(0.0);
  if (!zonal && !flight && neighCount > 0u) {
    if (sim.weights.y > 0.0) {
      let al = length(aliSum);
      if (al > 1e-5) { af = (aliSum * (maxSpeed / al) - myVel) * sim.weights.y; }
    }
    if (sim.weights.z > 0.0) {
      let toCenter = cohSum / f32(neighCount) - myPos;
      let cl = length(toCenter);
      // Cohesion scales with centrality, 0 deep inside the flock and 1 at its rim (StarDisplay, Hildenbrandt et al.
      // 2010): the rim holds the flock together and the interior does not clump.
      let centrality = min(length(vec3f(cenSum)) / (4096.0 * f32(max(cenN, 1u))), 1.0);
      if (cl > 1e-5) { cf = (toCenter * (maxSpeed / cl) - myVel) * sim.weights.z * centrality; }
    }
  }

  var attF = vec3f(0.0);
  for (var a = 0u; a < sim.entities.x; a = a + 1u) {
    let ap = sim.attractors[2u * a];
    let ar = sim.attractors[2u * a + 1u].x;
    if (ap.w <= 0.0) { continue; }
    let toA = ap.xyz - myPos;
    let d = length(toA);
    if (d > 1e-4 && (ar <= 0.0 || d < ar)) {
      let falloff = select(1.0, 1.0 - d / ar, ar > 0.0);
      attF = attF + (toA * (maxSpeed / d) - myVel) * (ap.w * falloff);
    }
  }

  // Path following: predicted off the tube, seek a point further along the path, as an attractor does.
  if (sim.pathA.x > 0.5) {
    let pt = pathTarget(myPos + myVel * sim.pathB.y);
    if (pt.w > 0.5) {
      let toP = pt.xyz - myPos;
      let d = length(toP);
      if (d > 1e-4) { attF = attF + (toP * (maxSpeed / d) - myVel) * sim.pathB.x; }
    }
  }

  // Wander: the boid's own seeded direction, a fraction of max force (the CPU twin's flockWanderAt).
  var wanF = vec3f(0.0);
  if (sim.wander.x > 0.0) { wanF = wanderAt(i, myPos) * (sim.wander.x * maxForce); }

  // Predators push straight away, harder the closer they are: strength (1 + 2 u^2), u = 1 - d / radius.
  var predF = vec3f(0.0);
  for (var q = 0u; q < select(sim.entities.y, 0u, zonal || flight); q = q + 1u) {
    let pp = sim.predators[2u * q];
    let ps = sim.predators[2u * q + 1u].x;
    if (ps <= 0.0) { continue; }
    let away = myPos - pp.xyz;
    let d = length(away);
    if (d < pp.w && d > 1e-5) {
      let u = 1.0 - d / pp.w;
      predF = predF + away * ((ps * (1.0 + 2.0 * u * u)) / d);
      fleeing = true;
    }
  }

  var obsF = vec3f(0.0);
  var dodging = false;
  let margin = max(sim.limits.y, 0.001);
  let obsMargin = max(margin * 0.6, sepR);
  for (var o = 0u; o < sim.entities.z; o = o + 1u) {
    let op = sim.obstacles[2u * o];
    let os = sim.obstacles[2u * o + 1u].x;
    let avoidR = op.w + obsMargin;
    let away = myPos - op.xyz;
    let d = length(away);
    if (d < avoidR && d > 1e-5) {
      let t = 1.0 - d / avoidR;
      obsF = obsF + away * ((os * t * t * maxForce) / d);
      dodging = true;
    }
  }
  // A field obstacle pushes along its outward gradient within its margin, (1 - s / margin)^2, full at the surface.
  for (var f = 0u; f < sim.debug.z; f = f + 1u) {
    let fs = fieldAt(f, myPos);
    let fm = select(obsMargin, sim.fields[5u * f + 1u].w, sim.fields[5u * f + 1u].w > 0.0);
    if (fs.w < fm) {
      let t = min(1.0, 1.0 - fs.w / fm);
      obsF = obsF + fs.xyz * (sim.fields[5u * f + 2u].w * t * t * maxForce);
      dodging = true;
    }
  }

  // Containment: a push that grows with the square of the depth into the margin, capped at twice the margin.
  var bndF = vec3f(0.0);
  let bndScale = sim.weights.w * maxForce;
  let bCenter = sim.boundsCenter.xyz;
  let bHalf = sim.boundsHalf.xyz;
  let bRad = sim.boundsHalf.w;
  let rel = myPos - bCenter;
  if (sim.boundsCenter.w > 0.5) {
    let d = length(rel);
    let inner = max(0.0, bRad - margin);
    if (d > inner && d > 1e-5) {
      let t = min(2.0, (d - inner) / margin);
      bndF = -rel * ((t * t * bndScale) / d);
    }
  } else {
    let inner = max(vec3f(0.0), bHalf - vec3f(margin));
    for (var k = 0; k < 3; k = k + 1) {
      if (rel[k] > inner[k]) {
        let t = min(2.0, (rel[k] - inner[k]) / margin);
        bndF[k] = -(t * t) * bndScale;
      } else if (rel[k] < -inner[k]) {
        let t = min(2.0, (-inner[k] - rel[k]) / margin);
        bndF[k] = t * t * bndScale;
      }
    }
  }

  // The flock's own rules share maxForce; fleeing and dodging may add up to 2.5 times it.
  var acc = sf + af + cf + attF + wanF + bndF;
  let baseLen = length(acc);
  if (!flight && baseLen > maxForce) { acc = acc * (maxForce / baseLen); }
  acc = acc + predF + obsF;
  let totalCap = select(maxForce, maxForce * 2.5, fleeing || dodging);
  let totalLen = length(acc);
  if (!flight && totalLen > totalCap) { acc = acc * (totalCap / totalLen); }

  // Turning is limited to maxTurn across the heading (twice that when fleeing or dodging); StarDisplay's birds are
  // limited by their wings instead.
  let aPar = dot(acc, fwd);
  var lat = acc - fwd * aPar;
  let latLen = length(lat);
  let turnCap = select(maxTurn, maxTurn * 2.0, fleeing || dodging);
  if (!flight && latLen > turnCap) { lat = lat * (turnCap / latLen); }
  acc = fwd * aPar + lat;

  // StarDisplay's flight: no side thrust, so the sideways steering turns the bird only through its bank, which rolls
  // toward the angle whose lift gives that pull at the roll rate; lift of the weight at cruise speed times the speed
  // ratio squared along the banked up vector, thrust less drag along the heading, gravity down.
  var flightBank = 0.0;
  if (flight) {
    var rgt = vec3f(fwd.z, 0.0, -fwd.x);
    let rl = length(rgt);
    rgt = select(vec3f(1.0, 0.0, 0.0), rgt / max(rl, 1e-12), rl > 1e-4);
    let up0 = vec3f(-fwd.y * fwd.x, 1.0 - fwd.y * fwd.y, -fwd.y * fwd.z);
    let ul = length(up0);
    let up = select(vec3f(0.0, 0.0, 1.0), up0 / max(ul, 1e-12), ul > 1e-4);
    let q = (spd / sim.zonal.y) * (spd / sim.zonal.y);
    let liftA = SD_G * q;
    let pull = dot(acc, rgt);
    acc = acc - rgt * pull;
    let want = clamp(atan2(-pull, max(liftA, 1e-3)), -1.4, 1.4);
    flightBank = me.vel.w + (want - me.vel.w) * min(1.0, SD_ROLL * h);
    let thrust = SD_DRAG0 * (1.0 - q) / SD_MASS;
    acc = acc + (up * cos(flightBank) - rgt * sin(flightBank)) * liftA + fwd * thrust - vec3f(0.0, SD_G, 0.0);
  }

  // Semi-implicit Euler: velocity first, clamped to [minSpeed, maxSpeed] (1.35 times max when fleeing), then position.
  var nv = myVel + acc * h;
  var nSpd = length(nv);
  let hiSpd = select(maxSpeed, maxSpeed * 1.35, fleeing);
  if (nSpd < 1e-5) {
    nv = fwd * minSpeed;
    nSpd = minSpeed;
  } else if (nSpd < minSpeed || nSpd > hiSpd) {
    let goal = select(hiSpd, minSpeed, nSpd < minSpeed);
    nv = nv * (goal / nSpd);
    nSpd = goal;
  }
  // The boid moves by its velocity through the medium plus the medium's own.
  var np = myPos + (nv + flowAt(myPos)) * h;

  // A boid inside an obstacle is put back on its surface and bounces off it.
  let boidRad = sim.limits.z * 0.35;
  for (var o = 0u; o < sim.entities.z; o = o + 1u) {
    let op = sim.obstacles[2u * o];
    let diff = np - op.xyz;
    let d = length(diff);
    let minD = op.w + boidRad;
    if (d < minD) {
      let nrm = select(vec3f(0.0, 1.0, 0.0), diff / max(d, 1e-5), d > 1e-5);
      np = op.xyz + nrm * minD;
      let vn = dot(nv, nrm);
      if (vn < 0.0) { nv = nv - nrm * (1.5 * vn); }
    }
  }
  // And off a field obstacle: up to three steps along the gradient to the boid's radius, then the same bounce.
  for (var f = 0u; f < sim.debug.z; f = f + 1u) {
    var fs = fieldAt(f, np);
    if (fs.w >= boidRad) { continue; }
    let nrm = fs.xyz;
    for (var it = 0u; it < 3u && fs.w < boidRad; it = it + 1u) {
      np = np + fs.xyz * (boidRad - fs.w);
      fs = fieldAt(f, np);
    }
    let vn = dot(nv, nrm);
    if (vn < 0.0) { nv = nv - nrm * (1.5 * vn); }
  }

  // A boid past the bounds is put back on them and bounces.
  if (sim.boundsCenter.w > 0.5) {
    let r = np - bCenter;
    let d = length(r);
    if (d > bRad) {
      let nrm = r / d;
      np = bCenter + nrm * bRad;
      let vn = dot(nv, nrm);
      if (vn > 0.0) { nv = nv - nrm * (1.5 * vn); }
    }
  } else {
    let hi = bCenter + bHalf;
    let lo = bCenter - bHalf;
    for (var k = 0; k < 3; k = k + 1) {
      if (np[k] > hi[k]) {
        np[k] = hi[k];
        if (nv[k] > 0.0) { nv[k] = -nv[k] * 0.6; }
      } else if (np[k] < lo[k]) {
        np[k] = lo[k];
        if (nv[k] < 0.0) { nv[k] = -nv[k] * 0.6; }
      }
    }
  }

  // Bank into the turn (eased at 6 per second) and advance the flap phase faster at higher speed.
  let newFwd = nv / max(length(nv), 1e-5);
  var right2 = vec2f(newFwd.z, -newFwd.x);
  let rLen = length(right2);
  right2 = select(vec2f(1.0, 0.0), right2 / rLen, rLen > 1e-4);
  let latDotRight = lat.x * right2.x + lat.z * right2.y;
  let targetBank = clamp(-latDotRight * sim.anim.x * sim.anim.z * 0.12, -1.1, 1.1);
  let newBank = me.vel.w + (targetBank - me.vel.w) * min(1.0, h * 6.0);
  let sRatio = clamp((nSpd - minSpeed) / max(maxSpeed - minSpeed, 1e-3), 0.0, 1.0);
  let twoPi = 6.283185307;
  let rawPhase = me.pos.w + h * sim.anim.y * (0.75 + 0.55 * sRatio) * twoPi;
  let newPhase = rawPhase - floor(rawPhase / twoPi) * twoPi;

  boidsOut[i] = Boid(vec4f(np, newPhase), vec4f(nv, select(newBank, flightBank, flight)));

  // The inspected boid's record for the debug overlay (the CPU twin's debugData).
  if (sim.debug.x != 0u && i == sim.debug.y) {
    debugOut[0] = vec4f(np, newBank);
    debugOut[1] = vec4f(nv, f32(neighCount));
    debugOut[2] = vec4f(sf, f32(sepCount));
    debugOut[3] = vec4f(af, 0.0);
    debugOut[4] = vec4f(cf, 0.0);
    debugOut[5] = vec4f(predF, 0.0);
    debugOut[6] = vec4f(vec3f(c), sim.limits.w);
    debugOut[7] = vec4f(0.0, 0.0, 0.0, 1.0);
  }
}
`;

/** Instanced boid draw: each instance reads its boid, faces its velocity, banks, and flaps or swims by vertex weight. */
export const FLOCK_RENDER_WGSL = /* wgsl */ `
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct RenderUniform {
  camera: mat4x4f,
  // camera position, mesh scale
  eyeScale: vec4f,
  // direction to the light, ambient
  lightDirAmb: vec4f,
  // body colour, flap amplitude
  primaryFlap: vec4f,
  // accent colour, mode (0 bird flap, 1 fish swim)
  accentMode: vec4f,
  // light colour, encode to sRGB (1) or not (0)
  lightColorEncode: vec4f,
  // scene ambient (lit only), ground albedo
  ambientLit: vec4f,
}
@group(0) @binding(0) var<uniform> r: RenderUniform;
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
// Two vec4f a triangle corner: (position, weight), (normal, accent mix).
@group(0) @binding(2) var<storage, read> meshCorners: array<vec4f>;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) normal: vec3f,
  @location(1) color: vec3f,
  @location(2) world: vec3f,
}
// PCG hash (O'Neill 2014) of the instance, a per-boid tint in [0, 1].
fn boidHash(v: u32) -> f32 {
  var x = v * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  x = (x >> 22u) ^ x;
  return f32(x & 0xffffu) / 65535.0;
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@vertex
fn vertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) instance: u32) -> Out {
  let b = boids[instance];
  let cPos = meshCorners[corner * 2u];
  let cNrm = meshCorners[corner * 2u + 1u];
  var lp = cPos.xyz;
  var ln = cNrm.xyz;
  let w = cPos.w;
  let phase = b.pos.w;
  let amp = r.primaryFlap.w;
  if (r.accentMode.w < 0.5) {
    // Bird: the wings lift and fall with the phase, more toward the tips.
    let flap = sin(phase) * amp * w;
    lp.y = lp.y + flap * abs(lp.x);
    let tilt = flap * select(-1.0, 1.0, lp.x >= 0.0) * 0.45;
    ln = normalize(vec3f(ln.x - tilt, ln.y + 0.1, ln.z));
  } else {
    // Fish: a sideways wave that travels down the body toward the tail.
    let wave = sin(phase + lp.z * 3.5) * amp * w;
    lp.x = lp.x + wave * 0.55;
    let twist = cos(phase + lp.z * 3.5) * amp * w * 0.35;
    ln = normalize(vec3f(ln.x, ln.y, ln.z - twist));
  }
  // Frame from the velocity and world up, rolled by the bank angle.
  let spd = length(b.vel.xyz);
  let fwd = select(vec3f(0.0, 0.0, 1.0), b.vel.xyz / max(spd, 1e-5), spd > 1e-5);
  let upHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(fwd.y) > 0.96);
  let right0 = normalize(cross(upHint, fwd));
  let up0 = cross(fwd, right0);
  let cb = cos(b.vel.w);
  let sb = sin(b.vel.w);
  let right = right0 * cb + up0 * sb;
  let up = -right0 * sb + up0 * cb;
  let world = b.pos.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * r.eyeScale.w;
  var o: Out;
  o.clip = r.camera * vec4f(world, 1.0);
  o.normal = normalize(right * ln.x + up * ln.y + fwd * ln.z);
  o.color = mix(r.primaryFlap.rgb, r.accentMode.rgb, clamp(cNrm.w * 0.72 + boidHash(instance) * 0.28, 0.0, 1.0));
  o.world = world;
  return o;
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  // Lambert key light over a hemisphere ambient, with a faint rim in the accent colour.
  let n = normalize(i.normal);
  let v = normalize(r.eyeScale.xyz - i.world);
  let ndl = max(dot(n, r.lightDirAmb.xyz), 0.0);
  let hemi = 0.5 + 0.5 * n.y;
  let amb = r.lightDirAmb.w;
  let rim = pow(1.0 - max(dot(n, v), 0.0), 2.5) * 0.22;
  let lit = amb * (0.65 + 0.35 * hemi) + (1.0 - amb) * ndl;
  let rgb = i.color * r.lightColorEncode.rgb * lit + r.accentMode.rgb * rim;
  return vec4f(select(rgb, encodeSrgb(rgb), r.lightColorEncode.w > 0.5), 1.0);
}
`;

const OWN_FRAGMENT = FLOCK_RENDER_WGSL.slice(FLOCK_RENDER_WGSL.indexOf('@fragment'));

/**
 * The boid draw lit by the scene (`GPUFlockOptions.lit`): the engine's sun as core's Lambert term (colour times
 * intensity, n.l / pi), through `shadowLit` of `Shadows` when given; the ambient split into the light from above and
 * from below by the view factors (1 + n_y) / 2 and (1 - n_y) / 2 with the ground sending back its albedo g, 2A / (1 + g)
 * from above and g times that from below, which keeps the ambient's mean over every normal (as `lit` of
 * `@margoengine/vfx`); and `clusterLighting` of `Clustered` at roughness 1, no metal. `declarations` are the light and
 * shadow sources' WGSL at bind group 1.
 */
export function flockRenderWGSL(declarations: string, lights: boolean, shadows: boolean): string {
  const sun = 'i.color * r.lightColorEncode.rgb * (max(dot(n, r.lightDirAmb.xyz), 0.0) * 0.31830989)';
  return (
    declarations +
    FLOCK_RENDER_WGSL.replace(
      OWN_FRAGMENT,
      /* wgsl */ `@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  let n = normalize(i.normal);
  let g = r.ambientLit.w;
  let sky = r.ambientLit.rgb * ((1.0 + n.y) + g * (1.0 - n.y)) / (1.0 + g);
  var rgb = i.color * sky + ${shadows ? `shadowLit(${sun}, i.world, n)` : sun};
  ${lights ? 'rgb = rgb + clusterLighting(i.clip.xy, i.world, n, r.eyeScale.xyz, i.color, 1.0, 0.0, vec3f(0.04), 1.0);' : ''}
  return vec4f(select(rgb, encodeSrgb(rgb), r.lightColorEncode.w > 0.5), 1.0);
}
`,
    )
  );
}

/** Vertices of the inspected boid's overlay in {@link FLOCK_DEBUG_WGSL} (274 line segments). */
export const FLOCK_DEBUG_VERTEX_COUNT = 548;

const DEBUG_HEADER = /* wgsl */ `
struct DebugUniform {
  camera: mat4x4f,
  // bounds centre, shape (0 box, 1 sphere)
  boundsCenterShape: vec4f,
  // box half size, sphere radius
  boundsHalfRad: vec4f,
  // neighbour radius, separation radius, half the vision angle, unused
  radiiVision: vec4f,
  // grid, perception, vectors, encode to sRGB
  flags: vec4f,
  // seconds of travel a velocity line shows, max speed, unused, unused
  velocity: vec4f,
}
@group(0) @binding(0) var<uniform> d: DebugUniform;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) color: vec3f,
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  return vec4f(select(i.color, encodeSrgb(i.color), d.flags.w > 0.5), 1.0);
}
`;

/** Debug overlay, every boid: a line along its velocity, blue when slow and red at max speed. */
export const FLOCK_VELOCITY_WGSL =
  DEBUG_HEADER +
  /* wgsl */ `
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@vertex
fn vertex(@builtin(vertex_index) vid: u32, @builtin(instance_index) instance: u32) -> Out {
  let b = boids[instance];
  let tip = b.pos.xyz + b.vel.xyz * d.velocity.x;
  let t = clamp(length(b.vel.xyz) / max(d.velocity.y, 1e-5), 0.0, 1.0);
  var o: Out;
  o.clip = d.camera * vec4f(select(b.pos.xyz, tip, vid == 1u), 1.0);
  o.color = mix(vec3f(0.2, 0.55, 1.0), vec3f(1.0, 0.25, 0.2), t);
  return o;
}
`;

/** Debug overlay, the inspected boid: bounds, its grid cell and neighbourhood, vision cone, radii and steering vectors. */
export const FLOCK_DEBUG_WGSL =
  DEBUG_HEADER +
  /* wgsl */ `
// The step pass's record of the inspected boid (FLOCK_STEP_WGSL debugOut).
@group(0) @binding(1) var<storage, read> debugBuf: array<vec4f, 8>;
// Edge 0 to 11 of a box, one end (endBit 0 or 1), as a corner of the cube [-1, 1]^3.
fn boxEdgeVertex(edgeIdx: u32, endBit: u32, center: vec3f, size: vec3f) -> vec3f {
  var a = vec3f(0.0);
  var b = vec3f(0.0);
  switch (edgeIdx) {
    case 0u: { a = vec3f(-1.0, -1.0, -1.0); b = vec3f(1.0, -1.0, -1.0); }
    case 1u: { a = vec3f(1.0, -1.0, -1.0); b = vec3f(1.0, -1.0, 1.0); }
    case 2u: { a = vec3f(1.0, -1.0, 1.0); b = vec3f(-1.0, -1.0, 1.0); }
    case 3u: { a = vec3f(-1.0, -1.0, 1.0); b = vec3f(-1.0, -1.0, -1.0); }
    case 4u: { a = vec3f(-1.0, 1.0, -1.0); b = vec3f(1.0, 1.0, -1.0); }
    case 5u: { a = vec3f(1.0, 1.0, -1.0); b = vec3f(1.0, 1.0, 1.0); }
    case 6u: { a = vec3f(1.0, 1.0, 1.0); b = vec3f(-1.0, 1.0, 1.0); }
    case 7u: { a = vec3f(-1.0, 1.0, 1.0); b = vec3f(-1.0, 1.0, -1.0); }
    case 8u: { a = vec3f(-1.0, -1.0, -1.0); b = vec3f(-1.0, 1.0, -1.0); }
    case 9u: { a = vec3f(1.0, -1.0, -1.0); b = vec3f(1.0, 1.0, -1.0); }
    case 10u: { a = vec3f(1.0, -1.0, 1.0); b = vec3f(1.0, 1.0, 1.0); }
    default: { a = vec3f(-1.0, -1.0, 1.0); b = vec3f(-1.0, 1.0, 1.0); }
  }
  return center + select(a, b, endBit == 1u) * size;
}
@vertex
fn vertex(@builtin(vertex_index) vid: u32) -> Out {
  let seg = vid >> 1u;
  let endBit = vid & 1u;
  var o: Out;
  // Unused segments are put outside the clip volume.
  o.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  o.color = vec3f(1.0);
  let showGrid = d.flags.x > 0.5;
  let showPerc = d.flags.y > 0.5;
  let showVecs = d.flags.z > 0.5;
  let twoPi = 6.283185307;
  let bPos = debugBuf[0].xyz;
  let bVel = debugBuf[1].xyz;
  let hasBoid = debugBuf[7].w > 0.5;
  let spd = length(bVel);
  let fwd = select(vec3f(0.0, 0.0, 1.0), bVel / max(spd, 1e-5), spd > 1e-5);
  let upHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(fwd.y) > 0.96);
  let right = normalize(cross(upHint, fwd));
  let up = cross(fwd, right);
  var world = vec3f(0.0);
  var col = vec3f(0.35, 0.75, 1.0);
  var shown = false;

  if (seg < 12u) {
    // Segments 0 to 11: the box bounds.
    if (showGrid && d.boundsCenterShape.w < 0.5) {
      world = boxEdgeVertex(seg, endBit, d.boundsCenterShape.xyz, d.boundsHalfRad.xyz);
      col = vec3f(0.35, 0.78, 1.0);
      shown = true;
    }
  } else if (seg < 108u) {
    // 12 to 107: three great circles of the sphere bounds.
    if (showGrid && d.boundsCenterShape.w > 0.5) {
      let local = seg - 12u;
      let ring = local / 32u;
      let ang = f32(local % 32u + endBit) * (twoPi / 32.0);
      var dir = vec3f(cos(ang), 0.0, sin(ang));
      if (ring == 1u) { dir = vec3f(cos(ang), sin(ang), 0.0); }
      else if (ring == 2u) { dir = vec3f(0.0, cos(ang), sin(ang)); }
      world = d.boundsCenterShape.xyz + dir * d.boundsHalfRad.w;
      col = vec3f(0.35, 0.78, 1.0);
      shown = true;
    }
  } else if (seg < 132u) {
    // 108 to 119: the boid's grid cell; 120 to 131: its 3 x 3 x 3 neighbourhood.
    if (showGrid && hasBoid) {
      let cell = debugBuf[6];
      let cellCenter = (cell.xyz + vec3f(0.5)) * cell.w;
      let inner = seg < 120u;
      world = boxEdgeVertex(select(seg - 120u, seg - 108u, inner), endBit, cellCenter, vec3f(cell.w * select(1.5, 0.5, inner)));
      col = select(vec3f(0.95, 0.62, 0.18), vec3f(1.0, 0.92, 0.25), inner);
      shown = true;
    }
  } else if (seg < 180u) {
    // 132 to 179: two circles of the separation sphere.
    if (showPerc && hasBoid) {
      let local = seg - 132u;
      let ang = f32(local % 24u + endBit) * (twoPi / 24.0);
      let axisA = select(right, up, local / 24u == 1u);
      world = bPos + (fwd * cos(ang) + axisA * sin(ang)) * d.radiiVision.y;
      col = vec3f(1.0, 0.32, 0.35);
      shown = true;
    }
  } else if (seg < 228u) {
    // 180 to 227: two arcs of the neighbour radius across the vision cone.
    if (showPerc && hasBoid) {
      let local = seg - 180u;
      let halfAng = d.radiiVision.z;
      let t0 = -halfAng + f32(local % 24u + endBit) * (2.0 * halfAng / 24.0);
      let axisA = select(right, up, local / 24u == 1u);
      world = bPos + (fwd * cos(t0) + axisA * sin(t0)) * d.radiiVision.x;
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 252u) {
    // 228 to 251: the cone's rim at the neighbour radius.
    if (showPerc && hasBoid) {
      let halfAng = d.radiiVision.z;
      let phi = f32(seg - 228u + endBit) * (twoPi / 24.0);
      world = bPos + fwd * (cos(halfAng) * d.radiiVision.x) + (right * cos(phi) + up * sin(phi)) * (sin(halfAng) * d.radiiVision.x);
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 256u) {
    // 252 to 255: four rays from the boid to the rim, when the cone is not a full sphere.
    if (showPerc && hasBoid && d.radiiVision.z < 3.09) {
      let halfAng = d.radiiVision.z;
      let phi = f32(seg - 252u) * 1.5707963;
      let tip = bPos + fwd * (cos(halfAng) * d.radiiVision.x) + (right * cos(phi) + up * sin(phi)) * (sin(halfAng) * d.radiiVision.x);
      world = select(bPos, tip, endBit == 1u);
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 259u) {
    // 256 to 258: a small world-axis cross on the boid.
    if ((showVecs || showPerc) && hasBoid) {
      let span = max(d.radiiVision.y * 0.3, 0.35);
      var axis = vec3f(span, 0.0, 0.0);
      if (seg == 257u) { axis = vec3f(0.0, span, 0.0); }
      else if (seg == 258u) { axis = vec3f(0.0, 0.0, span); }
      world = select(bPos - axis, bPos + axis, endBit == 1u);
      col = vec3f(1.0);
      shown = true;
    }
  } else if (seg < 274u) {
    // 259 to 273: five arrows (shaft and two head strokes): velocity white, separation red, alignment cyan,
    // cohesion green, predator orange.
    if (showVecs && hasBoid) {
      let local = seg - 259u;
      let vecIdx = local / 3u;
      let part = local % 3u;
      var vecVal = debugBuf[2u + min(vecIdx, 4u) - 1u].xyz * 0.18;
      col = vec3f(1.0, 0.55, 0.15);
      if (vecIdx == 0u) { vecVal = bVel * 0.25; col = vec3f(1.0); }
      else if (vecIdx == 1u) { col = vec3f(1.0, 0.28, 0.35); }
      else if (vecIdx == 2u) { col = vec3f(0.22, 0.88, 1.0); }
      else if (vecIdx == 3u) { col = vec3f(0.28, 0.95, 0.45); }
      let vLen = length(vecVal);
      if (vLen > 0.02) {
        let len = min(vLen, max(d.radiiVision.x * 1.4, 3.0));
        let vDir = vecVal / vLen;
        let tip = bPos + vDir * len;
        let sideHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(vDir.y) > 0.92);
        let side = normalize(cross(sideHint, vDir));
        let headLen = min(len * 0.25, 0.4);
        if (part == 0u) {
          world = select(bPos, tip, endBit == 1u);
        } else {
          let s = select(-1.0, 1.0, part == 1u);
          world = select(tip, tip - vDir * headLen + side * (headLen * 0.5 * s), endBit == 1u);
        }
        shown = true;
      }
    }
  }
  if (shown) {
    o.clip = d.camera * vec4f(world, 1.0);
    o.color = col;
  }
  return o;
}
`;
