// A hyperelastic thin-shell membrane on the triangles of a closed soft surface, with the gas it holds, solved by vertex block
// descent (Chen, Liu, Yang and Yuksel, "Vertex Block Descent", ACM TOG 43(4), SIGGRAPH 2024).
//
// The law is the incompressible neo-Hookean membrane (Treloar, "The Physics of Rubber Elasticity", 3rd ed. 1975, ch. 4 and
// 10; Adkins and Rivlin, "Large elastic deformations of isotropic materials IX: the deformation of thin shells", Phil.
// Trans. R. Soc. A 244, 1952): with F the 3 x 2 deformation gradient of a triangle (its rest shape in its own plane mapped
// to where it is now), C = F^T F and J = sqrt(det C) = |f0 x f1| its area stretch, the thickness follows from
// incompressibility as H / J, and the energy per rest area is (mu H / 2) (tr C + 1 / J^2 - 3). A sphere of rest radius R
// stretched by lambda all round then needs the pressure p = 2 mu H / R (1 / lambda - 1 / lambda^7) (the same papers; the
// peak at lambda = 7^(1/6) is a balloon's), which the tests hold it to.
//
// The gas is the isothermal chamber of src/volume.rs, here as its energy, -nRT ln V + p_out V, so the membrane and the gas
// meet at one stationary point: their forces balance there. Each pass visits every particle on a membrane and takes one
// Newton step on its own three coordinates of the piece's incremental potential, m/2 |x - y|^2 + h^2 (E_membrane + E_gas),
// with the others held. Per particle and triangle the Hessian used is the majorizer mu H A0 [|s|^2 I + 3 J^-4 q q^T] (q the
// gradient of J at the particle, s its row of the rest-shape inverse): J is the norm of a function affine in one particle,
// so convex in it, and the dropped term -J^-3 d2J is negative. The gas's Hessian, nRT / V^2 g g^T, is exact, V being linear
// in each particle. The step is then cut back until the particle's potential falls, as the rubber cells' is
// (vertex_block.rs), so every step lowers the potential.
use crate::math::sqrt64;
use crate::world::World;
use margoengine_physics_kernel_common::pinned::{exp, ln};

const NONE: u32 = u32::MAX;

type V3 = [f64; 3];

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// The sheet's law: its energy per rest area as a function of T = tr C and the area stretch J (the thickness stretch is 1 / J).
///
/// With `lock` 0 it is the neo-Hookean sheet above, (mu / 2) (T + 1 / J^2 - 3), `mu` being mu H.
///
/// With `lock` = 3 lambda_max^2 it is the nonaffine network of Davidson and Goulbourne ("A nonaffine network model for
/// elastomers undergoing finite deformations", J. Mech. Phys. Solids 61, 2013): crosslinked chains that lock as I1 nears
/// 3 lambda_max^2, and entanglements that act on the principal stretches,
///   W = Gc [I1 / 6 - lambda_max^2 ln(3 lambda_max^2 - I1)] + Ge sum_i (lambda_i + 1 / lambda_i),
/// with `mu` = Gc H and `entangle` = Ge H. In the sheet I1 = T + 1 / J^2, and with s = lambda_1 + lambda_2 = sqrt(T + 2 J)
/// the sums are s + 1 / J and s / J + J, so the law is still a function of T and J alone. Past 99% of the lock the
/// logarithm is continued by its second-order Taylor polynomial, so a sheet thrown past its lock has a finite energy and
/// is pulled back.
#[derive(Clone, Copy)]
pub(crate) struct Law {
    pub mu: f64,
    pub entangle: f64,
    pub lock: f64,
}

/// A law's value, its first derivatives by (T, J) and its second ones (TT, TJ, JJ).
pub(crate) type LawTerms = (f64, [f64; 2], [f64; 3]);

impl Law {
    /// -ln(lock - i1) and its first two derivatives, continued past 99% of the lock.
    pub(crate) fn chain(self, i1: f64) -> [f64; 3] {
        let edge = 0.99 * self.lock;
        let gap = self.lock - if i1 < edge { i1 } else { edge };
        let over = if i1 < edge { 0.0 } else { (i1 - edge) / gap };
        [-ln(gap) + over + 0.5 * over * over, (1.0 + over) / gap, 1.0 / (gap * gap)]
    }

