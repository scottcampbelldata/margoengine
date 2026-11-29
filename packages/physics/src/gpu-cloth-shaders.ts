// WGSL of `@margoengine/physics/gpu-cloth`: the five compute passes of a substep and the surface pass, each the GPU form of
// one loop of the CPU twin (gpu-cloth-sim.ts), in the same order. Group 0 holds the substep's record; group 1 the pass's
// buffers. No atomics: every thread writes only its own particle or, in an edge pass, the two particles of its edge, which
// no other edge of the colour touches, so a run gives the same bits every time on one GPU and driver.

/**
 * The substep record, the first 96 bytes of a 256-byte slot (packClothFrame writes it). dt is the substep length, s;
 * alpha0 the share of the frame done when the substep starts (pins and colliders move by it) and alpha1 the share done
 * when it ends; time the cloth time at its end, s (the wind's gusts); damp the velocity factor of a substep,
 * exp(-damping dt); dragK 1/2 rho Cd; thickness the distance kept from colliders, m; count the particles; compliance
 * stretch, shear and bend, m/N; tetherStretch 1 + the tethers' slack; sweeps the vertex-block sweeps a substep; pull the
 * target shape's (2 pi frequency)^2, 1/s^2 (0 with no target); seed
 * the shift of the gusts' field the cloth's seed picks, m; gusts the placed gusts blowing this substep, two vec4f each
 * (centre and radius, then the velocity already scaled by the gust's rise and fall over its life).
 */
const SIM = /* wgsl */ `
struct Sim {
  dt: f32,
  alpha0: f32,
  alpha1: f32,
  time: f32,
  gravity: vec3f,
  damp: f32,
  wind: vec3f,
  turbulence: f32,
  dragK: f32,
  thickness: f32,
  friction: f32,
  count: u32,
  compliance: vec3f,
  pinCount: u32,
  colliderCount: u32,
  tetherStretch: f32,
  sweeps: u32,
  pull: f32,
  seed: vec3f,
  gustCount: u32,
  gusts: array<vec4f, 8>,
  tieBodies: u32,
  tieTethers: u32,
}
@group(0) @binding(0) var<uniform> sim: Sim;
`;

/**
 * Integrate: each free particle's velocity takes the last substep's corrections, damping, the wind's drag through its faces
 * and gravity, and the particle moves by it. The velocity is state of its own, so float32 positions far from the origin
 * do not round small accelerations away (as (x - previous) / dt would).
 *
 * state holds [0, count) particles (xyz, w = inverse mass, 0 when pinned), [count, 2 count) velocities and
 * [2 count, 3 count) where the substep's integrate put each particle (its prediction), before the constraints and
 * colliders moved it. normals holds xyz the particle's unit normal from the last surface pass, w its third of its
 * triangles' rest area. windAt is the base wind varied by smooth gusts along and across it (windAt in
 * gpu-cloth-sim.ts). A pinned particle is skipped: the pin pass places it. The drag is a flat plate's on the air
 * through the face, 1/2 rho Cd A |u_n| u_n, capped so it cannot reverse u_n in a substep. With a target shape
 * (sim.pull above 0) the particle is also drawn toward its point of the shape as CLOTH_TARGET_FIT_WGSL placed it.
 */
export const CLOTH_INTEGRATE_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> normals: array<vec4f>;
@group(1) @binding(2) var<storage, read> shape: array<vec4f>;
@group(1) @binding(3) var<storage, read> fit: array<vec4f>;

