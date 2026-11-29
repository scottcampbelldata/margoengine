// Cloth caught between two bodies (KB-SOFT-PINCH1). Every contact keeps a sheet's whole thickness off its body; two bodies
// closer than twice that leave no place that meets both, and every stage that meets contacts then threw the cloth across the
// overlap or walked it up the wedge between round bodies, a move that became speed (10 m/s within two steps, NaN at 1.4 m/s).
// A real fabric is compressed there: its thickness gives way to the gap that is left. Bridson, Fedkiw and Anderson 2002
// ("Robust treatment of collisions, contact and friction for cloth animation", SIGGRAPH) hold a thickness as a proximity that
// repulsions approach at a bounded rate, not a place the solve must reach at once; Baraff, Witkin and Kass 2003 ("Untangling
// cloth", SIGGRAPH) on cloth pinched by solids that no collision response can resolve; Li et al. 2021 ("Codimensional
// incremental potential contact", SIGGRAPH) take a thickness as an offset of the barrier that the input must leave room for.
//
// So, once a piece, before any solve: for every two contacts of one particle with different bodies whose normals face each other
// (`n_a . n_b < 0`), the room across them is the sum of the two gaps from the particle's centre, `g_a + g_b`, and the share of
// the thickness that does not fit, `(2 r - g_a - g_b) / 2`, is taken off each contact's thickness for the piece (`ks`). Two
// exactly opposed bodies so leave the particle half the gap each side, which it has where it stands, and no stage asks it to
// move; two bodies that overlap each other leave it the middle of the overlap (a negative thickness), the one place that is
// as far into one as into the other. Where the normals meet at an angle the cloth may also slide out of the wedge, so only the
// part `-n_a . n_b / FACING` of the shortfall gives way (all of it from 120 degrees apart), and two contacts at a right angle or
// less (a corner) keep their whole thickness. A face contact (face.rs) facing a contact of one of its corners with another body,
// or with a corner that gave way against its own body, is in the pinch too; a triangle against a round body is nearer it than
// its corners are (the sagitta of the body's curve over the triangle), so its share of the gap and its corners' cannot both be
// met, and a face that gives way leaves the sheet to its corners' contacts for the piece. Measured at the piece's end, where
// the solves meet every contact, from where the particles stand after gravity: the bodies' motion over the piece is in the gaps.
//
// After the piece the contacts that gave way are made inelastic together (`pinch_velocities`), so the particle leaves at the
// speed of the middle of its gap.
use crate::World;
use crate::world::{NONE, SLOTS};

/// Normals this far apart (`-n_a . n_b`, 120 degrees) give way by the whole shortfall; closer to a right angle, by that part.
const FACING: f32 = 0.5;

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// How much of two facing contacts' thicknesses `ra` and `rb` does not fit in their gaps `ga` and `gb`: each side's share.
fn give(na: [f32; 3], nb: [f32; 3], ra: f32, rb: f32, ga: f32, gb: f32) -> f32 {
    let facing = -dot(na, nb);
    let short = 0.5 * (ra + rb - ga - gb);
    if !(facing > 0.0) || !(short > 0.0) {
        return 0.0;
    }
    short * (facing / FACING).min(1.0)
}

impl World {
    /// A particle's thickness against its contact of slot `k` this piece.
    pub(crate) fn room(&self, i: usize, k: usize) -> f32 {
        self.radius[i] - self.ks[k]
    }

    /// A face contact's thickness this piece.
    pub(crate) fn face_room(&self, f: usize) -> f32 {
        self.fc_r[f] - self.fc_s[f]
    }