    pub(crate) fn terms(self, t: f64, j: f64) -> LawTerms {
        let j2 = j * j;
        let j3 = j2 * j;
        if !(self.lock > 0.0) {
            return (0.5 * self.mu * (t + 1.0 / j2 - 3.0), [0.5 * self.mu, -self.mu / j3], [0.0, 0.0, 3.0 * self.mu / (j2 * j2)]);
        }
        let i1 = t + 1.0 / j2;
        let lm2 = self.lock / 3.0;
        let [l, l1, l2] = self.chain(i1);
        let [rest, _, _] = self.chain(3.0);
        // A(I1) = Gc [(I1 - 3) / 6 + lm2 (L - L(3))], and I1's derivatives by J: -2 / J^3 and 6 / J^4.
        let a = self.mu * ((i1 - 3.0) / 6.0 + lm2 * (l - rest));
        let a1 = self.mu * (1.0 / 6.0 + lm2 * l1);
        let a2 = self.mu * lm2 * l2;
        let ij = -2.0 / j3;
        // B = Ge [s (1 + 1 / J) + 1 / J + J - 6].
        let s = sqrt64(t + 2.0 * j);
        let s3 = s * s * s;
        let (st, sj, stt, stj, sjj) = (0.5 / s, 1.0 / s, -0.25 / s3, -0.5 / s3, -1.0 / s3);
        let k = 1.0 + 1.0 / j;
        let e = self.entangle;
        let value = a + e * (s * k + 1.0 / j + j - 6.0);
        let first = [a1 + e * st * k, a1 * ij + e * (sj * k - s / j2 - 1.0 / j2 + 1.0)];
        let second = [
            a2 + e * stt * k,
            a2 * ij + e * (stj * k - st / j2),
            a2 * ij * ij + a1 * 6.0 / (j2 * j2) + e * (sjj * k - 2.0 * sj / j2 + 2.0 * s / j3 + 2.0 / j3),
        ];
        (value, first, second)
    }
}

/// A triangle's stretch at one of its corners: T = tr C, J, half the gradient of T, the gradient q of J, and w, with
/// which the Hessian of J at the corner is (|w|^2 I - w w^T - q q^T) / J (J = |n| and n moves by d x w when the corner
/// moves by d); None for a triangle flattened to no area.
fn corner_terms(e1: V3, e2: V3, m: [f64; 4], s: [f64; 2]) -> Option<(f64, f64, V3, V3, V3, [V3; 2])> {
    // F = [e1 e2] Dm^-1, the inverse stored row major: f0 = m00 e1 + m10 e2, f1 = m01 e1 + m11 e2.
    let f0 = [0, 1, 2].map(|k| m[0] * e1[k] + m[2] * e2[k]);
    let f1 = [0, 1, 2].map(|k| m[1] * e1[k] + m[3] * e2[k]);
    let n = cross(f0, f1);
    let j = sqrt64(dot(n, n));
    if !(j > 1e-12) {
        return None;
    }
    let u = [n[0] / j, n[1] / j, n[2] / j];
    let w = [0, 1, 2].map(|k| s[0] * f1[k] - s[1] * f0[k]);
    // dJ/dx = w x u.
    let q = cross(w, u);
    let half = [0, 1, 2].map(|k| s[0] * f0[k] + s[1] * f1[k]);
    Some((dot(f0, f0) + dot(f1, f1), j, half, q, w, [f0, f1]))
}

/// The part of a symmetric 2 x 2 matrix (xx, xy, yy) with no negative eigenvalue, as its eigenvalues and unit vectors.
fn positive_part(m: [f64; 3]) -> [(f64, [f64; 2]); 2] {
    let mean = 0.5 * (m[0] + m[2]);
    let half = 0.5 * (m[0] - m[2]);
    let r = sqrt64(half * half + m[1] * m[1]);
    // The eigenvector of mean + r, taken from the larger of its two forms so it is never 0 / 0.
    let v = if half >= 0.0 { [half + r, m[1]] } else { [m[1], r - half] };
    let n = sqrt64(v[0] * v[0] + v[1] * v[1]);
    let v = if n > 0.0 { [v[0] / n, v[1] / n] } else { [1.0, 0.0] };
    [((mean + r).max(0.0), v), ((mean - r).max(0.0), [-v[1], v[0]])]
}

/// The sheet's elastic second Piola-Kirchhoff stress in the triangle's rest frame (xx, xy, yy), per rest area:
/// S = 2 dpsi/dC = 2 psi_T I + psi_J J C^-1, since dT/dC = I and dJ/dC = J C^-1 / 2.
fn elastic_stress(law: Law, [f0, f1]: [V3; 2], j: f64) -> [f64; 3] {
    let (c00, c01, c11) = (dot(f0, f0), dot(f0, f1), dot(f1, f1));
    let (_, first, _) = law.terms(c00 + c11, j);
    let k = first[1] / j;
    [2.0 * first[0] + k * c11, -k * c01, 2.0 * first[0] + k * c00]
}