fn windAt(at: vec3f, t: f32) -> vec3f {
  var placed = vec3f(0.0);
  for (var g = 0u; g < sim.gustCount; g++) {
    let c = sim.gusts[2u * g];
    let d = at - c.xyz;
    let q = dot(d, d) / (c.w * c.w);
    if (q < 1.0) { placed += sim.gusts[2u * g + 1u].xyz * ((1.0 - q) * (1.0 - q)); }
  }
  let p = at + sim.seed;
  let gust = sin(0.9 * p.x + 1.7 * t) * cos(1.1 * p.z + 1.3 * t) + 0.5 * sin(2.3 * p.y - 2.9 * t + 1.1 * p.x);
  let speed = length(sim.wind);
  let side = sim.turbulence * speed * 0.5 * sin(1.3 * p.x + 0.7 * p.z + 2.3 * t);
  let up = sim.turbulence * speed * 0.3 * sin(0.8 * p.y + 1.9 * p.z - 1.7 * t);
  let k = 1.0 + sim.turbulence * gust;
  var s = speed;
  if (s == 0.0) { s = 1.0; }
  return placed + vec3f(sim.wind.x * k - side * sim.wind.z / s, sim.wind.y * k + up, sim.wind.z * k + side * sim.wind.x / s);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= sim.count) { return; }
  let p = state[i];
  if (p.w == 0.0) { return; }
  let n2 = 2u * sim.count;
  var v = (state[sim.count + i].xyz + (p.xyz - state[n2 + i].xyz) / sim.dt) * sim.damp;
  let nrm = normals[i];
  if (sim.dragK > 0.0 && nrm.w > 0.0) {
    let un = dot(windAt(p.xyz, sim.time) - v, nrm.xyz);
    let k = min(sim.dragK * nrm.w * p.w * abs(un) * sim.dt, 1.0);
    v = v + nrm.xyz * (un * k);
  }
  v = v + sim.gravity * sim.dt;
  if (sim.pull > 0.0) {
    let q = shape[i].xyz;
    let goal = ((fit[5].xyz - p.xyz) + fit[0].xyz) + (fit[1].xyz * q.x + fit[2].xyz * q.y + fit[3].xyz * q.z + fit[4].xyz);
    v = v + goal * (sim.pull * sim.dt);
  }
  let x = p.xyz + v * sim.dt;
  state[sim.count + i] = vec4f(v, 0.0);
  state[i] = vec4f(x, p.w);
  state[n2 + i] = vec4f(x, 0.0);
}
`;

/**
 * The target shape's fit, one workgroup of 64 (shape matching's goal, Mueller et al. 2005): thread t sums over the free
 * particles t, t + 64, ... the mass, the mass-weighted offsets from particle 0 (so float32 keeps them far from the origin),
 * the mass-weighted shape points and their outer products; a fixed tree joins the threads. Thread 0 then takes the rotation
 * nearest the covariance A = sum m (x - c)(q - g)^T by a one-sided Jacobi singular value decomposition (Hestenes 1958):
 * four sweeps turn A's columns pairwise until they are orthogonal (A V = U S), the two longest give two axes each side and
 * their cross products the third, so the rotation is proper and a flat or mirrored shape is fitted as well as a solid one.
 * fit takes the centre of mass from particle 0 and the mass, the rotation's three columns, minus the rotated shape
 * centre, and where particle 0 was: particle i's goal is fit[5] + fit[0] + R shape[i] + fit[4], taken from the particle
 * as (fit[5] - x) + ..., so the pull keeps float32's precision of the cloth's size, not of its distance from the origin.
 * The pulls m pull (goal - x) then add to no force and no torque.
 */
export const CLOTH_TARGET_FIT_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> shape: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> fit: array<vec4f>;
var<workgroup> sums: array<f32, 1024>;

fn across(u: vec3f) -> vec3f {
  var axis = vec3f(1.0, 0.0, 0.0);
  if (abs(u.x) >= 0.6) { axis = vec3f(0.0, 1.0, 0.0); }
  return normalize(cross(axis, u));
}

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_id) lid: vec3u) {
  let t = lid.x;
  let first = state[0].xyz;
  var s: array<f32, 16>;
  for (var i = t; i < sim.count; i += 64u) {
    let p = state[i];
    if (p.w > 0.0) {
      let m = 1.0 / p.w;
      let d = m * (p.xyz - first);
      let q = shape[i].xyz;
      s[0] += m;
      for (var r = 0u; r < 3u; r++) {
        s[1u + r] += d[r];
        s[4u + r] += m * q[r];
        for (var c = 0u; c < 3u; c++) { s[7u + 3u * r + c] += d[r] * q[c]; }
      }
    }
  }
  for (var k = 0u; k < 16u; k++) { sums[t * 16u + k] = s[k]; }
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride /= 2u) {
    if (t < stride) {
      for (var k = 0u; k < 16u; k++) { sums[t * 16u + k] += sums[(t + stride) * 16u + k]; }
    }
    workgroupBarrier();
  }
  if (t != 0u) { return; }
  let mass = sums[0];
  if (mass == 0.0) { return; }
  let sd = vec3f(sums[1], sums[2], sums[3]);
  let g = vec3f(sums[4], sums[5], sums[6]) / mass;
  var a: array<vec3f, 3>;
  var v: array<vec3f, 3>;
  for (var c = 0u; c < 3u; c++) {
    a[c] = vec3f(sums[7u + c], sums[10u + c], sums[13u + c]) - sd * g[c];
    v[c] = vec3f(0.0);
    v[c][c] = 1.0;
  }
  for (var sweep = 0u; sweep < 4u; sweep++) {
    for (var p = 0u; p < 3u; p++) {
      let q = (p + 1u) % 3u;
      let al = dot(a[p], a[p]);
      let be = dot(a[q], a[q]);
      let ga = dot(a[p], a[q]);
      if (abs(ga) > 1e-12 * sqrt(al * be)) {
        let z = (be - al) / (2.0 * ga);
        var tn = 1.0 / (abs(z) + sqrt(1.0 + z * z));
        if (z < 0.0) { tn = -tn; }
        let cs = inverseSqrt(1.0 + tn * tn);
        let sn = cs * tn;
        let ap = a[p];
        a[p] = cs * ap - sn * a[q];
        a[q] = sn * ap + cs * a[q];
        let vp = v[p];
        v[p] = cs * vp - sn * v[q];
        v[q] = sn * vp + cs * v[q];
      }
    }
  }
  var least = 0u;
  if (dot(a[1], a[1]) < dot(a[least], a[least])) { least = 1u; }
  if (dot(a[2], a[2]) < dot(a[least], a[least])) { least = 2u; }
  let i = (least + 1u) % 3u;
  let j = (least + 2u) % 3u;
  let ni = dot(a[i], a[i]);
  let nj = dot(a[j], a[j]);
  var u1 = vec3f(1.0, 0.0, 0.0);
  var u2 = vec3f(0.0, 1.0, 0.0);
  var vi = u1;
  var vj = u2;
  if (max(ni, nj) > 0.0) {
    vi = v[i];
    vj = v[j];
    if (min(ni, nj) > 1e-10 * max(ni, nj)) {
      u1 = normalize(a[i]);
      u2 = normalize(a[j] - dot(a[j], u1) * u1);
    } else if (ni >= nj) {
      u1 = normalize(a[i]);
      u2 = across(u1);
    } else {
      u2 = normalize(a[j]);
      u1 = -across(u2);
    }
  }
  let u3 = cross(u1, u2);
  let v3 = cross(vi, vj);
  var back = vec3f(0.0);
  for (var c = 0u; c < 3u; c++) {
    let column = u1 * vi[c] + u2 * vj[c] + u3 * v3[c];
    fit[1u + c] = vec4f(column, 0.0);
    back -= column * g[c];
  }
  fit[0] = vec4f(sd / mass, mass);
  fit[4] = vec4f(back, 0.0);
  fit[5] = vec4f(first, 0.0);
}
`;

/**
 * Pins: each held particle moves from where its pin was to where it is, by the substep's share of the frame. pins holds
 * two vec4 a pin: (from xyz, particle index bits), (to xyz, 0).
 */
