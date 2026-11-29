//! The CPU route of `@margoengine/physics/gpu-cloth` (docs/clean-room.md, "GPU cloth"): the passes the GPU runs
//! (gpu-cloth-shaders.ts), in the same order, on the WebGL2 compatibility layer and in Node. Position-based dynamics
//! (Mueller et al. 2007) with the velocity as state, compliant XPBD distance constraints (Macklin, Mueller and Chentanez
//! 2016) solved once a substep (Macklin et al. 2019) one edge colour at a time, long range attachments (Kim, Chentanez
//! and Mueller 2012), position-based Coulomb friction (Macklin et al. 2014) and a flat plate's drag (Hoerner 1965).
//!
//! Stateless: every array lives in the memory the host made for one cloth, named by a header of u32 words (`H_*`).
//! Arithmetic is f64 on values read from f32 and stored back as f32, as the GPU stores them. No statics: the module has
//! no data section.
#![no_std]
#![cfg(target_arch = "wasm32")]

#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// Header words (u32): sizes, then byte offsets of the arrays.
const H_COUNT: usize = 0; // particles N
const H_STATE: usize = 1; // f32 [12 N]: particles (xyz, inverse mass), velocities, predictions
const H_NORMALS: usize = 2; // f32 [4 N]: unit normal xyz, w the particle's rest area share
const H_VERTICES: usize = 3; // f32 [20 N]: the draw vertices
const H_EDGES: usize = 4; // u32 [4 per edge]: i, j, rest length bits, kind; i = NO_EDGE pads
const H_COLORS: usize = 5; // u32 [2 per colour]: first edge, edges
const H_COLOR_COUNT: usize = 6;
const H_ADJACENCY: usize = 7; // u32 [N + 1 offsets, then triangle indices]
const H_TRIANGLES: usize = 8; // u32 [3 per triangle]
const H_UVS: usize = 9; // f32 [2 N]
const H_SLOTS: usize = 10; // f32 [64 per substep]: the substep records (packClothFrame)
const H_SLOT_COUNT: usize = 11;
const H_SUBSTEPS: usize = 12; // substeps a step: the surface pass ends each step
const H_PINS: usize = 13; // f32 [8 per pin]: from xyz, particle index bits, to xyz, 0
const H_PIN_COUNT: usize = 14;
const H_COLLIDERS: usize = 15; // f32 [32 per collider]
const H_COLLIDER_COUNT: usize = 16;
const H_SDF: usize = 17; // f32 samples of every sdf collider
const H_TETHERS: usize = 18; // u32 [2 per particle]: anchor, rest distance bits; 0 when the pass does not run
const H_WORK: usize = 19; // u32 [4]: work counts of the call (substeps, particle updates, edge solves, collider tests)
const H_TRIANGLE_COUNT: usize = 20;
const H_BARRIER: usize = 21; // u32 [2]: the threads' barrier (arrived, generation); unused by one thread
const H_BENDS: usize = 22; // u32 [32 per element]: the measured bending (gpu-cloth-bend.ts); particle 0 = NO_EDGE pads
const H_BEND_COLORS: usize = 23; // u32 [2 per colour]: first element, elements
const H_BEND_COLOR_COUNT: usize = 24; // 0 when the cloth bends by its bend edges
const H_BLOCKS: usize = 25; // u32: the vertex-block lists (gpu-cloth-bend.ts, buildClothBlocks)
const H_BLOCK_VERTICES: usize = 26; // u32: the particles colour by colour, NO_EDGE pads
const H_BLOCK_COLORS: usize = 27; // u32 [2 per colour]: first particle, particles
const H_BLOCK_COLOR_COUNT: usize = 28; // 0 on the constraints solver
const H_STARTS: usize = 29; // f32 [8 per particle, then the chosen start]: the vertex-block start's safeguard
const H_SHAPE: usize = 30; // f32 [4 per particle, then 24]: the target shape's points, then its fit (fit_target)
const H_TIES: usize = 31; // f32: the bodies tied both ways, TIE_IN floats each, then their corrections, TIE_OUT each

// A tied body's record (gpu-cloth.ts `tieRecords`, TIE_IN floats): its centre of mass where the frame starts (xyz, w 1
// when the record carries an absorb) and where it ends (w 1 for a body newly tied), its inverse mass along each world
// axis, its turn where the frame starts and ends, its principal frame, its inverse principal inertia, which world axes it
// may turn about (1 free, 0 locked), then the correction the host has given the body since the last frame (offset,
// velocity, turn, spin), taken off the correction at the frame's first substep. A correction (TIE_OUT floats): offset,
// velocity, turn (a quaternion), spin, then the offset and turn at the substep's start.
const TIE_MAX_BODIES: usize = 32;
const TIE_IN: usize = 48;
const TIE_OUT: usize = 24;
const WORK: usize = 8; // work words a thread: substeps, particle updates, edge solves, collider tests, bend solves
const BEND: usize = 32;

const NO_EDGE: u32 = 0xffff_ffff;
// A tether's anchor word with this bit: its particle is tied both ways, and solve_ties holds it with its body.
const TIED: u32 = 0x8000_0000;
const SLOT: usize = 64;
const COLLIDER: usize = 32;
const VERTEX: usize = 20;
const SPHERE: u32 = 0;
const CAPSULE: u32 = 1;
const BOX: u32 = 2;
const PLANE: u32 = 3;

/// An array in the cloth's memory, indexed without a bounds check: the host sizes every array from the header it
/// writes (gpu-cloth.ts), and a checked index would put a panic location (a data section) into a stateless module.
#[derive(Clone, Copy)]
struct Buf<T>(*mut T);
impl<T> core::ops::Index<usize> for Buf<T> {
    type Output = T;
    fn index(&self, i: usize) -> &T {
        unsafe { &*self.0.add(i) }
    }
}
impl<T> core::ops::IndexMut<usize> for Buf<T> {
    fn index_mut(&mut self, i: usize) -> &mut T {
        unsafe { &mut *self.0.add(i) }
    }
}
type F = Buf<f32>;
type U = Buf<u32>;

struct Header(*const u32);
impl Header {
    fn word(&self, k: usize) -> usize {
        unsafe { *self.0.add(k) as usize }
    }
    fn f32s(&self, k: usize, _len: usize) -> F {
        Buf(self.word(k) as *mut f32)
    }
    fn u32s(&self, k: usize, _len: usize) -> U {
        Buf(self.word(k) as *mut u32)
    }
}

use core::arch::wasm32::{f64x2_extract_lane, f64x2_floor, f64x2_splat, f64x2_sqrt};

fn sqrt(x: f64) -> f64 {
    // f64x2.sqrt, correctly rounded as JavaScript's Math.sqrt and WGSL's sqrt.
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}
fn len3(x: f64, y: f64, z: f64) -> f64 {
    sqrt(x * x + y * y + z * z)
}
fn floor(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(x)))
}

/// sin and cos of `x`: Cody and Waite's reduction by pi / 2 in two parts, then the Taylor series on [-pi/4, pi/4] (error
/// under 1e-14 there, the terms through x^13 and x^14).
fn sin_cos(x: f64) -> (f64, f64) {
    const TWO_OVER_PI: f64 = 0.636_619_772_367_581_4;
    const PIO2_HI: f64 = 1.570_796_326_734_125_6; // pi / 2 to 33 bits
    const PIO2_LO: f64 = 6.077_100_506_506_192e-11; // the rest
    let k = floor(x * TWO_OVER_PI + 0.5);
    let r = (x - k * PIO2_HI) - k * PIO2_LO;
    let r2 = r * r;
    let s = r
        * (1.0
            + r2 * (-1.0 / 6.0
                + r2 * (1.0 / 120.0
                    + r2 * (-1.0 / 5040.0
                        + r2 * (1.0 / 362_880.0
                            + r2 * (-1.0 / 39_916_800.0 + r2 / 6_227_020_800.0))))));
    let c = 1.0
        + r2 * (-0.5
            + r2 * (1.0 / 24.0
                + r2 * (-1.0 / 720.0
                    + r2 * (1.0 / 40_320.0
                        + r2 * (-1.0 / 3_628_800.0
                            + r2 * (1.0 / 479_001_600.0 - r2 / 87_178_291_200.0))))));
    // k mod 4 picks the quadrant.
    match (k - 4.0 * floor(k / 4.0)) as u32 {
        0 => (s, c),
        1 => (c, -s),
        2 => (-s, -c),
        _ => (-c, s),
    }
}
fn sin(x: f64) -> f64 {
    sin_cos(x).0
}
fn cos(x: f64) -> f64 {
    sin_cos(x).1
}

/// The wind at a point and time: the base wind varied by `turbulence` in smooth gusts along and across it.
fn wind_at(w: [f64; 3], turbulence: f64, x: f64, y: f64, z: f64, t: f64) -> [f64; 3] {
    let gust =
        sin(0.9 * x + 1.7 * t) * cos(1.1 * z + 1.3 * t) + 0.5 * sin(2.3 * y - 2.9 * t + 1.1 * x);
    let speed = len3(w[0], w[1], w[2]);
    let side = turbulence * speed * 0.5 * sin(1.3 * x + 0.7 * z + 2.3 * t);
    let up = turbulence * speed * 0.3 * sin(0.8 * y + 1.9 * z - 1.7 * t);
    let k = 1.0 + turbulence * gust;
    let s = if speed == 0.0 { 1.0 } else { speed };
    [
        w[0] * k + side * -w[2] / s,
        w[1] * k + up,
        w[2] * k + side * w[0] / s,
    ]
}

/// Rotates `v` by the unit quaternion `q` (x, y, z, w).
fn rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let [x, y, z, w] = q;
    let tx = 2.0 * (y * v[2] - z * v[1]);
    let ty = 2.0 * (z * v[0] - x * v[2]);
    let tz = 2.0 * (x * v[1] - y * v[0]);
    [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ]
}

/// The normalised blend of two quaternions by `t`, along the shorter way.
fn nlerp(c: F, at: usize, to: usize, t: f64) -> [f64; 4] {
    let mut sign = 0.0;
    for k in 0..4 {
        sign += c[at + k] as f64 * c[to + k] as f64;
    }
    let s = if sign < 0.0 { -1.0 } else { 1.0 };
    let mut q = [0.0; 4];
    for k in 0..4 {
        q[k] = c[at + k] as f64 + (s * c[to + k] as f64 - c[at + k] as f64) * t;
    }
    let l = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
}