/// A viscoelastic sheet's step: the standard linear solid at finite strain of Simo ("On a fully three-dimensional
/// finite-strain viscoelastic damage model", Comput. Methods Appl. Mech. Eng. 60, 1987) and Holzapfel ("On large strain
/// viscoelasticity", Int. J. Numer. Methods Eng. 39, 1996). Beside the elastic law, whose stress S_e is the long-time
/// one, a Maxwell arm of `strength` times the law's stiffness carries an overstress Q that relaxes over `time`:
///   Q' + Q / time = strength S_e',   S = S_e + Q,
/// stepped by their recurrence Q_n+1 = b Q_n + strength a (S_e,n+1 - S_e,n), a = exp(-h / 2 time), b = a^2. The stress
/// at the step's end is then (1 + strength a) S_e,n+1 + H with H = b Q_n - strength a S_e,n known when the step starts,
/// which is the stress of the potential (1 + strength a) psi(C) + H : C / 2, so the passes still descend a potential.
#[derive(Clone, Copy)]
struct Relaxing {
    /// 1 + strength a.
    gain: f64,
    /// strength a and b.
    arm: f64,
    keep: f64,
}

impl World {
    /// A body's relaxing arm for a step of h, or None when it has none.
    fn membrane_relaxing(&self, b: usize, h: f64) -> Option<Relaxing> {
        let (strength, time) = (self.vb_vs[b] as f64, self.vb_vt[b] as f64);
        if !(strength > 0.0 && time > 0.0) {
            return None;
        }
        let a = exp(-0.5 * h / time);
        Some(Relaxing { gain: 1.0 + strength * a, arm: strength * a, keep: a * a })
    }

    /// H of triangle `t` (xx, xy, yy): b Q_n - strength a S_e,n, from the overstress and elastic stress stored for it.
    fn membrane_history(&self, t: usize, r: Relaxing) -> [f64; 3] {
        [
            r.keep * self.mt_q0[t] as f64 - r.arm * self.mt_s0[t] as f64,
            r.keep * self.mt_q1[t] as f64 - r.arm * self.mt_s1[t] as f64,
            r.keep * self.mt_q2[t] as f64 - r.arm * self.mt_s2[t] as f64,
        ]
    }

    /// Brings each relaxing triangle's overstress up to the start of this step: the elastic stress where the last step
    /// left the sheet (the previous positions) is S_e,n, and Q_n = b Q_n-1 + strength a (S_e,n - S_e,n-1).
    fn advance_membrane_history(&mut self, h: f64) {
        for b in 0..self.bodies {
            let Some(r) = self.membrane_relaxing(b, h) else { continue };
            if self.vb_count[b] == 0 || self.bsleep[b] != 0 {
                continue;
            }
            let law = self.membrane_law(b);
            let first = self.vb_first[b] as usize;
            for t in first..first + self.vb_count[b] as usize {
                if !(self.mt_area[t] > 0.0) {
                    continue;
                }
                let p = [0, 1, 2].map(|k| {
                    let i = self.vtri[3 * t + k] as usize;
                    [self.px[i] as f64, self.py[i] as f64, self.pz[i] as f64]
                });
                let m = [self.mt_a[t] as f64, self.mt_b[t] as f64, self.mt_c[t] as f64, self.mt_d[t] as f64];
                let Some((_, j, _, _, _, f)) = corner_terms(sub(p[1], p[0]), sub(p[2], p[0]), m, [0.0, 0.0]) else {
                    continue;
                };
                let stress = elastic_stress(law, f, j);
                let was = [self.mt_s0[t] as f64, self.mt_s1[t] as f64, self.mt_s2[t] as f64];
                let q = [self.mt_q0[t] as f64, self.mt_q1[t] as f64, self.mt_q2[t] as f64];
                let next = [0, 1, 2].map(|k| r.keep * q[k] + r.arm * (stress[k] - was[k]));
                self.mt_q0[t] = next[0] as f32;
                self.mt_q1[t] = next[1] as f32;
                self.mt_q2[t] = next[2] as f32;
                self.mt_s0[t] = stress[0] as f32;
                self.mt_s1[t] = stress[1] as f32;
                self.mt_s2[t] = stress[2] as f32;
            }
        }
    }