export const CLOTH_PIN_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> pins: array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let k = gid.x;
  if (k >= sim.pinCount) { return; }
  let a = pins[2u * k];
  let b = pins[2u * k + 1u];
  let i = bitcast<u32>(a.w);
  let x = mix(a.xyz, b.xyz, sim.alpha1);
  state[i] = vec4f(x, 0.0);
  state[sim.count + i] = vec4f((b.xyz - a.xyz) * (sim.alpha1 - sim.alpha0) / sim.dt, 0.0);
  state[2u * sim.count + i] = vec4f(x, 0.0);
}
`;

/**
 * Edges of one colour: an XPBD distance constraint each (Macklin, Mueller and Chentanez 2016), one solve a substep.
 * edges holds this colour's edges only (the binding's slice): (i, j, rest length bits, kind); i = 0xffffffff pads the
 * slice. The multiplier starts at zero each substep (small steps, Macklin et al. 2019):
 * dl = -C / (w_i + w_j + alpha / dt^2).
 */
export const CLOTH_EDGES_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> edges: array<vec4u>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= arrayLength(&edges)) { return; }
  let ed = edges[e];
  if (ed.x == 0xffffffffu) { return; }
  let pi = state[ed.x];
  let pj = state[ed.y];
  let ws = pi.w + pj.w;
  if (ws == 0.0) { return; }
  let d = pi.xyz - pj.xyz;
  let len = length(d);
  if (len < 1e-9) { return; }
  let c = len - bitcast<f32>(ed.z);
  let dl = -c / (ws + sim.compliance[ed.w] / (sim.dt * sim.dt));
  let n = d / len;
  state[ed.x] = vec4f(pi.xyz + n * (pi.w * dl), pi.w);
  state[ed.y] = vec4f(pj.xyz - n * (pj.w * dl), pj.w);
}
`;

/**
 * Measured bending of one element colour: each element (a triangle and the far corners across its sides, gpu-cloth-bend.ts)
 * holds its three curvature components in turn, each a linear vector constraint C = sum r_j x_j, one XPBD solve a substep
 * (Macklin, Mueller and Chentanez 2016): dl = -C / (sum w_j r_j^2 + alpha / dt^2), x_j += w_j r_j dl. The r_j sum to zero,
 * so C is taken from particle 0's place and does not lose its digits far from the origin. bends holds this colour's
 * elements only (the binding's slice), 32 words each: six particles (0xffffffff for none; in slot 0 it pads the slice),
 * three components' six coefficients (f32 bits), three compliances (f32 bits), five spare.
 */
export const CLOTH_BENDS_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> bends: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let e = gid.x;
  if (e >= arrayLength(&bends) / 32u) { return; }
  let o = e * 32u;
  if (bends[o] == 0xffffffffu) { return; }
  var x: array<vec4f, 6>;
  for (var j = 0u; j < 6u; j++) {
    let p = bends[o + j];
    if (p != 0xffffffffu) { x[j] = state[p]; }
  }
  let base = x[0].xyz;
  for (var k = 0u; k < 3u; k++) {
    let alpha = bitcast<f32>(bends[o + 24u + k]) / (sim.dt * sim.dt);
    var value = vec3f(0.0);
    var den = alpha;
    for (var j = 0u; j < 6u; j++) {
      if (bends[o + j] == 0xffffffffu) { continue; }
      let r = bitcast<f32>(bends[o + 6u + 6u * k + j]);
      value += r * (x[j].xyz - base);
      den += x[j].w * r * r;
    }
    if (!(den > 0.0)) { continue; }
    for (var j = 0u; j < 6u; j++) {
      if (bends[o + j] == 0xffffffffu || x[j].w == 0.0) { continue; }
      let s = x[j].w * bitcast<f32>(bends[o + 6u + 6u * k + j]) / den;
      x[j] = vec4f(x[j].xyz - s * value, x[j].w);
    }
  }
  for (var j = 0u; j < 6u; j++) {
    let p = bends[o + j];
    if (p != 0xffffffffu) { state[p] = x[j]; }
  }
}
`;

/**
 * Tethers: each free particle kept within its rest distance along the cloth (times 1 + slack) of its nearest pin, a long
 * range attachment (Kim, Chentanez and Mueller 2012): one-sided, the pin does not move. tethers holds two words a
 * particle: its nearest pin's index (0xffffffff for none, or for a pin itself; bit 31 set for a particle tied both ways,
 * which CLOTH_TIES_WGSL holds with its body) and the rest distance's bits.
 */
export const CLOTH_TETHER_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> tethers: array<vec2u>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= sim.count) { return; }
  let t = tethers[i];
  let p = state[i];
  if (t.x == 0xffffffffu || (t.x & 0x80000000u) != 0u || p.w == 0.0) { return; }
  let a = state[t.x].xyz;
  let d = p.xyz - a;
  let l = length(d);
  let most = bitcast<f32>(t.y) * sim.tetherStretch;
  if (!(l > most)) { return; }
  state[i] = vec4f(a + d * (most / l), p.w);
}
`;

/** The rotation of v by q, and the normalised blend of two rotations along the shorter way. */
const QUAT = /* wgsl */ `
fn rot(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}
fn qmix(a: vec4f, b: vec4f, t: f32) -> vec4f {
  var bb = b;
  if (dot(a, b) < 0.0) { bb = -b; }
  return normalize(mix(a, bb, t));
}
`;

/**
 * The tied bodies' records (TIE_IN4 vec4 each) and corrections (TIE_OUT4 each, from OUT_BASE): quaternion product,
 * conjugate, normalise and small turn; a body's world inverse inertia times v at turn q (locked axes give nothing);
 * eff is I^-1 (r x n) and the body's inverse mass along n at its point r (Mueller et al. 2020).
 */
const TIE_FNS = /* wgsl */ `
const TIE_IN4 = 12u;
const TIE_OUT4 = 6u;
const OUT_BASE = 384u;
fn qmul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}
fn conj(q: vec4f) -> vec4f { return vec4f(-q.xyz, q.w); }
fn qnorm(q: vec4f) -> vec4f {
  let l = length(q);
  if (l > 0.0) { return q / l; }
  return vec4f(0.0, 0.0, 0.0, 1.0);
}
fn turned(q: vec4f, t: vec3f) -> vec4f { return qnorm(q + 0.5 * qmul(vec4f(t, 0.0), q)); }
fn inertia(rb: u32, q: vec4f, v: vec3f) -> vec3f {
  let lock = ties[rb + 7u].xyz;
  let l = rot(conj(q), v * lock) * ties[rb + 6u].xyz;
  return rot(q, l) * lock;
}
fn arm_turn(rb: u32, cor: u32) -> vec4f {
  return qmul(ties[cor + 2u], qmix(ties[rb + 3u], ties[rb + 4u], sim.alpha1));
}
fn eff(rb: u32, r: vec3f, n: vec3f, q: vec4f) -> vec4f {
  let rn = cross(r, n);
  let irn = inertia(rb, qmul(q, ties[rb + 5u]), rn);
  return vec4f(irn, dot(ties[rb + 2u].xyz * n, n) + dot(rn, irn));
}
`;