    /// The body, normal and gap of slot `k`'s contact at the piece's end, or None for a slot no solve pushes on.
    fn slot_at(&self, i: usize, k: usize, h: f32, tau: f32) -> Option<(usize, [f32; 3], f32)> {
        let c = self.kc[k];
        if c == NONE {
            return None;
        }
        let c = (c - 1) as usize;
        if self.linked_to(i, c) || self.dom[c] > 0.0 {
            return None;
        }
        let (carried, spin, dm, turn) = self.pose(c, h);
        let (n, _, gap) = self.meet(k, c, tau, carried, spin, dm, turn, [self.x[i], self.y[i], self.z[i]]);
        gap.is_finite().then_some((c, n, gap))
    }

    /// Each contact's give for this piece (see the header).
    pub(crate) fn pinch(&mut self, h: f32) {
        let tau = h * (self.pieces + 1) as f32;
        let slots = self.particles * SLOTS;
        if self.ks.len() < slots {
            self.ks.resize(slots);
        }
        if self.fc_s.len() < self.faces {
            self.fc_s.resize(self.faces);
        }
        for k in 0..slots {
            self.ks[k] = 0.0;
        }
        for f in 0..self.faces {
            self.fc_s[f] = 0.0;
        }
        for i in 0..self.particles {
            if self.w[i] <= 0.0 {
                continue;
            }
            let r = self.radius[i];
            let mut met = [None; SLOTS];
            for (s, m) in met.iter_mut().enumerate() {
                *m = self.slot_at(i, i * SLOTS + s, h, tau);
            }
            for a in 0..SLOTS {
                let Some((ca, na, ga)) = met[a] else { continue };
                for b in a + 1..SLOTS {
                    let Some((cb, nb, gb)) = met[b] else { continue };
                    if ca == cb {
                        continue;
                    }
                    let g = give(na, nb, r, r, ga, gb);
                    let (ka, kb) = (i * SLOTS + a, i * SLOTS + b);
                    self.ks[ka] = self.ks[ka].max(g);
                    self.ks[kb] = self.ks[kb].max(g);
                }
            }
        }
        for f in 0..self.faces {
            if self.fc_row[f] == NONE {
                continue;
            }
            let c = (self.fc_row[f] - 1) as usize;
            if self.dom[c] > 0.0 {
                continue;
            }
            let (carried, spin, dm, turn) = self.pose(c, h);
            // Against the triangle's whole plane: a body beside the triangle now may be over it by the next pass.
            let Some((corners, _, n, _, gap, _)) = self.face_meet_plane(f, c, tau, carried, spin, dm, turn) else { continue };
            let rf = self.fc_r[f];
            let mut fs = 0.0f32;
            for &i in corners.iter() {
                if self.w[i] <= 0.0 {
                    continue;
                }
                let r = self.radius[i];
                for s in 0..SLOTS {
                    let k = i * SLOTS + s;
                    let Some((ck, nk, gk)) = self.slot_at(i, k, h, tau) else { continue };
                    if ck == c {
                        // The corner's own contact with the face's body: the face keeps no more than the corner does.
                        fs = fs.max(self.ks[k]);
                        continue;
                    }
                    let g = give(n, nk, rf, r, gap, gk);
                    fs = fs.max(g);
                    self.ks[k] = self.ks[k].max(g);
                }
            }
            // A triangle against a round body is nearer it than its corners are (the sagitta of the body's curve over the
            // triangle), so in a pinch its share of the gap and its corners' cannot both be met: a face that gives way leaves the
            // sheet to its corners' contacts for the piece.
            self.fc_s[f] = if fs > 0.0 { f32::INFINITY } else { 0.0 };
        }
    }