/// A collider's pose at the substep's end and start.
#[derive(Clone, Copy)]
struct Pose {
    x0: [f64; 3],
    x1: [f64; 3],
    q0: [f64; 4],
    q1: [f64; 4],
    back: [f64; 4],
}
fn collider_pose(d: F, c: usize, a0: f64, a1: f64) -> Pose {
    let o = c * COLLIDER;
    let mut x0 = [0.0; 3];
    let mut x1 = [0.0; 3];
    for k in 0..3 {
        let from = d[o + 4 + k] as f64;
        let to = d[o + 12 + k] as f64;
        x1[k] = from + (to - from) * a1;
        x0[k] = from + (to - from) * a0;
    }
    let q1 = nlerp(d, o + 8, o + 16, a1);
    Pose {
        x0,
        x1,
        q0: nlerp(d, o + 8, o + 16, a0),
        q1,
        back: [-q1[0], -q1[1], -q1[2], q1[3]],
    }
}

/// A signed distance field's value and gradient (in the collider's space), or None outside its grid.
fn sample_sdf(d: F, du: U, o: usize, sdf: F, local: [f64; 3]) -> Option<[f64; 4]> {
    let size = [
        du[o + 28] as usize,
        du[o + 29] as usize,
        du[o + 30] as usize,
    ];
    let off = du[o + 1] as usize;
    let mut g = [0.0; 3];
    for k in 0..3 {
        g[k] = (local[k] - d[o + 20 + k] as f64) / d[o + 24 + k] as f64;
        if !(g[k] >= 0.0 && g[k] <= (size[k] - 1) as f64) {
            return None;
        }
    }
    let mut c = [0usize; 3];
    let mut f = [0.0; 3];
    for k in 0..3 {
        let cell = floor(g[k]);
        let most = (size[k] - 2) as f64;
        let cell = if cell < most { cell } else { most };
        c[k] = cell as usize;
        f[k] = g[k] - cell;
    }
    let sx = size[0];
    let sxy = sx * size[1];
    let b = off + c[0] + c[1] * sx + c[2] * sxy;
    let v = |i: usize, j: usize, k: usize| sdf[b + i + j * sx + k * sxy] as f64;
    let [fx, fy, fz] = f;
    let c00 = v(0, 0, 0) + (v(1, 0, 0) - v(0, 0, 0)) * fx;
    let c10 = v(0, 1, 0) + (v(1, 1, 0) - v(0, 1, 0)) * fx;
    let c01 = v(0, 0, 1) + (v(1, 0, 1) - v(0, 0, 1)) * fx;
    let c11 = v(0, 1, 1) + (v(1, 1, 1) - v(0, 1, 1)) * fx;
    let c0 = c00 + (c10 - c00) * fy;
    let c1 = c01 + (c11 - c01) * fy;
    let value = c0 + (c1 - c0) * fz;
    let dx0 = (v(1, 0, 0) - v(0, 0, 0)) * (1.0 - fy) + (v(1, 1, 0) - v(0, 1, 0)) * fy;
    let dx1 = (v(1, 0, 1) - v(0, 0, 1)) * (1.0 - fy) + (v(1, 1, 1) - v(0, 1, 1)) * fy;
    let gx = (dx0 * (1.0 - fz) + dx1 * fz) / d[o + 24] as f64;
    let gy = ((c10 - c00) * (1.0 - fz) + (c11 - c01) * fz) / d[o + 25] as f64;
    let gz = (c1 - c0) / d[o + 26] as f64;
    Some([value, gx, gy, gz])
}

/// One particle against one collider at `pose`: its new position, or None when it is clear of it.
#[allow(clippy::too_many_arguments)]
fn collide(
    state: F,
    p: usize,
    n_count: usize,
    i: usize,
    dt: f64,
    d: F,
    du: U,
    sdf: F,
    c: usize,
    pose: &Pose,
    thickness: f64,
) -> Option<[f64; 3]> {
    let o = c * COLLIDER;
    let kind = du[o];
    let x1 = pose.x1;
    let local = rotate(
        pose.back,
        [
            state[p] as f64 - x1[0],
            state[p + 1] as f64 - x1[1],
            state[p + 2] as f64 - x1[2],
        ],
    );
    let mut n = [0.0, 1.0, 0.0];
    let dist;
    if kind == SPHERE || kind == CAPSULE {
        let h = if kind == CAPSULE {
            d[o + 3] as f64
        } else {
            0.0
        };
        let cy = if local[1] < -h {
            -h
        } else if local[1] > h {
            h
        } else {
            local[1]
        };
        let v = [local[0], local[1] - cy, local[2]];
        let l = len3(v[0], v[1], v[2]);
        if l > 1e-9 {
            n = [v[0] / l, v[1] / l, v[2] / l];
        }
        dist = l - d[o + 2] as f64 - thickness;
    } else if kind == BOX {
        let e = [d[o + 20] as f64, d[o + 21] as f64, d[o + 22] as f64];
        let g = [
            local[0].abs() - e[0],
            local[1].abs() - e[1],
            local[2].abs() - e[2],
        ];
        let m = [g[0].max(0.0), g[1].max(0.0), g[2].max(0.0)];
        let out = len3(m[0], m[1], m[2]);
        if out > 0.0 {
            let sign = |x: f64| {
                if x > 0.0 {
                    1.0
                } else if x < 0.0 {
                    -1.0
                } else {
                    x
                }
            };
            n = [
                sign(local[0]) * m[0] / out,
                sign(local[1]) * m[1] / out,
                sign(local[2]) * m[2] / out,
            ];
            dist = out - thickness;
        } else {
            let a = if g[0] >= g[1] && g[0] >= g[2] {
                0
            } else if g[1] >= g[2] {
                1
            } else {
                2
            };
            n = [0.0, 0.0, 0.0];
            n[a] = if local[a] < 0.0 { -1.0 } else { 1.0 };
            dist = g[a] - thickness;
        }
    } else if kind == PLANE {
        dist = local[1] - thickness;
    } else {
        let r = sample_sdf(d, du, o, sdf, local)?;
        let l = len3(r[1], r[2], r[3]);
        if !(l > 1e-12) {
            return None;
        }
        n = [r[1] / l, r[2] / l, r[3] / l];
        dist = r[0] - thickness;
    }
    if !(dist < 0.0) {
        return None;
    }
    // The point pushed out to the surface, in the collider's space, then in the world now and a substep ago.
    let lc = [
        local[0] - n[0] * dist,
        local[1] - n[1] * dist,
        local[2] - n[2] * dist,
    ];
    let w1 = rotate(pose.q1, lc);
    let w0 = rotate(pose.q0, lc);
    let nw = rotate(pose.q1, n);
    let px = x1[0] + w1[0];
    let py = x1[1] + w1[1];
    let pz = x1[2] + w1[2];
    // The slide over the substep relative to the surface's own motion; friction takes back up to mu times the depth of it.
    let v = (n_count + i) * 4;
    let q = (2 * n_count + i) * 4;
    let sx = state[q] as f64 - state[v] as f64 * dt;
    let sy = state[q + 1] as f64 - state[v + 1] as f64 * dt;
    let sz = state[q + 2] as f64 - state[v + 2] as f64 * dt;
    let rx = pose.x0[0] + w0[0] - sx;
    let ry = pose.x0[1] + w0[1] - sy;
    let rz = pose.x0[2] + w0[2] - sz;
    let rn = rx * nw[0] + ry * nw[1] + rz * nw[2];
    let tx = rx - nw[0] * rn;
    let ty = ry - nw[1] * rn;
    let tz = rz - nw[2] * rn;
    let lt = len3(tx, ty, tz);
    let k = if lt > 0.0 {
        let k = (d[o + 7] as f64 * -dist) / lt;
        if k < 1.0 { k } else { 1.0 }
    } else {
        0.0
    };
    Some([px - tx * k, py - ty * k, pz - tz * k])
}

/// Each particle's unit normal, the area-weighted sum of its triangles' (xyz of `normals`; w, its area, is kept).
fn write_normals(
    state: F,
    mut normals: F,
    adjacency: U,
    triangles: U,
    count: usize,
    lo: usize,
    hi: usize,
) {
    for v in lo..hi {
        let (mut nx, mut ny, mut nz) = (0.0, 0.0, 0.0);
        for k in adjacency[v] as usize..adjacency[v + 1] as usize {
            let t = adjacency[count + 1 + k] as usize * 3;
            let i0 = triangles[t] as usize * 4;
            let i1 = triangles[t + 1] as usize * 4;
            let i2 = triangles[t + 2] as usize * 4;
            let e1 = [
                state[i1] as f64 - state[i0] as f64,
                state[i1 + 1] as f64 - state[i0 + 1] as f64,
                state[i1 + 2] as f64 - state[i0 + 2] as f64,
            ];
            let e2 = [
                state[i2] as f64 - state[i0] as f64,
                state[i2 + 1] as f64 - state[i0 + 1] as f64,
                state[i2 + 2] as f64 - state[i0 + 2] as f64,
            ];
            nx += e1[1] * e2[2] - e1[2] * e2[1];
            ny += e1[2] * e2[0] - e1[0] * e2[2];
            nz += e1[0] * e2[1] - e1[1] * e2[0];
        }
        let l = len3(nx, ny, nz);
        if l > 0.0 {
            normals[v * 4] = (nx / l) as f32;
            normals[v * 4 + 1] = (ny / l) as f32;
            normals[v * 4 + 2] = (nz / l) as f32;
        }
    }
}