/**
 * A particle at x (begun at `start`) against collider o, posed at (x0, q0) a substep ago and (x1, q1) now: xyz where it
 * is pushed out to the thickness and its slide held back, w 1; or x, w 0 when it is clear.
 */
const PUSH = /* wgsl */ `
fn voxel(off: u32, i: u32, j: u32, k: u32, sx: u32, sxy: u32) -> f32 {
  return sdf[off + i + j * sx + k * sxy];
}
fn field(o: u32, local: vec3f) -> vec4f {
  let size = bitcast<vec3u>(shapes[o + 7u].xyz);
  let spacing = shapes[o + 6u].xyz;
  let g = (local - shapes[o + 5u].xyz) / spacing;
  let top = vec3f(size - vec3u(1u));
  if (any(g < vec3f(0.0)) || any(g > top)) { return vec4f(0.0, 0.0, 0.0, -1e38); }
  let c = min(vec3u(floor(g)), size - vec3u(2u));
  let f = g - vec3f(c);
  let sx = size.x;
  let sxy = size.x * size.y;
  let b = bitcast<u32>(shapes[o].y) + c.x + c.y * sx + c.z * sxy;
  let v000 = voxel(b, 0u, 0u, 0u, sx, sxy);
  let v100 = voxel(b, 1u, 0u, 0u, sx, sxy);
  let v010 = voxel(b, 0u, 1u, 0u, sx, sxy);
  let v110 = voxel(b, 1u, 1u, 0u, sx, sxy);
  let v001 = voxel(b, 0u, 0u, 1u, sx, sxy);
  let v101 = voxel(b, 1u, 0u, 1u, sx, sxy);
  let v011 = voxel(b, 0u, 1u, 1u, sx, sxy);
  let v111 = voxel(b, 1u, 1u, 1u, sx, sxy);
  let c00 = v000 + (v100 - v000) * f.x;
  let c10 = v010 + (v110 - v010) * f.x;
  let c01 = v001 + (v101 - v001) * f.x;
  let c11 = v011 + (v111 - v011) * f.x;
  let c0 = c00 + (c10 - c00) * f.y;
  let c1 = c01 + (c11 - c01) * f.y;
  let dx0 = (v100 - v000) * (1.0 - f.y) + (v110 - v010) * f.y;
  let dx1 = (v101 - v001) * (1.0 - f.y) + (v111 - v011) * f.y;
  let grad = vec3f((dx0 * (1.0 - f.z) + dx1 * f.z), ((c10 - c00) * (1.0 - f.z) + (c11 - c01) * f.z), (c1 - c0)) / spacing;
  return vec4f(grad, c0 + (c1 - c0) * f.z);
}
fn push(o: u32, x: vec3f, start: vec3f, x0: vec3f, q0: vec4f, x1: vec3f, q1: vec4f) -> vec4f {
    let head = shapes[o];
    let kind = bitcast<u32>(head.x);
    let local = rot(vec4f(-q1.xyz, q1.w), x - x1);
    var dist = 1e30;
    var n = vec3f(0.0, 1.0, 0.0);
    if (kind <= 1u) {
      var h = 0.0;
      if (kind == 1u) { h = head.w; }
      let v = local - vec3f(0.0, clamp(local.y, -h, h), 0.0);
      let l = length(v);
      if (l > 1e-9) { n = v / l; }
      dist = l - head.z - sim.thickness;
    } else if (kind == 2u) {
      let e = shapes[o + 5u].xyz;
      let g = abs(local) - e;
      let out = length(max(g, vec3f(0.0)));
      if (out > 0.0) {
        n = sign(local) * max(g, vec3f(0.0)) / out;
        dist = out - sim.thickness;
      } else {
        var a = 2u;
        if (g.x >= g.y && g.x >= g.z) { a = 0u; } else if (g.y >= g.z) { a = 1u; }
        n = vec3f(0.0);
        n[a] = select(1.0, -1.0, local[a] < 0.0);
        dist = g[a] - sim.thickness;
      }
    } else if (kind == 3u) {
      dist = local.y - sim.thickness;
    } else {
      let f = field(o, local);
      let l = length(f.xyz);
      if (f.w > -1e30 && l > 1e-12) {
        n = f.xyz / l;
        dist = f.w - sim.thickness;
      }
    }
    if (!(dist < 0.0)) { return vec4f(x, 0.0); }
    let lc = local - n * dist;
    let w0 = x0 + rot(q0, lc);
    let nw = rot(q1, n);
    let pw = x1 + rot(q1, lc);
    let r = w0 - start;
    let t = r - nw * dot(r, nw);
    let lt = length(t);
    var k = 0.0;
    if (lt > 0.0) { k = min(1.0, shapes[o + 1u].w * -dist / lt); }
    return vec4f(pw - t * k, 1.0);
}
`;

/**
 * Ties both ways (cloth-kernel/src/lib.rs `solve_ties`, the same steps in the same order): one invocation, every body a
 * tie holds solved inside the substep as a rigid body of its own mass and inertia (Mueller, Macklin, Chentanez, Jeschke
 * and Kim 2020), as a correction (offset, velocity, turn, spin) to the path the rigid world stepped it on this frame. ties
 * holds TIE_IN / 4 vec4 a body's record from 0 (gpu-cloth.ts `tieRecords`: centre of mass at the frame's start, w the
 * absorb flag; at its end, w the fresh flag; inverse mass; turn at the start and end; principal frame; inverse principal
 * inertia; free turning axes; then the correction given to the body since, taken off at the frame's first substep), and
 * from 32 records on TIE_OUT / 4 vec4 a body's correction (offset, velocity, turn, spin, and the offset and turn at the
 * substep's start). A tie's pin record holds its arm from the centre of mass in the body's frame in place of its start,
 * and its record number plus one in its last word. Each tie is a zero-length XPBD attachment along the gap n,
 * dl = -C / (w_p + n M^-1 n + (r x n) I^-1 (r x n)); a tied particle's tether (anchor word with bit 31) brings particle and
 * body point back together, the body taking j = -C / w_b along it. One invocation keeps a body's ties in pin order.
 * Uncompiled until the final pass's check:wgsl and gpu-cloth-check.mjs (Node's Dawn segfaults on every cloth shader here).
 */