    /// After a piece, the contacts that gave way (`ks`, `fc_s` above zero) are made inelastic together. One at a time, each set
    /// its particle's speed along its normal to its own body's, so a particle between two bodies that close on it left the
    /// piece at the speed of whichever came last, toward the other, and crossed the gap within the next piece. Solved
    /// together (Jacobi, each particle's change the mean of its contacts' changes: Macklin, Mueller, Chentanez and Kim 2014,
    /// "Unified particle physics for real-time applications", section 4.2), a particle between two bodies takes the mean of
    /// their speeds across it, the speed of the middle of the gap it is held in; each body takes the share of the impulse the
    /// particle took, so momentum is kept.
    pub(crate) fn pinch_velocities(&mut self) {
        let tau = self.tau_end;
        let np = self.particles;
        if self.pdv.len() < 4 * np {
            self.pdv.resize(4 * np);
        }
        for j in 0..4 * np {
            self.pdv[j] = 0.0;
        }
        // How many contacts that gave way meet each particle.
        for i in 0..np {
            for s in 0..SLOTS {
                let k = i * SLOTS + s;
                if self.ks[k] > 0.0 && self.slot_velocity_row(i, k, tau).is_some() {
                    self.pdv[4 * i + 3] += 1.0;
                }
            }
        }
        for f in 0..self.faces {
            if self.fc_s[f] > 0.0 {
                if let Some((_, corners, ..)) = self.face_velocity_row(f, tau) {
                    for i in corners {
                        self.pdv[4 * i + 3] += 1.0;
                    }
                }
            }
        }
        for i in 0..np {
            for s in 0..SLOTS {
                let k = i * SLOTS + s;
                if !(self.ks[k] > 0.0) {
                    continue;
                }
                let Some((c, n, q, vb, wp, denominator)) = self.slot_velocity_row(i, k, tau) else { continue };
                let vn = (self.vx[i] - vb[0]) * n[0] + (self.vy[i] - vb[1]) * n[1] + (self.vz[i] - vb[2]) * n[2];
                let jn = vn / denominator / self.pdv[4 * i + 3];
                let j = [n[0] * jn, n[1] * jn, n[2] * jn];
                for a in 0..3 {
                    self.pdv[4 * i + a] -= wp * j[a];
                }
                self.velocity_impulse(c, j, q);
            }
        }
        for f in 0..self.faces {
            if !(self.fc_s[f] > 0.0) {
                continue;
            }
            let Some((c, corners, weights, n, q, vb, wt, wb)) = self.face_velocity_row(f, tau) else { continue };
            let mut v = [0.0f32; 3];
            let mut most = 1.0f32;
            for k in 0..3 {
                let i = corners[k];
                v[0] += weights[k] * self.vx[i];
                v[1] += weights[k] * self.vy[i];
                v[2] += weights[k] * self.vz[i];
                most = most.max(self.pdv[4 * i + 3]);
            }
            let vn = (v[0] - vb[0]) * n[0] + (v[1] - vb[1]) * n[1] + (v[2] - vb[2]) * n[2];
            let jn = vn / (wt + wb) / most;
            let j = [n[0] * jn, n[1] * jn, n[2] * jn];
            for k in 0..3 {
                let s = weights[k] * self.w[corners[k]];
                for a in 0..3 {
                    self.pdv[4 * corners[k] + a] -= s * j[a];
                }
            }
            self.velocity_impulse(c, j, q);
        }
        for i in 0..np {
            self.vx[i] += self.pdv[4 * i];
            self.vy[i] += self.pdv[4 * i + 1];
            self.vz[i] += self.pdv[4 * i + 2];
        }
    }