/// The surface pass: each particle's normal and tangent from the texture coordinates (Lengyel 2001) into `normals` and
/// the 20-float draw vertices.
fn write_surface(
    state: F,
    mut normals: F,
    mut vertices: F,
    adjacency: U,
    triangles: U,
    uvs: F,
    count: usize,
    lo: usize,
    hi: usize,
) {
    for v in lo..hi {
        let (mut nx, mut ny, mut nz) = (0.0f64, 0.0f64, 0.0f64);
        let (mut sx, mut sy, mut sz) = (0.0f64, 0.0f64, 0.0f64);
        let (mut bx, mut by, mut bz) = (0.0f64, 0.0f64, 0.0f64);
        for k in adjacency[v] as usize..adjacency[v + 1] as usize {
            let t = adjacency[count + 1 + k] as usize * 3;
            let i0 = triangles[t] as usize;
            let i1 = triangles[t + 1] as usize;
            let i2 = triangles[t + 2] as usize;
            let e1x = state[i1 * 4] as f64 - state[i0 * 4] as f64;
            let e1y = state[i1 * 4 + 1] as f64 - state[i0 * 4 + 1] as f64;
            let e1z = state[i1 * 4 + 2] as f64 - state[i0 * 4 + 2] as f64;
            let e2x = state[i2 * 4] as f64 - state[i0 * 4] as f64;
            let e2y = state[i2 * 4 + 1] as f64 - state[i0 * 4 + 1] as f64;
            let e2z = state[i2 * 4 + 2] as f64 - state[i0 * 4 + 2] as f64;
            nx += e1y * e2z - e1z * e2y;
            ny += e1z * e2x - e1x * e2z;
            nz += e1x * e2y - e1y * e2x;
            let du1 = uvs[i1 * 2] as f64 - uvs[i0 * 2] as f64;
            let dv1 = uvs[i1 * 2 + 1] as f64 - uvs[i0 * 2 + 1] as f64;
            let du2 = uvs[i2 * 2] as f64 - uvs[i0 * 2] as f64;
            let dv2 = uvs[i2 * 2 + 1] as f64 - uvs[i0 * 2 + 1] as f64;
            let det = du1 * dv2 - du2 * dv1;
            let r = if det == 0.0 { 0.0 } else { 1.0 / det };
            sx += (e1x * dv2 - e2x * dv1) * r;
            sy += (e1y * dv2 - e2y * dv1) * r;
            sz += (e1z * dv2 - e2z * dv1) * r;
            bx += (e2x * du1 - e1x * du2) * r;
            by += (e2y * du1 - e1y * du2) * r;
            bz += (e2z * du1 - e1z * du2) * r;
        }
        let o = v * 4;
        let out = v * VERTEX;
        let l = len3(nx, ny, nz);
        if l > 0.0 {
            nx /= l;
            ny /= l;
            nz /= l;
        } else {
            nx = normals[o] as f64;
            ny = normals[o + 1] as f64;
            nz = normals[o + 2] as f64;
        }
        normals[o] = nx as f32;
        normals[o + 1] = ny as f32;
        normals[o + 2] = nz as f32;
        let along = sx * nx + sy * ny + sz * nz;
        let mut tx = sx - nx * along;
        let mut ty = sy - ny * along;
        let mut tz = sz - nz * along;
        let mut tl = len3(tx, ty, tz);
        if !(tl > 1e-12) {
            if nx.abs() < 0.9 {
                (tx, ty, tz) = (0.0, -nz, ny);
            } else {
                (tx, ty, tz) = (nz, 0.0, -nx);
            }
            tl = len3(tx, ty, tz);
            if tl == 0.0 {
                tl = 1.0;
            }
        }
        vertices[out] = state[o];
        vertices[out + 1] = state[o + 1];
        vertices[out + 2] = state[o + 2];
        vertices[out + 3] = 1.0;
        vertices[out + 4] = nx as f32;
        vertices[out + 5] = ny as f32;
        vertices[out + 6] = nz as f32;
        vertices[out + 7] = 0.0;
        vertices[out + 8] = (tx / tl) as f32;
        vertices[out + 9] = (ty / tl) as f32;
        vertices[out + 10] = (tz / tl) as f32;
        let cx = ny * tz - nz * ty;
        let cy = nz * tx - nx * tz;
        let cz = nx * ty - ny * tx;
        vertices[out + 11] = if cx * bx + cy * by + cz * bz < 0.0 {
            -1.0
        } else {
            1.0
        };
        vertices[out + 12] = uvs[v * 2];
        vertices[out + 14] = uvs[v * 2];
        vertices[out + 13] = uvs[v * 2 + 1];
        vertices[out + 15] = uvs[v * 2 + 1];
        for k in 16..20 {
            vertices[out + k] = 1.0;
        }
    }
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn unit3(a: [f64; 3]) -> [f64; 3] {
    let l = sqrt(dot3(a, a));
    [a[0] / l, a[1] / l, a[2] / l]
}
/// `a` turned toward `b` by the plane rotation (cs, sn): cs a - sn b.
fn turn3(a: [f64; 3], b: [f64; 3], cs: f64, sn: f64) -> [f64; 3] {
    [
        cs * a[0] - sn * b[0],
        cs * a[1] - sn * b[1],
        cs * a[2] - sn * b[2],
    ]
}
/// A unit vector across `u`.
fn across3(u: [f64; 3]) -> [f64; 3] {
    let axis = if u[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    unit3(cross3(axis, u))
}

/// The target shape's fit (shape matching's goal, Mueller et al. 2005; CLOTH_TARGET_FIT_WGSL is its GPU form): over the
/// free particles, the centre of mass c, the shape's centre g and the rotation nearest the covariance
/// A = sum m (x - c)(q - g)^T, by a one-sided Jacobi singular value decomposition (Hestenes 1958): four sweeps turn A's
/// columns pairwise until they are orthogonal (A V = U S); the two longest give two axes each side and their cross
/// products the third, so the rotation is proper and a flat or mirrored shape is fitted as well as a solid one. Written
/// after the shape's points: c from particle 0 and the mass, the rotation's three columns, -R g, and where particle 0 was;
/// particle i's goal is first + (c - first) + R q_i - R g.
fn fit_target(state: F, mut shape: F, n: usize) {
    let first = [state[0] as f64, state[1] as f64, state[2] as f64];
    let mut mass = 0.0;
    let mut sd = [0.0f64; 3];
    let mut sq = [0.0f64; 3];
    // sdq[c] is column c of sum m (x - first) q^T.
    let mut sdq = [[0.0f64; 3]; 3];
    for i in 0..n {
        let w = state[4 * i + 3] as f64;
        if w == 0.0 {
            continue;
        }
        let m = 1.0 / w;
        mass += m;
        let d = [
            m * (state[4 * i] as f64 - first[0]),
            m * (state[4 * i + 1] as f64 - first[1]),
            m * (state[4 * i + 2] as f64 - first[2]),
        ];
        let q = [
            shape[4 * i] as f64,
            shape[4 * i + 1] as f64,
            shape[4 * i + 2] as f64,
        ];
        sd = [sd[0] + d[0], sd[1] + d[1], sd[2] + d[2]];
        sq = [sq[0] + m * q[0], sq[1] + m * q[1], sq[2] + m * q[2]];
        sdq = [
            [
                sdq[0][0] + d[0] * q[0],
                sdq[0][1] + d[1] * q[0],
                sdq[0][2] + d[2] * q[0],
            ],
            [
                sdq[1][0] + d[0] * q[1],
                sdq[1][1] + d[1] * q[1],
                sdq[1][2] + d[2] * q[1],
            ],
            [
                sdq[2][0] + d[0] * q[2],
                sdq[2][1] + d[1] * q[2],
                sdq[2][2] + d[2] * q[2],
            ],
        ];
    }
    if mass == 0.0 {
        return;
    }
    let g = [sq[0] / mass, sq[1] / mass, sq[2] / mass];
    let col = |c: [f64; 3], gc: f64| [c[0] - sd[0] * gc, c[1] - sd[1] * gc, c[2] - sd[2] * gc];
    let (mut a0, mut a1, mut a2) = (col(sdq[0], g[0]), col(sdq[1], g[1]), col(sdq[2], g[2]));
    let (mut v0, mut v1, mut v2) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
    // One pair of columns made orthogonal: the plane rotation, or none when they already are.
    let pair = |ap: [f64; 3], aq: [f64; 3]| -> (f64, f64) {
        let (al, be, ga) = (dot3(ap, ap), dot3(aq, aq), dot3(ap, aq));
        if ga.abs() <= 1e-12 * sqrt(al * be) {
            return (1.0, 0.0);
        }
        let z = (be - al) / (2.0 * ga);
        let t = 1.0 / (z.abs() + sqrt(1.0 + z * z));
        let t = if z < 0.0 { -t } else { t };
        let cs = 1.0 / sqrt(1.0 + t * t);
        (cs, cs * t)
    };
    for _ in 0..4 {
        let (cs, sn) = pair(a0, a1);
        (a0, a1) = (turn3(a0, a1, cs, sn), turn3(a1, a0, cs, -sn));
        (v0, v1) = (turn3(v0, v1, cs, sn), turn3(v1, v0, cs, -sn));
        let (cs, sn) = pair(a1, a2);
        (a1, a2) = (turn3(a1, a2, cs, sn), turn3(a2, a1, cs, -sn));
        (v1, v2) = (turn3(v1, v2, cs, sn), turn3(v2, v1, cs, -sn));
        let (cs, sn) = pair(a2, a0);
        (a2, a0) = (turn3(a2, a0, cs, sn), turn3(a0, a2, cs, -sn));
        (v2, v0) = (turn3(v2, v0, cs, sn), turn3(v0, v2, cs, -sn));
    }
    // The two longest columns, in cyclic order after the shortest.
    let (n0, n1, n2) = (dot3(a0, a0), dot3(a1, a1), dot3(a2, a2));
    let (ai, aj, vi, vj) = if n0 <= n1 && n0 <= n2 {
        (a1, a2, v1, v2)
    } else if n1 <= n2 {
        (a2, a0, v2, v0)
    } else {
        (a0, a1, v0, v1)
    };
    let (ni, nj) = (dot3(ai, ai), dot3(aj, aj));
    let (big, small) = if ni >= nj { (ni, nj) } else { (nj, ni) };
    let (mut u1, mut u2, mut wi, mut wj) = (
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
    );
    if big > 0.0 {
        wi = vi;
        wj = vj;
        if small > 1e-10 * big {
            u1 = unit3(ai);
            let d = dot3(aj, u1);
            u2 = unit3([aj[0] - d * u1[0], aj[1] - d * u1[1], aj[2] - d * u1[2]]);
        } else if ni >= nj {
            u1 = unit3(ai);
            u2 = across3(u1);
        } else {
            u2 = unit3(aj);
            let p = across3(u2);
            u1 = [-p[0], -p[1], -p[2]];
        }
    }
    let u3 = cross3(u1, u2);
    let w3 = cross3(wi, wj);
    let f = 4 * n;
    let mut back = [0.0f64; 3];
    for c in 0..3 {
        for r in 0..3 {
            let x = u1[r] * wi[c] + u2[r] * wj[c] + u3[r] * w3[c];
            shape[f + 4 + 4 * c + r] = x as f32;
            back[r] -= x * g[c];
        }
    }
    for r in 0..3 {
        shape[f + r] = (sd[r] / mass) as f32;
        shape[f + 16 + r] = back[r] as f32;
        shape[f + 20 + r] = state[r];
    }
    shape[f + 3] = mass as f32;
}

/// The surface pass alone (the rest shape's draw vertices, and after a restore).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cloth_surface(header: *const u32) {
    let h = Header(header);
    let n = h.word(H_COUNT);
    let adj_len = h.u32s(H_ADJACENCY, n + 1)[n] as usize + n + 1;
    let triangles_len = 3 * h.word(H_TRIANGLE_COUNT);
    write_surface(
        h.f32s(H_STATE, 12 * n),
        h.f32s(H_NORMALS, 4 * n),
        h.f32s(H_VERTICES, VERTEX * n),
        h.u32s(H_ADJACENCY, adj_len),
        h.u32s(H_TRIANGLES, triangles_len),
        h.f32s(H_UVS, 2 * n),
        n,
        0,
        n,
    );
}

/// The first and one past the last of `count` items that thread `thread` of `threads` takes: a static schedule, the same
/// share every pass, so a pass's work by thread is fixed by the counts alone.
fn share(count: usize, thread: usize, threads: usize) -> (usize, usize) {
    (count * thread / threads, count * (thread + 1) / threads)
}

/// The threads' meeting point between passes (a counting barrier on two shared words: the threads arrived and the
/// generation). The last to arrive clears the count and raises the generation; the others spin on it. Passes are short and
/// evenly shared, so a wait is short; between frames the threads wait in their host (thread.ts) on the frame's go word.
/// One thread never waits. In the shared build the atomics are the memory's own (atomic loads and adds of the threads
/// proposal); the single-threaded build never reaches them.
struct Barrier {
    words: *mut u32,
    threads: u32,
}

impl Barrier {
    fn meet(&self) {
        if self.threads <= 1 {
            return;
        }
        use core::sync::atomic::{AtomicU32, Ordering};
        let arrived = unsafe { &*(self.words as *const AtomicU32) };
        let generation = unsafe { &*(self.words.add(1) as *const AtomicU32) };
        let seen = generation.load(Ordering::Acquire);
        if arrived.fetch_add(1, Ordering::AcqRel) + 1 == self.threads {
            arrived.store(0, Ordering::Release);
            generation.fetch_add(1, Ordering::AcqRel);
            return;
        }
        while generation.load(Ordering::Acquire) == seen {
            core::hint::spin_loop();
        }
    }
}

/// The frame's substeps: for each, the normals (for the drag), integrate, pins, the edges colour by colour, tethers and
/// colliders, in the GPU's order, and the surface pass after each step.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cloth_step(header: *const u32) {
    unsafe { cloth_step_part(header, 0, 1) };
}