export const CLOTH_TIES_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> pins: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> ties: array<vec4f>;
@group(1) @binding(3) var<storage, read> tethers: array<vec2u>;
${QUAT}${TIE_FNS}
@compute @workgroup_size(1)
fn main() {
  let start0 = sim.alpha0 == 0.0;
  for (var b = 0u; b < sim.tieBodies; b++) {
    let rb = b * TIE_IN4;
    let cor = OUT_BASE + b * TIE_OUT4;
    var dx = ties[cor].xyz;
    var dv = ties[cor + 1u].xyz;
    var dq = ties[cor + 2u];
    var dw = ties[cor + 3u].xyz;
    if (start0 && ties[rb + 1u].w > 0.0) {
      dx = vec3f(0.0);
      dv = vec3f(0.0);
      dq = vec4f(0.0, 0.0, 0.0, 1.0);
      dw = vec3f(0.0);
    }
    if (start0 && ties[rb].w > 0.0) {
      dx -= ties[rb + 8u].xyz;
      dv -= ties[rb + 9u].xyz;
      dq = qnorm(qmul(dq, conj(ties[rb + 10u])));
      dw -= ties[rb + 11u].xyz;
    }
    ties[cor + 1u] = vec4f(dv, 0.0);
    ties[cor + 3u] = vec4f(dw, 0.0);
    ties[cor + 4u] = vec4f(dx, 0.0);
    ties[cor + 5u] = dq;
    ties[cor] = vec4f(dx + dv * sim.dt, 0.0);
    ties[cor + 2u] = turned(dq, dw * sim.dt);
  }
  for (var k = 0u; k < sim.pinCount; k++) {
    let a = pins[2u * k];
    let tag = pins[2u * k + 1u].w;
    if (!(tag > 0.0)) { continue; }
    let b = u32(tag) - 1u;
    let rb = b * TIE_IN4;
    let cor = OUT_BASE + b * TIE_OUT4;
    let i = bitcast<u32>(a.w);
    var p = state[i];
    var dx = ties[cor].xyz;
    var dq = ties[cor + 2u];
    var q = arm_turn(rb, cor);
    var r = rot(q, a.xyz);
    let centre = mix(ties[rb].xyz, ties[rb + 1u].xyz, sim.alpha1);
    let gap = p.xyz - (centre + dx + r);
    let len = length(gap);
    if (!(len > 1e-12)) { continue; }
    let n = gap / len;
    let e = eff(rb, r, n, q);
    let w = p.w + e.w;
    if (!(w > 0.0)) { continue; }
    let dl = -len / w;
    p = vec4f(p.xyz + p.w * dl * n, p.w);
    dx -= ties[rb + 2u].xyz * dl * n;
    dq = turned(dq, -dl * e.xyz);
    let t = tethers[i];
    if (sim.tieTethers != 0u && t.x != 0xffffffffu && (t.x & 0x80000000u) != 0u) {
      let d = p.xyz - state[t.x & 0x7fffffffu].xyz;
      let l = length(d);
      let most = bitcast<f32>(t.y) * sim.tetherStretch;
      if (l > most) {
        let m = d / l;
        q = qmul(dq, qmix(ties[rb + 3u], ties[rb + 4u], sim.alpha1));
        r = rot(q, a.xyz);
        let f = eff(rb, r, m, q);
        let cut = l - most;
        p = vec4f(p.xyz - cut * m, p.w);
        if (f.w > 0.0) {
          let j = -cut / f.w;
          dx += ties[rb + 2u].xyz * j * m;
          dq = turned(dq, j * f.xyz);
        }
      }
    }
    state[i] = p;
    ties[cor] = vec4f(dx, 0.0);
    ties[cor + 2u] = dq;
  }
}
`;

/**
 * Colliders: each free particle pushed out of each collider in order, then its slide held back by Coulomb friction.
 * shapes holds eight vec4 a collider: (type, sdf offset, radius, half height), (from position, friction), (from
 * rotation), (to position, 0), (to rotation), (box half extents | sdf min), (sdf spacing), (sdf samples per axis); sdf
 * holds every sdf collider's samples, x fastest, end to end. qmix is the normalised blend of two rotations, along the
 * shorter way. field is the field's value and gradient at a point of the collider's space (trilinear, the gradient
 * exact in the cell); w < -1e30 outside the grid. start is where the particle began the substep: its prediction less
 * the velocity that carried it there. A sphere, or a capsule along its local y, is the distance to the segment less
 * the radius; inside a box the particle leaves along the axis of least depth. Friction takes back up to mu times the
 * depth of the slide over the substep relative to the surface.
 */
export const CLOTH_COLLIDE_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> shapes: array<vec4f>;
@group(1) @binding(2) var<storage, read> sdf: array<f32>;
${QUAT}${PUSH}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= sim.count) { return; }
  var p = state[i];
  if (p.w == 0.0) { return; }
  let start = state[2u * sim.count + i].xyz - state[sim.count + i].xyz * sim.dt;
  for (var c = 0u; c < sim.colliderCount; c++) {
    let o = c * 8u;
    // A collider on a body solved both ways is met by the ties' contact pass.
    if (shapes[o + 7u].w > 0.0) { continue; }
    let to = push(
      o,
      p.xyz,
      start,
      mix(shapes[o + 1u].xyz, shapes[o + 3u].xyz, sim.alpha0),
      qmix(shapes[o + 2u], shapes[o + 4u], sim.alpha0),
      mix(shapes[o + 1u].xyz, shapes[o + 3u].xyz, sim.alpha1),
      qmix(shapes[o + 2u], shapes[o + 4u], sim.alpha1),
    );
    if (to.w > 0.0) { p = vec4f(to.xyz, p.w); }
  }
  state[i] = p;
}
`;

/**
 * The colliders on bodies tied both ways, then the tied bodies' velocities, in one invocation (cloth-kernel
 * contact_ties and end_ties): each collider's word 31 holds its body's record number plus one and its from position and
 * rotation hold its arm from the body's centre of mass and its turn in the body's frame. Each contact is the one-way
 * push, against the body where its correction has it now, shared by the inverse masses along the push (the body taking
 * -dl u at the contact point), so momentum passes whole. UNCOMPILED until the final pass's check:wgsl.
 */