    /// The velocity row of slot `k` of particle `i` after a piece, if the piece pushed on it and it still touches: its body, the
    /// normal, the point of the body, the surface's velocity there, the particle's inverse mass for it and the row's inverse mass.
    #[allow(clippy::type_complexity)]
    pub(crate) fn slot_velocity_row(&self, i: usize, k: usize, tau: f32) -> Option<(usize, [f32; 3], [f32; 3], [f32; 3], f32, f32)> {
        if self.w[i] <= 0.0 || self.kc[k] == NONE || self.kj[k] <= 0.0 {
            return None;
        }
        let c = (self.kc[k] - 1) as usize;
        if self.linked_to(i, c) {
            return None;
        }
        // A body the soft body dominates meets particles that do not give way: for it the particle has no inverse mass.
        let wp = if self.dom[c] > 0.0 { 0.0 } else { self.w[i] };
        let carried = [self.mx[c], self.my[c], self.mz[c]];
        let spin = [self.sqx[c], self.sqy[c], self.sqz[c], self.sqw[c]];
        let (n, q, gap) = self.meet(k, c, tau, carried, spin, [0.0; 3], [0.0, 0.0, 0.0, 1.0], [self.x[i], self.y[i], self.z[i]]);
        if gap - self.room(i, k) > 0.002 {
            return None;
        }
        // The body's velocity at the contact, and what the surface does besides (a deforming mesh).
        let vb = self.surface_velocity(c, q, [self.kpx[k], self.kpy[k], self.kpz[k]], [self.kvx[k], self.kvy[k], self.kvz[k]]);
        let a = [q[1] * n[2] - q[2] * n[1], q[2] * n[0] - q[0] * n[2], q[0] * n[1] - q[1] * n[0]];
        let (ix, iy, iz) = self.inverse_inertia(c, a[0], a[1], a[2]);
        let denominator = wp + self.wm[c] + a[0] * ix + a[1] * iy + a[2] * iz;
        (denominator > 0.0).then_some((c, n, q, vb, wp, denominator))
    }

    /// The velocity row of face contact `f` after a piece, as `slot_velocity_row`: its body, corners and weights, the normal,
    /// the point of the body, the surface's velocity there, and the triangle's and the body's inverse masses along the normal.
    #[allow(clippy::type_complexity)]
    pub(crate) fn face_velocity_row(&self, f: usize, tau: f32) -> Option<(usize, [usize; 3], [f32; 3], [f32; 3], [f32; 3], [f32; 3], f32, f32)> {
        if self.fc_row[f] == NONE || self.fc_j[f] <= 0.0 {
            return None;
        }
        let c = (self.fc_row[f] - 1) as usize;
        let carried = [self.mx[c], self.my[c], self.mz[c]];
        let found = [self.fc_px[f], self.fc_py[f], self.fc_pz[f]];
        let sv = [self.fc_vx[f], self.fc_vy[f], self.fc_vz[f]];
        let spin = [self.sqx[c], self.sqy[c], self.sqz[c], self.sqw[c]];
        let (corners, weights, n, q, gap) = self.face_meet(f, c, tau, carried, spin, [0.0; 3], [0.0, 0.0, 0.0, 1.0])?;
        if corners.iter().any(|&k| self.linked_to(k, c)) || gap - self.face_room(f) > 0.002 {
            return None;
        }
        let vb = self.surface_velocity(c, q, found, sv);
        let wt = self.face_inverse_mass(c, corners, weights);
        let wb = self.body_inverse_mass(c, q, n);
        (wt + wb > 0.0).then_some((c, corners, weights, n, q, vb, wt, wb))
    }

    /// Gives body row `c` the velocity-level impulse `j` at its point `q` (from its centre of mass), the reaction of a contact's.
    pub(crate) fn velocity_impulse(&mut self, c: usize, j: [f32; 3], q: [f32; 3]) {
        self.jx[c] += j[0];
        self.jy[c] += j[1];
        self.jz[c] += j[2];
        let moment = [q[1] * j[2] - q[2] * j[1], q[2] * j[0] - q[0] * j[2], q[0] * j[1] - q[1] * j[0]];
        self.kx[c] += moment[0];
        self.ky[c] += moment[1];
        self.kz[c] += moment[2];
        if self.wm[c] > 0.0 {
            self.lvx[c] += j[0] * self.wm[c];
            self.lvy[c] += j[1] * self.wm[c];
            self.lvz[c] += j[2] * self.wm[c];
            let (wx, wy, wz) = self.inverse_inertia(c, moment[0], moment[1], moment[2]);
            self.avx[c] += wx;
            self.avy[c] += wy;
            self.avz[c] += wz;
        }
    }
}