/// Thread `thread` of `threads` of a frame (`cloth_step` is thread 0 of 1): every pass is split by a static schedule (each
/// thread a fixed share of the particles, of the pins and of each edge colour) and the threads meet after each. No two items
/// of a pass touch the same particle (a colour's edges share none), and an item's operations do not depend on which thread
/// runs it, so any number of threads gives the same bits. Each thread counts its own work in its four words of the work
/// array.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cloth_step_part(header: *const u32, thread: u32, threads: u32) {
    let h = Header(header);
    let (thread, threads) = (thread as usize, threads.max(1) as usize);
    let barrier = Barrier {
        words: h.word(H_BARRIER) as *mut u32,
        threads: threads as u32,
    };
    let n = h.word(H_COUNT);
    let adj_len = h.u32s(H_ADJACENCY, n + 1)[n] as usize + n + 1;
    let adjacency = h.u32s(H_ADJACENCY, adj_len);
    let triangles = h.u32s(H_TRIANGLES, 3 * h.word(H_TRIANGLE_COUNT));
    let mut state = h.f32s(H_STATE, 12 * n);
    let normals = h.f32s(H_NORMALS, 4 * n);
    let vertices = h.f32s(H_VERTICES, VERTEX * n);
    let uvs = h.f32s(H_UVS, 2 * n);
    let color_count = h.word(H_COLOR_COUNT);
    let colors = h.u32s(H_COLORS, 2 * color_count);
    let mut edge_words = 0;
    for c in 0..color_count {
        let end = (colors[2 * c] + colors[2 * c + 1]) as usize;
        if end > edge_words {
            edge_words = end;
        }
    }
    let edges = h.u32s(H_EDGES, 4 * edge_words);
    let slot_count = h.word(H_SLOT_COUNT);
    let substeps = h.word(H_SUBSTEPS);
    let slots = h.f32s(H_SLOTS, SLOT * slot_count);
    let pin_count = h.word(H_PIN_COUNT);
    let pins = h.f32s(H_PINS, 8 * pin_count);
    let pins_u = h.u32s(H_PINS, 8 * pin_count);
    let collider_count = h.word(H_COLLIDER_COUNT);
    let colliders = h.f32s(H_COLLIDERS, COLLIDER * collider_count);
    let colliders_u = h.u32s(H_COLLIDERS, COLLIDER * collider_count);
    let mut sdf_len = 0;
    for c in 0..collider_count {
        let o = c * COLLIDER;
        if colliders_u[o] == 4 {
            let end = colliders_u[o + 1] as usize
                + colliders_u[o + 28] as usize
                    * colliders_u[o + 29] as usize
                    * colliders_u[o + 30] as usize;
            if end > sdf_len {
                sdf_len = end;
            }
        }
    }
    let sdf = h.f32s(H_SDF, sdf_len);
    let tethers = if h.word(H_TETHERS) != 0 {
        Some(h.u32s(H_TETHERS, 2 * n))
    } else {
        None
    };
    let bend_color_count = h.word(H_BEND_COLOR_COUNT);
    let bend_colors = h.u32s(H_BEND_COLORS, 2 * bend_color_count);
    let mut bend_words = 0;
    for c in 0..bend_color_count {
        let end = (bend_colors[2 * c] + bend_colors[2 * c + 1]) as usize;
        if end > bend_words {
            bend_words = end;
        }
    }
    let bends_u = h.u32s(H_BENDS, BEND * bend_words);
    let bends_f = h.f32s(H_BENDS, BEND * bend_words);
    let block_color_count = h.word(H_BLOCK_COLOR_COUNT);
    let blocks_on = block_color_count > 0;
    let block_colors = h.u32s(H_BLOCK_COLORS, 2 * block_color_count);
    let block_vertices = h.u32s(H_BLOCK_VERTICES, 0);
    let block_lists = h.u32s(H_BLOCKS, 0);
    let mut starts = h.f32s(H_STARTS, 8 * n + 8);
    let shape = h.f32s(H_SHAPE, 4 * n + 24);
    let ties = h.f32s(H_TIES, TIE_MAX_BODIES * (TIE_IN + TIE_OUT));
    let mut work = Buf((h.word(H_WORK) as *mut u32).wrapping_add(WORK * thread));
    for k in 0..WORK {
        work[k] = 0;
    }
    let (lo, hi) = share(n, thread, threads);
    let (pin_lo, pin_hi) = share(pin_count, thread, threads);

    for s in 0..slot_count {
        let o = s * SLOT;
        let dt = slots[o] as f64;
        let a0 = slots[o + 1] as f64;
        let a1 = slots[o + 2] as f64;
        let time = slots[o + 3] as f64;
        let gravity = [
            slots[o + 4] as f64,
            slots[o + 5] as f64,
            slots[o + 6] as f64,
        ];
        let damp = slots[o + 7] as f64;
        let wind = [
            slots[o + 8] as f64,
            slots[o + 9] as f64,
            slots[o + 10] as f64,
        ];
        let turbulence = slots[o + 11] as f64;
        let drag_k = slots[o + 12] as f64;
        let seed = [
            slots[o + 24] as f64,
            slots[o + 25] as f64,
            slots[o + 26] as f64,
        ];
        let gust_count = slots_u(slots, o + 27) as usize;
        let thickness = slots[o + 13] as f64;
        if thread == 0 {
            work[0] += 1;
        }
        // Normals of the shape now, for the drag.
        if drag_k > 0.0 {
            write_normals(state, normals, adjacency, triangles, n, lo, hi);
            barrier.meet();
        }
        // The target shape's fit, by one thread: the same sums in the same order at any thread count.
        let pull = slots[o + 23] as f64;
        if pull > 0.0 {
            if thread == 0 {
                fit_target(state, shape, n);
            }
            barrier.meet();
        }
        // Integrate: the velocity takes the last substep's corrections, damping, the wind's drag and gravity.
        for i in lo..hi {
            let p = i * 4;
            let w = state[p + 3] as f64;
            if w == 0.0 {
                continue;
            }
            work[1] += 1;
            let v = (n + i) * 4;
            let q = (2 * n + i) * 4;
            let mut vx = (state[v] as f64 + (state[p] as f64 - state[q] as f64) / dt) * damp;
            let mut vy =
                (state[v + 1] as f64 + (state[p + 1] as f64 - state[q + 1] as f64) / dt) * damp;
            let mut vz =
                (state[v + 2] as f64 + (state[p + 2] as f64 - state[q + 2] as f64) / dt) * damp;
            let area = normals[p + 3] as f64;
            if drag_k > 0.0 && area > 0.0 {
                let (x, y, z) = (state[p] as f64, state[p + 1] as f64, state[p + 2] as f64);
                let mut u = wind_at(
                    wind,
                    turbulence,
                    x + seed[0],
                    y + seed[1],
                    z + seed[2],
                    time,
                );
                // The placed gusts (gpu-cloth.ts cues): each a smooth bump (1 - (r / radius)^2)^2 of its velocity.
                for g in 0..gust_count {
                    let c = o + 28 + 8 * g;
                    let (dx, dy, dz) = (
                        x - slots[c] as f64,
                        y - slots[c + 1] as f64,
                        z - slots[c + 2] as f64,
                    );
                    let radius = slots[c + 3] as f64;
                    let q = (dx * dx + dy * dy + dz * dz) / (radius * radius);
                    if q < 1.0 {
                        let k = (1.0 - q) * (1.0 - q);
                        for a in 0..3 {
                            u[a] += slots[c + 4 + a] as f64 * k;
                        }
                    }
                }
                let nx = normals[p] as f64;
                let ny = normals[p + 1] as f64;
                let nz = normals[p + 2] as f64;
                let un = (u[0] - vx) * nx + (u[1] - vy) * ny + (u[2] - vz) * nz;
                let k = drag_k * area * w * un.abs() * dt;
                let k = if k < 1.0 { k } else { 1.0 };
                vx += nx * un * k;
                vy += ny * un * k;
                vz += nz * un * k;
            }
            vx += gravity[0] * dt;
            vy += gravity[1] * dt;
            vz += gravity[2] * dt;
            if pull > 0.0 {
                // Toward the particle's point of the target shape as fitted: ((first - x) + (c - first)) + (R q - R g).
                let f = 4 * n;
                let qs = [shape[p] as f64, shape[p + 1] as f64, shape[p + 2] as f64];
                let mut goal = [0.0f64; 3];
                for a in 0..3 {
                    goal[a] = ((shape[f + 20 + a] as f64 - state[p + a] as f64)
                        + shape[f + a] as f64)
                        + (shape[f + 4 + a] as f64 * qs[0]
                            + shape[f + 8 + a] as f64 * qs[1]
                            + shape[f + 12 + a] as f64 * qs[2]
                            + shape[f + 16 + a] as f64);
                }
                vx += goal[0] * pull * dt;
                vy += goal[1] * pull * dt;
                vz += goal[2] * pull * dt;
            }
            state[v] = vx as f32;
            state[v + 1] = vy as f32;
            state[v + 2] = vz as f32;
            state[v + 3] = 0.0;
            state[p] = (state[p] as f64 + vx * dt) as f32;
            state[p + 1] = (state[p + 1] as f64 + vy * dt) as f32;
            state[p + 2] = (state[p + 2] as f64 + vz * dt) as f32;
            state[q] = state[p];
            state[q + 1] = state[p + 1];
            state[q + 2] = state[p + 2];
            state[q + 3] = 0.0;
        }
        barrier.meet();
        // Pins: held particles move from where the pin was to where it is, by the substep's share of the frame. A tie
        // both ways (its body's tag in the record's last word) leaves its particle free: solve_ties holds it.
        for k in pin_lo..pin_hi {
            let b = k * 8;
            if pins[b + 7] > 0.0 {
                continue;
            }
            let i = pins_u[b + 3] as usize;
            let p = i * 4;
            let v = (n + i) * 4;
            let q = (2 * n + i) * 4;
            for a in 0..3 {
                let from = pins[b + a] as f64;
                let to = pins[b + 4 + a] as f64;
                state[p + a] = (from + (to - from) * a1) as f32;
                state[q + a] = state[p + a];
                state[v + a] = (((to - from) * (a1 - a0)) / dt) as f32;
            }
            state[p + 3] = 0.0;
            state[v + 3] = 0.0;
            state[q + 3] = 0.0;
        }
        // Edges, one colour after another: no two edges of a colour share a particle.
        let alpha = [
            slots[o + 16] as f64 / (dt * dt),
            slots[o + 17] as f64 / (dt * dt),
            slots[o + 18] as f64 / (dt * dt),
        ];
        barrier.meet();
        if blocks_on {
            // Vertex block descent (Chen, Liu, Yang and Yuksel 2024): sweeps over the particles colour by colour, each a
            // Newton step on its own three coordinates of the substep's potential, backtracked until it lowers it.
            // The start (as soft-kernel/src/cloth_block.rs): the point of the segment from where the particles were to their
            // predictions with the least potential. The sweeps, each lowering it, then end no higher than where the substep
            // began, so the cloth gains no energy and no sweep throws a hinge over; a cloth at rest, whose previous place is
            // the potential's minimum, stays exactly there, whatever the sweeps.
            for i in lo..hi {
                for k in 0..STARTS {
                    starts[i * 8 + k] = start_share_energy(
                        state,
                        n,
                        i,
                        start_share(k),
                        dt,
                        edges,
                        block_lists,
                        bends_u,
                        bends_f,
                        alpha,
                    );
                }
            }
            barrier.meet();
            if thread == 0 {
                starts[8 * n] = start_choice(starts, n) as f32;
            }
            barrier.meet();
            let t = starts[8 * n] as f64;
            for i in lo..hi {
                let x = start_at(state, n, i, t, dt);
                for a in 0..3 {
                    state[i * 4 + a] = x[a] as f32;
                }
            }
            barrier.meet();
            let sweeps = slots_u(slots, o + 22);
            for _ in 0..sweeps {
                for c in 0..block_color_count {
                    let start = block_colors[2 * c] as usize;
                    let (first, last) = share(block_colors[2 * c + 1] as usize, thread, threads);
                    for k in start + first..start + last {
                        let i = block_vertices[k];
                        if i == NO_EDGE {
                            continue;
                        }
                        work[5] += 1;
                        solve_block(
                            state,
                            n,
                            i as usize,
                            dt,
                            edges,
                            block_lists,
                            bends_u,
                            bends_f,
                            alpha,
                        );
                    }
                    barrier.meet();
                }
            }
        }
        for c in 0..if blocks_on { 0 } else { color_count } {
            let start = colors[2 * c] as usize;
            let (first, last) = share(colors[2 * c + 1] as usize, thread, threads);
            for e in start + first..start + last {
                let i = edges[e * 4];
                if i == NO_EDGE {
                    continue;
                }
                let pi = i as usize * 4;
                let pj = edges[e * 4 + 1] as usize * 4;
                let wi = state[pi + 3] as f64;
                let wj = state[pj + 3] as f64;
                let ws = wi + wj;
                if ws == 0.0 {
                    continue;
                }
                work[2] += 1;
                let dx = state[pi] as f64 - state[pj] as f64;
                let dy = state[pi + 1] as f64 - state[pj + 1] as f64;
                let dz = state[pi + 2] as f64 - state[pj + 2] as f64;
                let len = len3(dx, dy, dz);
                if len < 1e-9 {
                    continue;
                }
                let c = len - f32::from_bits(edges[e * 4 + 2]) as f64;
                let nx = dx / len;
                let ny = dy / len;
                let nz = dz / len;
                let dl = -c / (ws + alpha[edges[e * 4 + 3] as usize]);
                state[pi] = (state[pi] as f64 + nx * wi * dl) as f32;
                state[pi + 1] = (state[pi + 1] as f64 + ny * wi * dl) as f32;
                state[pi + 2] = (state[pi + 2] as f64 + nz * wi * dl) as f32;
                state[pj] = (state[pj] as f64 - nx * wj * dl) as f32;
                state[pj + 1] = (state[pj + 1] as f64 - ny * wj * dl) as f32;
                state[pj + 2] = (state[pj + 2] as f64 - nz * wj * dl) as f32;
            }
            barrier.meet();
        }
        // Measured bending, one element colour after another: each element's three curvature components in turn, each a
        // linear vector constraint C = sum r_j x_j (the r_j summing to zero, so it is taken from particle 0's place), one
        // XPBD solve a substep: dl = -C / (sum w_j r_j^2 + alpha / dt^2), x_j += w_j r_j dl.
        for c in 0..if blocks_on { 0 } else { bend_color_count } {
            let start = bend_colors[2 * c] as usize;
            let (first, last) = share(bend_colors[2 * c + 1] as usize, thread, threads);
            for e in start + first..start + last {
                let o = e * BEND;
                if bends_u[o] == NO_EDGE {
                    continue;
                }
                work[4] += 1;
                let mut at = [0usize; 6];
                let mut w = [0.0f64; 6];
                for j in 0..6 {
                    let p = bends_u[o + j];
                    if p != NO_EDGE {
                        at[j] = p as usize * 4;
                        w[j] = state[at[j] + 3] as f64;
                    }
                }
                let base = [
                    state[at[0]] as f64,
                    state[at[0] + 1] as f64,
                    state[at[0] + 2] as f64,
                ];
                for k in 0..3 {
                    let alpha = bends_f[o + 24 + k] as f64 / (dt * dt);
                    let mut value = [0.0f64; 3];
                    let mut sum = 0.0;
                    for j in 0..6 {
                        if bends_u[o + j] == NO_EDGE {
                            continue;
                        }
                        let r = bends_f[o + 6 + 6 * k + j] as f64;
                        for a in 0..3 {
                            value[a] += r * (state[at[j] + a] as f64 - base[a]);
                        }
                        sum += w[j] * r * r;
                    }
                    if !(sum > 0.0) {
                        continue;
                    }
                    let den = sum + alpha;
                    for j in 0..6 {
                        if bends_u[o + j] == NO_EDGE || w[j] == 0.0 {
                            continue;
                        }
                        let s = w[j] * bends_f[o + 6 + 6 * k + j] as f64 / den;
                        for a in 0..3 {
                            state[at[j] + a] = (state[at[j] + a] as f64 - s * value[a]) as f32;
                        }
                    }
                }
            }
            barrier.meet();
        }
        // Ties both ways, by one thread in pin order: a body's ties all move the same correction.
        let tie_bodies = slots_u(slots, o + 60) as usize;
        if tie_bodies > 0 {
            if thread == 0 {
                let stretch = slots[o + 21] as f64;
                solve_ties(
                    state,
                    pins,
                    ties,
                    tethers,
                    stretch,
                    pin_count,
                    tie_bodies,
                    dt,
                    a1,
                    a0 == 0.0,
                );
            }
            barrier.meet();
        }
        // Tethers: a free particle past its rest distance along the cloth (times 1 + slack) from its pin is pulled back.
        if let Some(t) = &tethers {
            let stretch = slots[o + 21] as f64;
            for i in lo..hi {
                let anchor = t[i * 2];
                let p = i * 4;
                if anchor == NO_EDGE || anchor & TIED != 0 || state[p + 3] == 0.0 {
                    continue;
                }
                let a = anchor as usize * 4;
                let dx = state[p] as f64 - state[a] as f64;
                let dy = state[p + 1] as f64 - state[a + 1] as f64;
                let dz = state[p + 2] as f64 - state[a + 2] as f64;
                let l = len3(dx, dy, dz);
                let most = f32::from_bits(t[i * 2 + 1]) as f64 * stretch;
                if !(l > most) {
                    continue;
                }
                let k = most / l;
                state[p] = (state[a] as f64 + dx * k) as f32;
                state[p + 1] = (state[a + 1] as f64 + dy * k) as f32;
                state[p + 2] = (state[a + 2] as f64 + dz * k) as f32;
            }
        }
        // Colliders, in order: push out to the thickness, then hold back the slide (Coulomb).
        if collider_count > 0 {
            // Each collider's pose this substep and the last is the same for every particle: worked out once (on the stack).
            let zero = Pose {
                x0: [0.0; 3],
                x1: [0.0; 3],
                q0: [0.0; 4],
                q1: [0.0; 4],
                back: [0.0; 4],
            };
            let mut poses = [zero; 32];
            let pose = Buf(poses.as_mut_ptr());
            for c in 0..collider_count {
                let mut at = pose;
                at[c] = collider_pose(colliders, c, a0, a1);
            }
            for i in lo..hi {
                let p = i * 4;
                if state[p + 3] == 0.0 {
                    continue;
                }
                for c in 0..collider_count {
                    if colliders[c * COLLIDER + 31] > 0.0 {
                        continue;
                    }
                    work[3] += 1;
                    if let Some(r) = collide(
                        state,
                        p,
                        n,
                        i,
                        dt,
                        colliders,
                        colliders_u,
                        sdf,
                        c,
                        &pose[c],
                        thickness,
                    ) {
                        state[p] = r[0] as f32;
                        state[p + 1] = r[1] as f32;
                        state[p + 2] = r[2] as f32;
                    }
                }
            }
        }
        barrier.meet();
        // Colliders on bodies tied both ways, then the tied bodies' velocities, by one thread.
        if tie_bodies > 0 {
            if thread == 0 {
                work[3] += contact_ties(
                    state,
                    n,
                    colliders,
                    colliders_u,
                    sdf,
                    collider_count,
                    ties,
                    dt,
                    a0,
                    a1,
                    thickness,
                );
                end_ties(ties, tie_bodies, dt);
            }
            barrier.meet();
        }
        if (s + 1) % substeps == 0 {
            write_surface(
                state, normals, vertices, adjacency, triangles, uvs, n, lo, hi,
            );
            barrier.meet();
        }
    }
}