export const CLOTH_TIES_END_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> shapes: array<vec4f>;
@group(1) @binding(2) var<storage, read> sdf: array<f32>;
@group(1) @binding(3) var<storage, read_write> ties: array<vec4f>;
${QUAT}${TIE_FNS}${PUSH}
@compute @workgroup_size(1)
fn main() {
  for (var c = 0u; c < sim.colliderCount; c++) {
    let o = c * 8u;
    let tag = shapes[o + 7u].w;
    if (!(tag > 0.0)) { continue; }
    let rb = (u32(tag) - 1u) * TIE_IN4;
    let cor = OUT_BASE + (u32(tag) - 1u) * TIE_OUT4;
    let arm = shapes[o + 1u].xyz;
    let lq = shapes[o + 2u];
    let c0 = ties[rb].xyz;
    let c1 = ties[rb + 1u].xyz;
    let path1 = qmix(ties[rb + 3u], ties[rb + 4u], sim.alpha1);
    let turn0 = qmul(ties[cor + 5u], qmix(ties[rb + 3u], ties[rb + 4u], sim.alpha0));
    let x0 = mix(c0, c1, sim.alpha0) + ties[cor + 4u].xyz + rot(turn0, arm);
    let q0 = qmul(turn0, lq);
    for (var i = 0u; i < sim.count; i++) {
      let p = state[i];
      if (p.w == 0.0) { continue; }
      let start = state[2u * sim.count + i].xyz - state[sim.count + i].xyz * sim.dt;
      let dx = ties[cor].xyz;
      let dq = ties[cor + 2u];
      let turn = qmul(dq, path1);
      let centre = mix(c0, c1, sim.alpha1) + dx;
      let to = push(o, p.xyz, start, x0, q0, centre + rot(turn, arm), qmul(turn, lq));
      if (!(to.w > 0.0)) { continue; }
      let d = to.xyz - p.xyz;
      let len = length(d);
      if (!(len > 1e-12)) { continue; }
      let u = d / len;
      let e = eff(rb, to.xyz - centre, u, turn);
      let dl = len / (p.w + e.w);
      state[i] = vec4f(p.xyz + p.w * dl * u, p.w);
      ties[cor] = vec4f(dx - ties[rb + 2u].xyz * dl * u, 0.0);
      ties[cor + 2u] = turned(dq, -dl * e.xyz);
    }
  }
  for (var b = 0u; b < sim.tieBodies; b++) {
    let cor = OUT_BASE + b * TIE_OUT4;
    ties[cor + 1u] = vec4f((ties[cor].xyz - ties[cor + 4u].xyz) / sim.dt, 0.0);
    let d = qmul(ties[cor + 2u], conj(ties[cor + 5u]));
    var s = 2.0 / sim.dt;
    if (d.w < 0.0) { s = -s; }
    ties[cor + 3u] = vec4f(d.xyz * s, 0.0);
  }
}
`;

/**
 * Normals: each particle's unit normal from its triangles now, for the drag of the substep (w, its area, is kept).
 * adjacency holds count + 1 offsets, then the triangles at each particle. Each cross product is twice the area along
 * the normal, so the sum weights each face by its area.
 */
export const CLOTH_NORMALS_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read> state: array<vec4f>;
@group(1) @binding(1) var<storage, read_write> normals: array<vec4f>;
@group(1) @binding(2) var<storage, read> adjacency: array<u32>;
@group(1) @binding(3) var<storage, read> triangles: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let v = gid.x;
  if (v >= sim.count) { return; }
  var nsum = vec3f(0.0);
  for (var k = adjacency[v]; k < adjacency[v + 1u]; k++) {
    let t = adjacency[sim.count + 1u + k] * 3u;
    let a = state[triangles[t]].xyz;
    nsum += cross(state[triangles[t + 1u]].xyz - a, state[triangles[t + 2u]].xyz - a);
  }
  let l = length(nsum);
  if (l > 0.0) { normals[v] = vec4f(nsum / l, normals[v].w); }
}
`;

/**
 * Surface: each particle's normal and tangent from its triangles, and its 20-float draw vertex (gltf PBR layout).
 * adjacency holds count + 1 offsets, then the triangles at each particle; the cross product is twice the area along
 * the normal, so the sum weights each face by its area.
 */