    /// The particles' lists of membrane triangle corners, rebuilt for the piece; false when no body has a membrane.
    pub(crate) fn prepare_membranes(&mut self, h: f32) -> bool {
        if !(0..self.bodies).any(|b| self.vb_mu[b] > 0.0 && self.vb_count[b] > 0) {
            return false;
        }
        self.advance_membrane_history(h as f64);
        let corners = self.vtri.len();
        self.mh_head.resize(self.particles);
        self.mh_next.resize(corners);
        for i in 0..self.particles {
            self.mh_head[i] = NONE;
        }
        for b in 0..self.bodies {
            if !(self.vb_mu[b] > 0.0) {
                continue;
            }
            let first = self.vb_first[b] as usize;
            for t in first..first + self.vb_count[b] as usize {
                for k in 0..3 {
                    let slot = 3 * t + k;
                    let i = self.vtri[slot] as usize;
                    self.mh_next[slot] = self.mh_head[i];
                    self.mh_head[i] = slot as u32;
                }
            }
        }
        // A shell imploding fast can be carried through itself by the step's own prediction, x = previous + h v, to where
        // its gas has no volume and its energy no value, and no pass could then start. Such a body starts its passes
        // from where it was instead: the passes' target is still the prediction, so its momentum is kept, and each move
        // lowers the potential, whose -nRT ln V keeps the volume positive from there (KB-SOFT-MEMBRANEIMPLODE1).
        for b in 0..self.bodies {
            if !(self.vb_mu[b] > 0.0) || self.vb_count[b] == 0 || self.vb_on[b] != 2 || self.membrane_volume(b) > 0.0 {
                continue;
            }
            let p0 = self.b_first[b] as usize;
            for i in p0..p0 + self.b_count[b] as usize {
                if self.w[i] > 0.0 {
                    self.x[i] = self.px[i];
                    self.y[i] = self.py[i];
                    self.z[i] = self.pz[i];
                }
            }
        }
        true
    }

    /// The body's sheet law (see [`Law`]): `vb_lock` 0 for neo-Hookean, else 3 lambda_max^2 of the network law.
    fn membrane_law(&self, b: usize) -> Law {
        Law { mu: self.vb_mu[b] as f64, entangle: self.vb_me[b] as f64, lock: self.vb_lock[b] as f64 }
    }

    fn membrane_position(&self, i: usize) -> V3 {
        [self.x[i] as f64, self.y[i] as f64, self.z[i] as f64]
    }

    /// The body's enclosed volume in f64, measured from its first triangle's first corner.
    pub(crate) fn membrane_volume(&self, b: usize) -> f64 {
        let first = self.vb_first[b] as usize;
        let origin = self.membrane_position(self.vtri[3 * first] as usize);
        let mut volume = 0.0;
        for t in first..first + self.vb_count[b] as usize {
            let [pa, pb, pc] = [0, 1, 2].map(|k| sub(self.membrane_position(self.vtri[3 * t + k] as usize), origin));
            volume += dot(pa, cross(pb, pc)) / 6.0;
        }
        volume
    }

    /// The potential at particle `i` moved by `delta` from `x` (membrane and gas parts, times h^2), with what the gas sees.
    #[allow(clippy::too_many_arguments)]
    fn membrane_potential(
        &self,
        i: usize,
        x: V3,
        delta: V3,
        volume: f64,
        gas: Option<(f64, f64)>,
        gv: V3,
        relaxing: Option<Relaxing>,
    ) -> f64 {
        let moved = [x[0] + delta[0], x[1] + delta[1], x[2] + delta[2]];
        let mut energy = 0.0;
        let mut slot = self.mh_head[i];
        while slot != NONE {
            let s = slot as usize;
            slot = self.mh_next[s];
            let t = s / 3;
            let k = s % 3;
            let p = [0, 1, 2].map(|c| if c == k { moved } else { self.membrane_position(self.vtri[3 * t + c] as usize) });
            let m = [self.mt_a[t] as f64, self.mt_b[t] as f64, self.mt_c[t] as f64, self.mt_d[t] as f64];
            let area = self.mt_area[t] as f64;
            if !(area > 0.0) {
                continue;
            }
            match corner_terms(sub(p[1], p[0]), sub(p[2], p[0]), m, [0.0, 0.0]) {
                Some((tr, j, _, _, _, [f0, f1])) => {
                    let stored = self.membrane_law(self.pbody[i] as usize).terms(tr, j).0;
                    energy += area
                        * match relaxing {
                            Some(r) => {
                                let hist = self.membrane_history(t, r);
                                r.gain * stored
                                    + 0.5 * (hist[0] * dot(f0, f0) + 2.0 * hist[1] * dot(f0, f1) + hist[2] * dot(f1, f1))
                            }
                            None => stored,
                        };
                }
                None => return f64::INFINITY,
            }
        }
        if let Some((nrt, ambient)) = gas {
            let v = volume + dot(gv, delta);
            if !(v > 0.0) {
                return f64::INFINITY;
            }
            energy += -nrt * ln(v) + ambient * v;
        }
        energy
    }