/// Quaternion product a b (x, y, z, w).
fn qmul(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

fn qnorm(q: [f64; 4]) -> [f64; 4] {
    let l = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    if l > 0.0 {
        [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

/// q turned by the small rotation vector `t` (Mueller et al. 2020, eq. 8): q + 1/2 [t, 0] q, normalised.
fn qturn(q: [f64; 4], t: [f64; 3]) -> [f64; 4] {
    let d = qmul([t[0], t[1], t[2], 0.0], q);
    qnorm([
        q[0] + 0.5 * d[0],
        q[1] + 0.5 * d[1],
        q[2] + 0.5 * d[2],
        q[3] + 0.5 * d[3],
    ])
}

fn read3(d: F, at: usize) -> [f64; 3] {
    [d[at] as f64, d[at + 1] as f64, d[at + 2] as f64]
}
fn read4(d: F, at: usize) -> [f64; 4] {
    [
        d[at] as f64,
        d[at + 1] as f64,
        d[at + 2] as f64,
        d[at + 3] as f64,
    ]
}
fn write3(mut d: F, at: usize, v: [f64; 3]) {
    d[at] = v[0] as f32;
    d[at + 1] = v[1] as f32;
    d[at + 2] = v[2] as f32;
}
fn write4(mut d: F, at: usize, v: [f64; 4]) {
    d[at] = v[0] as f32;
    d[at + 1] = v[1] as f32;
    d[at + 2] = v[2] as f32;
    d[at + 3] = v[3] as f32;
}
/// The body's inverse inertia in the world times `v`, at its turn `q` (the body's pose times its principal frame): the
/// locked world axes (`lock`, 1 free and 0 locked) take and give nothing, as `effectiveWorldInverseInertia`.
fn inertia_times(d: F, at: usize, q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let lock = read3(d, at + 4);
    let u = [v[0] * lock[0], v[1] * lock[1], v[2] * lock[2]];
    let mut l = rotate([-q[0], -q[1], -q[2], q[3]], u);
    for a in 0..3 {
        l[a] *= d[at + a] as f64;
    }
    let w = rotate(q, l);
    [w[0] * lock[0], w[1] * lock[1], w[2] * lock[2]]
}

/// The ties both ways, one substep (`first`: the frame's first), on one thread: every dynamic body a tie holds is solved
/// inside the cloth's substep as a rigid body of its own mass and inertia (Mueller, Macklin, Chentanez, Jeschke and Kim,
/// "Detailed rigid body simulation with extended position based dynamics", 2020), as a correction to the path the rigid
/// world stepped it on this frame: the correction's offset, velocity, turn and spin (Dx, Dv, Dq, Dw) move it off that
/// path. On the path the body's centre goes straight and its turn by nlerp from the frame's start to its end, so a tie's
/// arm keeps its length however fast the body spins, and the inertia turns with the body. Each tie is a zero-length XPBD
/// attachment between its particle and its point on the body, along the gap n:
/// dl = -C / (w_p + n M^-1 n + (r x n) I^-1 (r x n)); the particle moves by w_p dl n, the body takes -dl n at the point.
/// The gap's impulse passes whole between the two, so cloth and body keep their momentum. The host reads the corrections
/// after the frame and gives them to the body (`absorb` in its next record subtracts them here, so a correction read back
/// frames late is never given twice).
#[allow(clippy::too_many_arguments)]
fn solve_ties(
    mut state: F,
    pins: F,
    ties: F,
    tethers: Option<U>,
    stretch: f64,
    pin_count: usize,
    bodies: usize,
    dt: f64,
    a1: f64,
    first: bool,
) {
    let base = TIE_MAX_BODIES * TIE_IN;
    for b in 0..bodies {
        let i = b * TIE_IN;
        let c = base + b * TIE_OUT;
        let mut dx = read3(ties, c);
        let mut dv = read3(ties, c + 4);
        let mut dq = read4(ties, c + 8);
        let mut dw = read3(ties, c + 12);
        if first && ties[i + 7] > 0.0 {
            // A body newly tied: its record's correction starts afresh.
            dx = [0.0; 3];
            dv = [0.0; 3];
            dq = [0.0, 0.0, 0.0, 1.0];
            dw = [0.0; 3];
        }
        if first && ties[i + 3] > 0.0 {
            let ax = read3(ties, i + 32);
            let av = read3(ties, i + 36);
            let aq = read4(ties, i + 40);
            let aw = read3(ties, i + 44);
            for a in 0..3 {
                dx[a] -= ax[a];
                dv[a] -= av[a];
                dw[a] -= aw[a];
            }
            dq = qnorm(qmul(dq, [-aq[0], -aq[1], -aq[2], aq[3]]));
        }
        // Predicted: the correction carries on at its own velocity and spin over the substep.
        write3(ties, c + 4, dv);
        write3(ties, c + 12, dw);
        write3(ties, c + 16, dx);
        write4(ties, c + 20, dq);
        for a in 0..3 {
            dx[a] += dv[a] * dt;
        }
        dq = qturn(dq, [dw[0] * dt, dw[1] * dt, dw[2] * dt]);
        write3(ties, c, dx);
        write4(ties, c + 8, dq);
    }
    for k in 0..pin_count {
        let o = k * 8;
        let tag = pins[o + 7] as f64;
        if !(tag > 0.0) {
            continue;
        }
        let b = tag as usize - 1;
        let i = b * TIE_IN;
        let c = base + b * TIE_OUT;
        let p = pins[o + 3].to_bits() as usize * 4;
        let wp = state[p + 3] as f64;
        let mut dx = read3(ties, c);
        let mut dq = read4(ties, c + 8);
        // The body's turn now: its correction times its path's, and its principal frame for the inertia.
        let turn = qmul(dq, nlerp(ties, i + 12, i + 16, a1));
        let frame = qmul(turn, read4(ties, i + 20));
        // A two-way tie's record holds its arm from the centre of mass in the body's frame where a pin holds its start.
        let r = rotate(turn, read3(pins, o));
        let (c0, c1) = (read3(ties, i), read3(ties, i + 4));
        let mut gap = [0.0f64; 3];
        for a in 0..3 {
            gap[a] = state[p + a] as f64 - (c0[a] + (c1[a] - c0[a]) * a1 + dx[a] + r[a]);
        }
        let len = len3(gap[0], gap[1], gap[2]);
        if !(len > 1e-12) {
            continue;
        }
        let nrm = [gap[0] / len, gap[1] / len, gap[2] / len];
        let rn = cross3(r, nrm);
        let irn = inertia_times(ties, i + 24, frame, rn);
        let wb = ties[i + 8] as f64 * nrm[0] * nrm[0]
            + ties[i + 9] as f64 * nrm[1] * nrm[1]
            + ties[i + 10] as f64 * nrm[2] * nrm[2]
            + dot3(rn, irn);
        let w = wp + wb;
        if !(w > 0.0) {
            continue;
        }
        let dl = -len / w;
        for a in 0..3 {
            state[p + a] = (state[p + a] as f64 + wp * dl * nrm[a]) as f32;
            dx[a] -= ties[i + 8 + a] as f64 * dl * nrm[a];
        }
        // The body's turn from the impulse -dl n at its point: I^-1 (r x -dl n) = -dl I^-1 (r x n).
        dq = qturn(dq, [-dl * irn[0], -dl * irn[1], -dl * irn[2]]);
        // The particle's tether (Kim, Chentanez and Mueller 2012), with the body it now holds: past its most from its
        // anchor along the cloth, particle and body point go back to it together, the body taking the impulse that moves
        // its point there (j = -C / w_b along the tether), as a pin holds a body through the cloth.
        if let Some(t) = tethers {
            let anchor = t[2 * (p / 4)];
            if anchor != NO_EDGE && anchor & TIED != 0 {
                let a = (anchor & !TIED) as usize * 4;
                let mut d = [0.0f64; 3];
                for e in 0..3 {
                    d[e] = state[p + e] as f64 - state[a + e] as f64;
                }
                let l = len3(d[0], d[1], d[2]);
                let most = f32::from_bits(t[2 * (p / 4) + 1]) as f64 * stretch;
                if l > most {
                    let m = [d[0] / l, d[1] / l, d[2] / l];
                    let turn = qmul(dq, nlerp(ties, i + 12, i + 16, a1));
                    let frame = qmul(turn, read4(ties, i + 20));
                    let r = rotate(turn, read3(pins, o));
                    let rm = cross3(r, m);
                    let irm = inertia_times(ties, i + 24, frame, rm);
                    let wm = ties[i + 8] as f64 * m[0] * m[0]
                        + ties[i + 9] as f64 * m[1] * m[1]
                        + ties[i + 10] as f64 * m[2] * m[2]
                        + dot3(rm, irm);
                    let cut = l - most;
                    for e in 0..3 {
                        state[p + e] = (state[p + e] as f64 - cut * m[e]) as f32;
                    }
                    if wm > 0.0 {
                        let j = -cut / wm;
                        for e in 0..3 {
                            dx[e] += ties[i + 8 + e] as f64 * j * m[e];
                        }
                        dq = qturn(dq, [j * irm[0], j * irm[1], j * irm[2]]);
                    }
                }
            }
        }
        write3(ties, c, dx);
        write4(ties, c + 8, dq);
    }
}

/// The colliders riding on bodies tied both ways (a collider's word 31 holds its body's record number plus one, words 4
/// to 11 its arm from the body's centre of mass and its turn, in the body's frame), by one thread in collider then
/// particle order, after the one-way colliders: each contact is the one-way push-out and Coulomb hold-back (`collide`),
/// against the body where its correction has it now, shared between particle and body by their inverse masses along the
/// push: dl = |d| / (w_p + u M^-1 u + (r x u) I^-1 (r x u)) along the push's direction u, the particle moving w_p dl u and
/// the body taking the impulse -dl u at the contact point, so momentum passes whole (Mueller et al. 2020, as the ties).
/// Returns the particle-collider tests made.
#[allow(clippy::too_many_arguments)]
fn contact_ties(
    mut state: F,
    n: usize,
    d: F,
    du: U,
    sdf: F,
    collider_count: usize,
    ties: F,
    dt: f64,
    a0: f64,
    a1: f64,
    thickness: f64,
) -> u32 {
    let base = TIE_MAX_BODIES * TIE_IN;
    let mut tests = 0;
    for c in 0..collider_count {
        let o = c * COLLIDER;
        let tag = d[o + 31] as f64;
        if !(tag > 0.0) {
            continue;
        }
        let b = tag as usize - 1;
        let i = b * TIE_IN;
        let k = base + b * TIE_OUT;
        let arm = read3(d, o + 4);
        let lq = read4(d, o + 8);
        let (c0, c1) = (read3(ties, i), read3(ties, i + 4));
        let path1 = nlerp(ties, i + 12, i + 16, a1);
        // The collider a substep ago: the path's start with the correction as the substep began.
        let turn0 = qmul(read4(ties, k + 20), nlerp(ties, i + 12, i + 16, a0));
        let before = read3(ties, k + 16);
        let r0 = rotate(turn0, arm);
        let mut x0 = [0.0; 3];
        for a in 0..3 {
            x0[a] = c0[a] + (c1[a] - c0[a]) * a0 + before[a] + r0[a];
        }
        let q0 = qmul(turn0, lq);
        for p in 0..n {
            let at = p * 4;
            let wp = state[at + 3] as f64;
            if wp == 0.0 {
                continue;
            }
            tests += 1;
            let mut dx = read3(ties, k);
            let mut dq = read4(ties, k + 8);
            let turn = qmul(dq, path1);
            let r1 = rotate(turn, arm);
            let mut centre = [0.0; 3];
            let mut x1 = [0.0; 3];
            for a in 0..3 {
                centre[a] = c0[a] + (c1[a] - c0[a]) * a1 + dx[a];
                x1[a] = centre[a] + r1[a];
            }
            let q1 = qmul(turn, lq);
            let pose = Pose {
                x0,
                x1,
                q0,
                q1,
                back: [-q1[0], -q1[1], -q1[2], q1[3]],
            };
            let Some(to) = collide(state, at, n, p, dt, d, du, sdf, c, &pose, thickness) else {
                continue;
            };
            let mut u = [0.0; 3];
            for a in 0..3 {
                u[a] = to[a] - state[at + a] as f64;
            }
            let len = len3(u[0], u[1], u[2]);
            if !(len > 1e-12) {
                continue;
            }
            let mut r = [0.0; 3];
            for a in 0..3 {
                u[a] /= len;
                r[a] = to[a] - centre[a];
            }
            let ru = cross3(r, u);
            let iru = inertia_times(ties, i + 24, qmul(turn, read4(ties, i + 20)), ru);
            let w = wp
                + ties[i + 8] as f64 * u[0] * u[0]
                + ties[i + 9] as f64 * u[1] * u[1]
                + ties[i + 10] as f64 * u[2] * u[2]
                + dot3(ru, iru);
            let dl = len / w;
            for a in 0..3 {
                state[at + a] = (state[at + a] as f64 + wp * dl * u[a]) as f32;
                dx[a] -= ties[i + 8 + a] as f64 * dl * u[a];
            }
            dq = qturn(dq, [-dl * iru[0], -dl * iru[1], -dl * iru[2]]);
            write3(ties, k, dx);
            write4(ties, k + 8, dq);
        }
    }
    tests
}

/// The tied bodies' velocity and spin from their corrections over the substep (the ties and contacts both done).
fn end_ties(ties: F, bodies: usize, dt: f64) {
    let base = TIE_MAX_BODIES * TIE_IN;
    for b in 0..bodies {
        let c = base + b * TIE_OUT;
        let (dx, before) = (read3(ties, c), read3(ties, c + 16));
        write3(
            ties,
            c + 4,
            [
                (dx[0] - before[0]) / dt,
                (dx[1] - before[1]) / dt,
                (dx[2] - before[2]) / dt,
            ],
        );
        let dq = read4(ties, c + 8);
        let q0 = read4(ties, c + 20);
        let d = qmul(dq, [-q0[0], -q0[1], -q0[2], q0[3]]);
        let s = if d[3] < 0.0 { -2.0 / dt } else { 2.0 / dt };
        write3(ties, c + 12, [d[0] * s, d[1] * s, d[2] * s]);
    }
}

/// `alpha[kind]` with no bounds check (a check's panic location would put a data section into the stateless module).
fn pick(alpha: [f64; 3], kind: u32) -> f64 {
    if kind == 0 {
        alpha[0]
    } else if kind == 1 {
        alpha[1]
    } else {
        alpha[2]
    }
}

fn slots_u(slots: F, at: usize) -> u32 {
    slots[at].to_bits()
}

/// A rigid edge's spring on the vertex-block solver: ten times the substep's rate on the edge's two masses, which no sweep
/// can stretch by more than a sliver (soft-kernel/src/cloth_block.rs does the same); a compliant edge's is 1 / compliance.
fn block_stiffness(compliance: f64, wi: f64, wj: f64, dt: f64) -> f64 {
    if compliance > 0.0 {
        1.0 / compliance
    } else {
        let rate = 10.0 / dt;
        rate * rate / (wi + wj)
    }
}

/// Bending element `o`'s component `c` value, sum r_j (x_j - x_0), with particle `i` at `x` and the others where they are.
fn bend_value(state: F, bu: U, bf: F, o: usize, c: usize, i: usize, x: [f64; 3]) -> [f64; 3] {
    let at = |p: usize, a: usize| {
        if p == i {
            x[a]
        } else {
            state[p * 4 + a] as f64
        }
    };
    let base = bu[o] as usize;
    let mut v = [0.0f64; 3];
    for j in 0..6 {
        let pj = bu[o + j];
        if pj == NO_EDGE {
            continue;
        }
        let r = bf[o + 6 + 6 * c + j] as f64;
        for a in 0..3 {
            v[a] += r * (at(pj as usize, a) - at(base, a));
        }
    }
    v
}

/// The block's potential, up to a constant, with particle `i` at `x` and the others where they are: its inertia toward
/// the prediction `y`, its edges' springs and its bending elements.
#[allow(clippy::too_many_arguments)]
fn block_energy(
    state: F,
    n: usize,
    i: usize,
    x: [f64; 3],
    y: [f64; 3],
    inertia: f64,
    dt: f64,
    edges: U,
    lists: U,
    bu: U,
    bf: F,
    alpha: [f64; 3],
) -> f64 {
    let mut e = 0.0;
    for a in 0..3 {
        e += 0.5 * inertia * (x[a] - y[a]) * (x[a] - y[a]);
    }
    let wi = state[i * 4 + 3] as f64;
    for k in lists[1 + i]..lists[2 + i] {
        let edge = lists[1 + n + 1 + k as usize] as usize * 4;
        let j = if edges[edge] as usize == i {
            edges[edge + 1]
        } else {
            edges[edge]
        } as usize
            * 4;
        let l = len3(
            x[0] - state[j] as f64,
            x[1] - state[j + 1] as f64,
            x[2] - state[j + 2] as f64,
        );
        let s = l - f32::from_bits(edges[edge + 2]) as f64;
        let ks = block_stiffness(
            pick(alpha, edges[edge + 3]) * dt * dt,
            wi,
            state[j + 3] as f64,
            dt,
        );
        e += 0.5 * ks * s * s;
    }
    let bs = lists[0] as usize;
    for k in lists[bs + i]..lists[bs + i + 1] {
        let o = (lists[bs + n + 1 + k as usize] as usize / 8) * BEND;
        for c in 0..3 {
            let v = bend_value(state, bu, bf, o, c, i, x);
            e += 0.5 / bf[o + 24 + c] as f64 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        }
    }
    e
}

/// One vertex block: a Newton step on particle `i`'s coordinates of the substep's potential (inertia m / dt^2 toward its
/// prediction, its edges' springs with their Hessians projected to stay positive when squeezed, its bending elements' exact
/// k r_i^2 I), halved until the potential falls (backtracking, Nocedal and Wright 2006, section 3.1).
#[allow(clippy::too_many_arguments)]
fn solve_block(
    mut state: F,
    n: usize,
    i: usize,
    dt: f64,
    edges: U,
    lists: U,
    bu: U,
    bf: F,
    alpha: [f64; 3],
) {
    let p = i * 4;
    let wi = state[p + 3] as f64;
    if wi == 0.0 {
        return;
    }
    let q = (2 * n + i) * 4;
    let inertia = 1.0 / (wi * dt * dt);
    let x = [state[p] as f64, state[p + 1] as f64, state[p + 2] as f64];
    let y = [state[q] as f64, state[q + 1] as f64, state[q + 2] as f64];
    let mut g = [
        inertia * (x[0] - y[0]),
        inertia * (x[1] - y[1]),
        inertia * (x[2] - y[2]),
    ];
    // The Hessian, symmetric: xx, yy, zz, xy, xz, yz.
    let mut h = [inertia, inertia, inertia, 0.0, 0.0, 0.0];
    for k in lists[1 + i]..lists[2 + i] {
        let edge = lists[1 + n + 1 + k as usize] as usize * 4;
        let j = if edges[edge] as usize == i {
            edges[edge + 1]
        } else {
            edges[edge]
        } as usize
            * 4;
        let d = [
            x[0] - state[j] as f64,
            x[1] - state[j + 1] as f64,
            x[2] - state[j + 2] as f64,
        ];
        let l = len3(d[0], d[1], d[2]);
        if !(l > 1e-12) {
            continue;
        }
        let rest = f32::from_bits(edges[edge + 2]) as f64;
        let ks = block_stiffness(
            pick(alpha, edges[edge + 3]) * dt * dt,
            wi,
            state[j + 3] as f64,
            dt,
        );
        let nv = [d[0] / l, d[1] / l, d[2] / l];
        // k [n n^T + s (I - n n^T)], s = max(0, 1 - L / l): the part of the spring's Hessian that stays positive.
        let side = if l > rest { 1.0 - rest / l } else { 0.0 };
        let along = ks * (1.0 - side);
        for a in 0..3 {
            g[a] += ks * (l - rest) * nv[a];
        }
        h[0] += along * nv[0] * nv[0] + ks * side;
        h[1] += along * nv[1] * nv[1] + ks * side;
        h[2] += along * nv[2] * nv[2] + ks * side;
        h[3] += along * nv[0] * nv[1];
        h[4] += along * nv[0] * nv[2];
        h[5] += along * nv[1] * nv[2];
    }
    let bs = lists[0] as usize;
    for k in lists[bs + i]..lists[bs + i + 1] {
        let slot = lists[bs + n + 1 + k as usize] as usize;
        let o = (slot / 8) * BEND;
        let own = slot % 8;
        for c in 0..3 {
            let v = bend_value(state, bu, bf, o, c, i, x);
            let stiff = 1.0 / bf[o + 24 + c] as f64;
            let ri = bf[o + 6 + 6 * c + own] as f64;
            for a in 0..3 {
                g[a] += stiff * ri * v[a];
            }
            h[0] += stiff * ri * ri;
            h[1] += stiff * ri * ri;
            h[2] += stiff * ri * ri;
        }
    }
    let mut step = solve3(h, g);
    if !(step[0].is_finite() && step[1].is_finite() && step[2].is_finite()) {
        return;
    }
    let start = block_energy(state, n, i, x, y, inertia, dt, edges, lists, bu, bf, alpha);
    for _ in 0..24 {
        let trial = [x[0] - step[0], x[1] - step[1], x[2] - step[2]];
        if block_energy(
            state, n, i, trial, y, inertia, dt, edges, lists, bu, bf, alpha,
        ) <= start
        {
            for a in 0..3 {
                state[p + a] = trial[a] as f32;
            }
            return;
        }
        step = [0.5 * step[0], 0.5 * step[1], 0.5 * step[2]];
    }
}

/// A symmetric 3 by 3 solve (LDL^T): the Hessian is positive definite (the inertia alone is).
fn solve3([xx, yy, zz, xy, xz, yz]: [f64; 6], b: [f64; 3]) -> [f64; 3] {
    let yx = xy / xx;
    let zx = xz / xx;
    let dyy = yy - yx * xy;
    let zy = (yz - zx * xy) / dyy;
    let dzz = zz - zx * xz - zy * zy * dyy;
    let sy = b[1] - yx * b[0];
    let z = (b[2] - zx * b[0] - zy * sy) / dzz;
    let yv = sy / dyy - zy * z;
    [b[0] / xx - yx * yv - zx * z, yv, z]
}

/// Candidates of the vertex-block start: t = 1, 1/2, 1/4, 1/8, 1/16, 0 of the way from where a particle was to its prediction.
const STARTS: usize = 6;
/// Threads of the safeguard's sum (the GPU's one workgroup): each sums a fixed stride, then a fixed tree joins them.
const SUM_THREADS: usize = 256;

fn start_share(k: usize) -> f64 {
    if k + 1 == STARTS {
        0.0
    } else {
        1.0 / (1u32 << k) as f64
    }
}

/// Particle `i`'s place at start candidate `t`: where it was (its prediction less its velocity's move) plus `t` of the way
/// to its prediction; a pinned particle where its pin holds it.
fn start_at(state: F, n: usize, i: usize, t: f64, dt: f64) -> [f64; 3] {
    let p = i * 4;
    if state[p + 3] == 0.0 {
        return [state[p] as f64, state[p + 1] as f64, state[p + 2] as f64];
    }
    let (v, q) = ((n + i) * 4, (2 * n + i) * 4);
    let mut x = [0.0f64; 3];
    for a in 0..3 {
        let was = state[q + a] as f64 - state[v + a] as f64 * dt;
        x[a] = was + t * (state[p + a] as f64 - was);
    }
    x
}

/// Particle `i`'s share of the substep's potential at start candidate `t`, f32 as the GPU sums it: its inertia, half of
/// each of its edges' springs and its share (one over the element's particles) of each of its bending elements.
#[allow(clippy::too_many_arguments)]
fn start_share_energy(
    state: F,
    n: usize,
    i: usize,
    t: f64,
    dt: f64,
    edges: U,
    lists: U,
    bu: U,
    bf: F,
    alpha: [f64; 3],
) -> f32 {
    let p = i * 4;
    let wi = state[p + 3] as f64;
    let x = start_at(state, n, i, t, dt);
    let mut e = 0.0f64;
    if wi > 0.0 {
        let q = (2 * n + i) * 4;
        for a in 0..3 {
            let d = x[a] - state[q + a] as f64;
            e += 0.5 / (wi * dt * dt) * d * d;
        }
    }
    for k in lists[1 + i]..lists[2 + i] {
        let edge = lists[1 + n + 1 + k as usize] as usize * 4;
        let j = if edges[edge] as usize == i {
            edges[edge + 1]
        } else {
            edges[edge]
        } as usize;
        let xj = start_at(state, n, j, t, dt);
        let l = len3(x[0] - xj[0], x[1] - xj[1], x[2] - xj[2]);
        let s = l - f32::from_bits(edges[edge + 2]) as f64;
        let wj = state[j * 4 + 3] as f64;
        if wi + wj > 0.0 {
            let ks = block_stiffness(pick(alpha, edges[edge + 3]) * dt * dt, wi, wj, dt);
            e += 0.25 * ks * s * s;
        }
    }
    let bs = lists[0] as usize;
    for k in lists[bs + i]..lists[bs + i + 1] {
        let o = (lists[bs + n + 1 + k as usize] as usize / 8) * BEND;
        let mut parts = 0.0;
        for j in 0..6 {
            if bu[o + j] != NO_EDGE {
                parts += 1.0;
            }
        }
        let x0 = start_at(state, n, bu[o] as usize, t, dt);
        for c in 0..3 {
            let mut v = [0.0f64; 3];
            for j in 0..6 {
                let pj = bu[o + j];
                if pj == NO_EDGE {
                    continue;
                }
                let xj = start_at(state, n, pj as usize, t, dt);
                let r = bf[o + 6 + 6 * c + j] as f64;
                for a in 0..3 {
                    v[a] += r * (xj[a] - x0[a]);
                }
            }
            e += 0.5 / bf[o + 24 + c] as f64 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) / parts;
        }
    }
    e as f32
}

/// The safeguard's choice: each candidate's potential summed as the GPU's one workgroup sums it (thread t the particles
/// t, t + 256, ... in order, in f32, then a fixed tree), and the candidate of least potential (the first of equals).
fn start_choice(phi: F, n: usize) -> f64 {
    let mut room = [0.0f32; SUM_THREADS * STARTS];
    let mut sums = Buf(room.as_mut_ptr());
    for t in 0..SUM_THREADS {
        let mut i = t;
        while i < n {
            for k in 0..STARTS {
                sums[t * STARTS + k] += phi[i * 8 + k];
            }
            i += SUM_THREADS;
        }
    }
    let mut stride = SUM_THREADS / 2;
    while stride > 0 {
        for t in 0..stride {
            for k in 0..STARTS {
                sums[t * STARTS + k] += sums[(t + stride) * STARTS + k];
            }
        }
        stride /= 2;
    }
    let mut best = 0;
    for k in 1..STARTS {
        if sums[k] < sums[best] {
            best = k;
        }
    }
    start_share(best)
}