export const CLOTH_SURFACE_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read> state: array<vec4f>;
@group(1) @binding(1) var<storage, read_write> normals: array<vec4f>;
@group(1) @binding(2) var<storage, read> adjacency: array<u32>;
@group(1) @binding(3) var<storage, read> triangles: array<u32>;
@group(1) @binding(4) var<storage, read> uvs: array<vec2f>;
@group(1) @binding(5) var<storage, read_write> vertices: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let v = gid.x;
  if (v >= sim.count) { return; }
  var nsum = vec3f(0.0);
  var ssum = vec3f(0.0);
  var bsum = vec3f(0.0);
  for (var k = adjacency[v]; k < adjacency[v + 1u]; k++) {
    let t = adjacency[sim.count + 1u + k] * 3u;
    let i0 = triangles[t];
    let i1 = triangles[t + 1u];
    let i2 = triangles[t + 2u];
    let e1 = state[i1].xyz - state[i0].xyz;
    let e2 = state[i2].xyz - state[i0].xyz;
    nsum += cross(e1, e2);
    let d1 = uvs[i1] - uvs[i0];
    let d2 = uvs[i2] - uvs[i0];
    let det = d1.x * d2.y - d2.x * d1.y;
    var r = 0.0;
    if (det != 0.0) { r = 1.0 / det; }
    ssum += (e1 * d2.y - e2 * d1.y) * r;
    bsum += (e2 * d1.x - e1 * d2.x) * r;
  }
  let keep = normals[v];
  var n = keep.xyz;
  let l = length(nsum);
  if (l > 0.0) { n = nsum / l; }
  normals[v] = vec4f(n, keep.w);
  var t = ssum - n * dot(ssum, n);
  var tl = length(t);
  if (!(tl > 1e-12)) {
    t = select(vec3f(n.z, 0.0, -n.x), vec3f(0.0, -n.z, n.y), abs(n.x) < 0.9);
    tl = max(length(t), 1e-30);
  }
  t = t / tl;
  var hand = 1.0;
  if (dot(cross(n, t), bsum) < 0.0) { hand = -1.0; }
  let o = v * 20u;
  let p = state[v].xyz;
  let uv = uvs[v];
  vertices[o] = p.x;
  vertices[o + 1u] = p.y;
  vertices[o + 2u] = p.z;
  vertices[o + 3u] = 1.0;
  vertices[o + 4u] = n.x;
  vertices[o + 5u] = n.y;
  vertices[o + 6u] = n.z;
  vertices[o + 7u] = 0.0;
  vertices[o + 8u] = t.x;
  vertices[o + 9u] = t.y;
  vertices[o + 10u] = t.z;
  vertices[o + 11u] = hand;
  vertices[o + 12u] = uv.x;
  vertices[o + 13u] = uv.y;
  vertices[o + 14u] = uv.x;
  vertices[o + 15u] = uv.y;
  vertices[o + 16u] = 1.0;
  vertices[o + 17u] = 1.0;
  vertices[o + 18u] = 1.0;
  vertices[o + 19u] = 1.0;
}
`;

/**
 * The vertex-block solve's shared functions (cloth-kernel/src/lib.rs, `solve_block` and the start's safeguard): a particle's
 * edges and bending elements from the lists (gpu-cloth-bend.ts, `buildClothBlocks`), each edge a spring (1 / compliance, or
 * ten times the substep's rate on its two masses when rigid) and each element's components k |sum r_j (x_j - x_0)|^2 / 2.
 * edges holds every edge (i, j, rest length bits, kind), grouped by colour, i = 0xffffffff padding; bends the bending
 * elements, 32 words each (one empty element when the cloth bends by its edges); lists, at 0, the word where the bending
 * lists start, from 1 count + 1 offsets into the edge indices and those indices, and from the word at 0 count + 1 offsets
 * into the bending slots (element x 8 + slot) and those slots. A colour's pass reads its particles from the colour's slice
 * (0xffffffff pads it); the start's shares are eight floats a particle (six used), then the chosen start.
 */
const BLOCK_COMMON = /* wgsl */ `
const NONE = 0xffffffffu;
fn springK(kind: u32, wi: f32, wj: f32) -> f32 {
  let c = sim.compliance[kind];
  if (c > 0.0) { return 1.0 / c; }
  let rate = 10.0 / sim.dt;
  return rate * rate / (wi + wj);
}
fn placed(p: u32, i: u32, x: vec3f) -> vec3f {
  if (p == i) { return x; }
  return state[p].xyz;
}
fn bendValue(o: u32, c: u32, i: u32, x: vec3f) -> vec3f {
  let base = placed(bends[o], i, x);
  var v = vec3f(0.0);
  for (var j = 0u; j < 6u; j++) {
    let p = bends[o + j];
    if (p == NONE) { continue; }
    v += bitcast<f32>(bends[o + 6u + 6u * c + j]) * (placed(p, i, x) - base);
  }
  return v;
}
`;

/** The particle's block potential, up to a constant, with it at x: inertia toward y, its springs, its bending elements. */
const BLOCK_ENERGY = /* wgsl */ `
fn blockEnergy(i: u32, x: vec3f, y: vec3f, inertia: f32) -> f32 {
  let d = x - y;
  var e = 0.5 * inertia * dot(d, d);
  let wi = state[i].w;
  for (var k = lists[1u + i]; k < lists[2u + i]; k++) {
    let ed = edges[lists[2u + sim.count + k]];
    var j = ed.x;
    if (j == i) { j = ed.y; }
    let s = length(x - state[j].xyz) - bitcast<f32>(ed.z);
    e += 0.5 * springK(ed.w, wi, state[j].w) * s * s;
  }
  let bs = lists[0];
  for (var k = lists[bs + i]; k < lists[bs + i + 1u]; k++) {
    let o = (lists[bs + sim.count + 1u + k] / 8u) * 32u;
    for (var c = 0u; c < 3u; c++) {
      let v = bendValue(o, c, i, x);
      e += 0.5 / bitcast<f32>(bends[o + 24u + c]) * dot(v, v);
    }
  }
  return e;
}
`;

const BLOCK_BINDINGS = /* wgsl */ `
@group(1) @binding(1) var<storage, read> edges: array<vec4u>;
@group(1) @binding(2) var<storage, read> bends: array<u32>;
@group(1) @binding(3) var<storage, read> lists: array<u32>;
`;

/**
 * The start's shares: each particle's part of the substep's potential at each of six starts, t = 1, 1/2, 1/4, 1/8, 1/16 and 0
 * of the way from where it was to its prediction (its inertia, half of each of its springs, its share of each of its
 * elements), for `CLOTH_START_PICK_WGSL` to sum.
 */
export const CLOTH_STARTS_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read> state: array<vec4f>;
${BLOCK_BINDINGS}
@group(1) @binding(4) var<storage, read_write> starts: array<f32>;
${BLOCK_COMMON}
fn startShare(k: u32) -> f32 {
  if (k == 5u) { return 0.0; }
  return 1.0 / f32(1u << k);
}
fn startAt(p: u32, t: f32) -> vec3f {
  let s = state[p];
  if (s.w == 0.0) { return s.xyz; }
  let was = state[2u * sim.count + p].xyz - state[sim.count + p].xyz * sim.dt;
  return was + t * (s.xyz - was);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= sim.count) { return; }
  let wi = state[i].w;
  for (var k = 0u; k < 6u; k++) {
    let t = startShare(k);
    let x = startAt(i, t);
    var e = 0.0;
    if (wi > 0.0) {
      let d = x - state[2u * sim.count + i].xyz;
      e += 0.5 / (wi * sim.dt * sim.dt) * dot(d, d);
    }
    for (var m = lists[1u + i]; m < lists[2u + i]; m++) {
      let ed = edges[lists[2u + sim.count + m]];
      var j = ed.x;
      if (j == i) { j = ed.y; }
      let s = length(x - startAt(j, t)) - bitcast<f32>(ed.z);
      let wj = state[j].w;
      if (wi + wj > 0.0) { e += 0.25 * springK(ed.w, wi, wj) * s * s; }
    }
    let bs = lists[0];
    for (var m = lists[bs + i]; m < lists[bs + i + 1u]; m++) {
      let o = (lists[bs + sim.count + 1u + m] / 8u) * 32u;
      var parts = 0.0;
      for (var j = 0u; j < 6u; j++) { if (bends[o + j] != NONE) { parts += 1.0; } }
      let x0 = startAt(bends[o], t);
      for (var c = 0u; c < 3u; c++) {
        var v = vec3f(0.0);
        for (var j = 0u; j < 6u; j++) {
          let p = bends[o + j];
          if (p == NONE) { continue; }
          v += bitcast<f32>(bends[o + 6u + 6u * c + j]) * (startAt(p, t) - x0);
        }
        e += 0.5 / bitcast<f32>(bends[o + 24u + c]) * dot(v, v) / parts;
      }
    }
    starts[i * 8u + k] = e;
  }
}
`;