    /// After the passes: each membrane body's net translation is taken off (vertex_block.rs `free_translation`), so a
    /// balloon let go does not fly off on its own inner forces (KB-SOFT-MEMBRANEDRIFT1).
    pub(crate) fn solve_membrane_translation(&mut self, h: f32) {
        for b in 0..self.bodies {
            if self.vb_mu[b] > 0.0 && self.vb_count[b] > 0 {
                self.free_translation(b, h);
            }
        }
    }

    /// One pass over the particles on membranes.
    pub(crate) fn solve_membranes(&mut self, h: f32) {
        let dt = h as f64;
        let h2 = dt * dt;
        for b in 0..self.bodies {
            if !(self.vb_mu[b] > 0.0) || self.vb_count[b] == 0 || self.bsleep[b] != 0 {
                continue;
            }
            let mut volume = self.membrane_volume(b);
            let gas = if self.vb_on[b] == 2 { Some((self.vb_target[b] as f64, self.vb_ambient[b] as f64)) } else { None };
            let law = self.membrane_law(b);
            let relaxing = self.membrane_relaxing(b, dt);
            let p0 = self.b_first[b] as usize;
            for i in p0..p0 + self.b_count[b] as usize {
                if self.mh_head[i] == NONE || !(self.w[i] > 0.0) {
                    continue;
                }
                let mass = 1.0 / self.w[i] as f64;
                let x = self.membrane_position(i);
                let target = [
                    (self.px[i] + h * self.vx[i]) as f64,
                    (self.py[i] + h * self.vy[i]) as f64,
                    (self.pz[i] + h * self.vz[i]) as f64,
                ];
                let mut grad = [0, 1, 2].map(|k| mass * (x[k] - target[k]));
                // Symmetric: xx, yy, zz, xy, xz, yz.
                let mut hess = [mass, mass, mass, 0.0, 0.0, 0.0];
                let mut gv = [0.0; 3];
                let mut slot = self.mh_head[i];
                let mut flat = false;
                // The square of the shortest edge at this particle.
                let mut reach = f64::INFINITY;
                while slot != NONE {
                    let s = slot as usize;
                    slot = self.mh_next[s];
                    let t = s / 3;
                    let k = s % 3;
                    let p = [0, 1, 2].map(|c| self.membrane_position(self.vtri[3 * t + c] as usize));
                    let m = [self.mt_a[t] as f64, self.mt_b[t] as f64, self.mt_c[t] as f64, self.mt_d[t] as f64];
                    let coefficients = match k {
                        0 => [-m[0] - m[2], -m[1] - m[3]],
                        1 => [m[0], m[1]],
                        _ => [m[2], m[3]],
                    };
                    let (e1, e2) = (sub(p[1], p[0]), sub(p[2], p[0]));
                    for edge in [sub(p[(k + 1) % 3], p[k]), sub(p[(k + 2) % 3], p[k])] {
                        reach = reach.min(dot(edge, edge));
                    }
                    // The volume's gradient at this corner: the triangle's area normal over 3 (src/volume.rs).
                    let an = cross(e1, e2);
                    for a in 0..3 {
                        gv[a] += an[a] / 6.0;
                    }
                    // A torn triangle (a burst, rest area 0) holds nothing.
                    if !(self.mt_area[t] > 0.0) {
                        continue;
                    }
                    let Some((tr, j, half, q, w, [f0, f1])) = corner_terms(e1, e2, m, coefficients) else {
                        flat = true;
                        continue;
                    };
                    let mut scale = h2 * self.mt_area[t] as f64;
                    if let Some(r) = relaxing {
                        // H : C / 2 at this corner: its gradient is f0 (H s)_0 + f1 (H s)_1 and its Hessian (s^T H s) I,
                        // kept where it is positive.
                        let hist = self.membrane_history(t, r);
                        let hs = [
                            hist[0] * coefficients[0] + hist[1] * coefficients[1],
                            hist[1] * coefficients[0] + hist[2] * coefficients[1],
                        ];
                        for a in 0..3 {
                            grad[a] += scale * (hs[0] * f0[a] + hs[1] * f1[a]);
                        }
                        let curve = scale * (hs[0] * coefficients[0] + hs[1] * coefficients[1]).max(0.0);
                        hess[0] += curve;
                        hess[1] += curve;
                        hess[2] += curve;
                        scale *= r.gain;
                    }
                    let (_, first, second) = law.terms(tr, j);
                    for a in 0..3 {
                        grad[a] += scale * (2.0 * first[0] * half[a] + first[1] * q[a]);
                    }
                    // The Hessian, kept positive: T's is 2 |s|^2 I; J's, (|w|^2 I - w w^T - q q^T) / J, is positive (J is
                    // the norm of a function affine in the corner), so it is dropped where the law's slope by J is
                    // negative; and the law's own curvature by (T, J) enters by its positive part.
                    let pull = first[1].max(0.0) / j;
                    let ww = dot(w, w);
                    let iso = scale
                        * (2.0 * first[0].max(0.0) * (coefficients[0] * coefficients[0] + coefficients[1] * coefficients[1])
                            + pull * ww);
                    let mut rank = |v: V3, weight: f64| {
                        hess[0] += weight * v[0] * v[0];
                        hess[1] += weight * v[1] * v[1];
                        hess[2] += weight * v[2] * v[2];
                        hess[3] += weight * v[0] * v[1];
                        hess[4] += weight * v[0] * v[2];
                        hess[5] += weight * v[1] * v[2];
                    };
                    rank(w, -scale * pull);
                    rank(q, -scale * pull);
                    for (value, v) in positive_part(second) {
                        rank([0, 1, 2].map(|a| 2.0 * v[0] * half[a] + v[1] * q[a]), scale * value);
                    }
                    hess[0] += iso;
                    hess[1] += iso;
                    hess[2] += iso;
                }
                if flat {
                    continue;
                }
                if let Some((nrt, ambient)) = gas {
                    let pull = h2 * (ambient - nrt / volume);
                    let curve = h2 * nrt / (volume * volume);
                    for a in 0..3 {
                        grad[a] += pull * gv[a];
                    }
                    hess[0] += curve * gv[0] * gv[0];
                    hess[1] += curve * gv[1] * gv[1];
                    hess[2] += curve * gv[2] * gv[2];
                    hess[3] += curve * gv[0] * gv[1];
                    hess[4] += curve * gv[0] * gv[2];
                    hess[5] += curve * gv[1] * gv[2];
                }
                let mut step = crate::vertex_block::solve(hess, grad).map(|v| -v);
                if !step.iter().all(|v| v.is_finite()) || dot(step, step) == 0.0 {
                    continue;
                }
                // One pass moves a particle at most half its shortest edge. The gas pushes every particle with its whole
                // pressure, and a particle solved alone against a fill far above what the sheet holds would otherwise
                // leap out through its neighbours as a spike, leaving a tangle whose signed volume means nothing
                // (KB-SOFT-MEMBRANESPIKE1). A shorter step along the same descent direction is still cut back until the
                // potential falls.
                let long = dot(step, step);
                if long > 0.25 * reach {
                    let scale = sqrt64(0.25 * reach / long);
                    step = step.map(|v| v * scale);
                }
                let inertia = |d: V3| {
                    let r = [x[0] + d[0] - target[0], x[1] + d[1] - target[1], x[2] + d[2] - target[2]];
                    0.5 * mass * dot(r, r)
                };
                let initial = inertia([0.0; 3]) + h2 * self.membrane_potential(i, x, [0.0; 3], volume, gas, gv, relaxing);
                let mut accepted = false;
                for _ in 0..24 {
                    let next = inertia(step) + h2 * self.membrane_potential(i, x, step, volume, gas, gv, relaxing);
                    if next.is_finite() && next < initial {
                        accepted = true;
                        break;
                    }
                    step = step.map(|v| v * 0.5);
                }
                if !accepted {
                    continue;
                }
                volume += dot(gv, step);
                self.x[i] = (x[0] + step[0]) as f32;
                self.y[i] = (x[1] + step[1]) as f32;
                self.z[i] = (x[2] + step[2]) as f32;
            }
        }
    }
}