/**
 * The start's choice, one workgroup of 256: thread t sums the shares of particles t, t + 256, ... in order, a fixed tree joins
 * the threads, and the start of least potential (the first of equals) is written after the shares (the CPU twin sums the same
 * way).
 */
export const CLOTH_START_PICK_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> starts: array<f32>;
var<workgroup> sums: array<f32, 1536>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3u) {
  let t = lid.x;
  var s: array<f32, 6>;
  for (var i = t; i < sim.count; i += 256u) {
    for (var k = 0u; k < 6u; k++) { s[k] += starts[i * 8u + k]; }
  }
  for (var k = 0u; k < 6u; k++) { sums[t * 6u + k] = s[k]; }
  workgroupBarrier();
  for (var stride = 128u; stride > 0u; stride /= 2u) {
    if (t < stride) {
      for (var k = 0u; k < 6u; k++) { sums[t * 6u + k] += sums[(t + stride) * 6u + k]; }
    }
    workgroupBarrier();
  }
  if (t == 0u) {
    var best = 0u;
    for (var k = 1u; k < 6u; k++) { if (sums[k] < sums[best]) { best = k; } }
    var chosen = 0.0;
    if (best < 5u) { chosen = 1.0 / f32(1u << best); }
    starts[8u * sim.count] = chosen;
  }
}
`;

/** The start applied: each free particle put the chosen share of the way from where it was to its prediction. */
export const CLOTH_START_APPLY_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
@group(1) @binding(1) var<storage, read> starts: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= sim.count) { return; }
  let s = state[i];
  if (s.w == 0.0) { return; }
  let t = starts[8u * sim.count];
  let was = state[2u * sim.count + i].xyz - state[sim.count + i].xyz * sim.dt;
  state[i] = vec4f(was + t * (s.xyz - was), s.w);
}
`;

/**
 * One colour of vertex blocks (Chen, Liu, Yang and Yuksel 2024): each particle a Newton step on its own coordinates of the
 * substep's potential (inertia toward its prediction, its springs with their Hessians projected to stay positive when
 * squeezed, its bending elements' exact k r_i^2 I), halved until the potential falls. No two particles of a colour share an
 * edge or an element.
 */
export const CLOTH_BLOCKS_WGSL = /* wgsl */ `${SIM}
@group(1) @binding(0) var<storage, read_write> state: array<vec4f>;
${BLOCK_BINDINGS}
@group(1) @binding(4) var<storage, read> colour: array<u32>;
${BLOCK_COMMON}
${BLOCK_ENERGY}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= arrayLength(&colour)) { return; }
  let i = colour[gid.x];
  if (i == NONE) { return; }
  let s = state[i];
  let wi = s.w;
  if (wi == 0.0) { return; }
  let inertia = 1.0 / (wi * sim.dt * sim.dt);
  let x = s.xyz;
  let y = state[2u * sim.count + i].xyz;
  var g = inertia * (x - y);
  var hd = vec3f(inertia);
  var ho = vec3f(0.0);
  for (var k = lists[1u + i]; k < lists[2u + i]; k++) {
    let ed = edges[lists[2u + sim.count + k]];
    var j = ed.x;
    if (j == i) { j = ed.y; }
    let d = x - state[j].xyz;
    let l = length(d);
    if (!(l > 1e-12)) { continue; }
    let rest = bitcast<f32>(ed.z);
    let ks = springK(ed.w, wi, state[j].w);
    let n = d / l;
    var side = 0.0;
    if (l > rest) { side = 1.0 - rest / l; }
    let along = ks * (1.0 - side);
    g += ks * (l - rest) * n;
    hd += along * n * n + vec3f(ks * side);
    ho += along * vec3f(n.x * n.y, n.x * n.z, n.y * n.z);
  }
  let bs = lists[0];
  for (var k = lists[bs + i]; k < lists[bs + i + 1u]; k++) {
    let slot = lists[bs + sim.count + 1u + k];
    let o = (slot / 8u) * 32u;
    let own = slot % 8u;
    for (var c = 0u; c < 3u; c++) {
      let v = bendValue(o, c, i, x);
      let stiff = 1.0 / bitcast<f32>(bends[o + 24u + c]);
      let ri = bitcast<f32>(bends[o + 6u + 6u * c + own]);
      g += stiff * ri * v;
      hd += vec3f(stiff * ri * ri);
    }
  }
  let yx = ho.x / hd.x;
  let zx = ho.y / hd.x;
  let dyy = hd.y - yx * ho.x;
  let zy = (ho.z - zx * ho.x) / dyy;
  let dzz = hd.z - zx * ho.y - zy * zy * dyy;
  let sy = g.y - yx * g.x;
  let sz = (g.z - zx * g.x - zy * sy) / dzz;
  let sv = sy / dyy - zy * sz;
  var dx = vec3f(g.x / hd.x - yx * sv - zx * sz, sv, sz);
  if (any(dx != dx) || any(abs(dx) > vec3f(3.0e38))) { return; }
  let start = blockEnergy(i, x, y, inertia);
  for (var tries = 0u; tries < 24u; tries++) {
    let trial = x - dx;
    if (blockEnergy(i, trial, y, inertia) <= start) {
      state[i] = vec4f(trial, wi);
      return;
    }
    dx = 0.5 * dx;
  }
}
`;
