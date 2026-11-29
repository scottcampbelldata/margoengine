// The frame a free soft body is solved in through a step (KB-SOFT-F32MOMENTUM1): its origin at the body's centre of mass and
// moving with it, the origin and the frame's velocity in f64, the particles' positions and velocities in f32 relative to it.
//
// Held as absolute float32, a moving body lost momentum to rounding. A piece moved every particle by its velocity times the
// piece, and a position keeps that move only to its own last place: the particles of one binade all had the same move rounded
// the same way, piece after piece, so the body's parts moved at slightly different speeds; a damped edge then read the
// difference from the rounded positions as a speed of stretch and issued corrections far below a last place, kept on a
// particle in a finer binade and dropped on one in a coarser, and reissued them pass after pass, so the loss ran one way while
// the body moved (8e-4 of an impulse in 2 s at the origin, 2.5e-3 at 100 m, where a piece's move is 30 last places). The
// velocity a piece reads from its move, (x - px) / h, took all of it in.
//
// In the frame a body's uniform motion is not in its particles' positions at all: the frame carries it, in f64, and the
// particles move only by their motion relative to the body, which is zero for a body that only translates. So the edges' and
// cells' damping, and the velocity each piece reads from its move, read the body's own motion, not the rounding of its
// travel: the frame is where the velocity of the body's centre is kept, and the damping terms see the velocities about it.
// The positions are small, as fine as a body at the origin's wherever the body is. Uniform accelerations go to the frame too
// (gravity, and the mean of the accelerations put on the particles, a force on the whole body), so a pushed or falling body
// keeps its particles still in the frame; what differs from particle to particle (a force at a point, the water's pressure,
// the solves) stays with the particles. Momentum is then kept to the frame's f64 sums and one rounding of each particle's
// velocity a step.
//
// This is the floating origin of large virtual worlds (Thorne 2005) taken to one body and its velocity: a body's dynamics
// solved in a reference frame at its centre of mass translating with it (Goldstein, Poole and Safko 2002, section 1.2 and
// chapter 4, a Galilean frame in which the internal forces and the equations of relative motion are unchanged), because the
// rounding of a sum is relative to its size (Goldberg 1991; Higham 2002, chapter 2).
//
// Only a body nothing outside it holds takes a frame: one that meets a surface or another soft body in this step (contact
// planes, face contacts, cloth contacts), hangs from a pin, a target, a rigid body, a tether or a skin, shares an edge with
// another body, or sleeps, stays in the world's frame, so every solve that meets the world reads the world's positions as
// before. The host and the GPU see the world's positions and velocities between steps: `enter_frames` at the start of the
// step and `leave_frames` at its end.
use crate::world::{NONE, SLOTS, TARGETED, World};

/// A body's frame for a step.
#[derive(Clone, Copy, Default)]
pub struct Frame {
    /// The body is solved in it this step.
    pub on: bool,
    /// Its origin in the world, in metres, carried through the step at `v`.
    pub o: [f64; 3],
    /// Its velocity in metres a second, which takes gravity and `a` each piece.
    pub v: [f64; 3],
    /// The mean of the accelerations put on the body's particles (`ax`, weighted by mass): the part of them the frame takes.
    pub a: [f64; 3],
    /// The body's mass, the weight of those means.
    pub m: f64,
    /// Scratch of a piece, mass-weighted sums of the particles' velocities in the frame: as predicted, before the solves
    /// (`p`); as moved, the piece's moves over its length (`s`); and as they end it (`u`).
    pub p: [f64; 3],
    pub s: [f64; 3],
    pub u: [f64; 3],
}

impl World {
    /// The acceleration particle `i` takes in a piece, gravity included, in the frame it is solved in.
    #[inline]
    pub(crate) fn piece_accel(&self, i: usize, gravity: [f32; 3]) -> [f32; 3] {
        let b = self.pbody[i] as usize;
        let f = &self.frame[b];
        if f.on {
            [(self.ax[i] as f64 - f.a[0]) as f32, (self.ay[i] as f64 - f.a[1]) as f32, (self.az[i] as f64 - f.a[2]) as f32]
        } else {
            let scale = self.gravity_scale[b];
            [gravity[0] * scale + self.ax[i], gravity[1] * scale + self.ay[i], gravity[2] * scale + self.az[i]]
        }
    }

    /// Gravity in the frame particle `i` is solved in: none in a body's own frame, which takes it.
    #[inline]
    pub(crate) fn piece_gravity(&self, i: usize, gravity: [f32; 3]) -> [f32; 3] {
        let b = self.pbody[i] as usize;
        if self.frame[b].on {
            [0.0; 3]
        } else {
            let scale = self.gravity_scale[b];
            [gravity[0] * scale, gravity[1] * scale, gravity[2] * scale]
        }
    }

    fn frame_off(&mut self, i: usize) {
        let b = self.pbody[i] as usize;
        if b < self.bodies {
            self.frame[b].on = false;
        }
    }

    /// Puts every free body in its own frame for the step (see the head of this file).
    pub(crate) fn enter_frames(&mut self) {
        for b in 0..self.bodies {
            self.frame[b] = Frame { on: self.bsleep[b] == 0, ..Frame::default() };
        }
        for i in 0..self.particles {
            let held = !(self.w[i] > 0.0)
                || self.pflags[i] & TARGETED != 0
                || (0..SLOTS).any(|s| self.kc[i * SLOTS + s] != NONE);
            if held {
                self.frame_off(i);
            }
        }
        for e in 0..self.edges {
            if self.pbody[self.ea[e] as usize] != self.pbody[self.eb[e] as usize] {
                self.frame_off(self.ea[e] as usize);
                self.frame_off(self.eb[e] as usize);
            }
        }
        for f in 0..self.faces {
            if self.fc_row[f] != NONE {
                for i in [self.fc_a[f], self.fc_b[f], self.fc_c[f]] {
                    self.frame_off(i as usize);
                }
            }
        }
        for k in 0..self.attachments {
            self.frame_off(self.at_p[k] as usize);
        }
        for t in 0..self.tethers {
            self.frame_off(self.tt_p[t] as usize);
            self.frame_off(self.tt_a[t] as usize);
        }
        for s in 0..self.skins {
            self.frame_off(self.sk_p[s] as usize);
        }
        for &i in crate::collide::colliding() {
            self.frame_off(i as usize);
        }
        // The frame of each body: its centre of mass, the velocity of that centre and the mean acceleration put on it.
        for i in 0..self.particles {
            let b = self.pbody[i] as usize;
            if !self.frame[b].on {
                continue;
            }
            let m = 1.0 / self.w[i] as f64;
            let f = &mut self.frame[b];
            for (k, (x, v, a)) in [(self.x[i], self.vx[i], self.ax[i]), (self.y[i], self.vy[i], self.ay[i]), (self.z[i], self.vz[i], self.az[i])]
                .into_iter()
                .enumerate()
            {
                f.o[k] += m * x as f64;
                f.v[k] += m * v as f64;
                f.a[k] += m * a as f64;
            }
            f.m += m;
        }
        for b in 0..self.bodies {
            let f = &mut self.frame[b];
            if !f.on {
                continue;
            }
            if !(f.m > 0.0) {
                f.on = false;
                continue;
            }
            for k in 0..3 {
                f.o[k] /= f.m;
                f.v[k] /= f.m;
                f.a[k] /= f.m;
            }
        }
        self.framed = (0..self.bodies).any(|b| self.frame[b].on);
        if !self.framed {
            return;
        }
        for i in 0..self.particles {
            let f = self.frame[self.pbody[i] as usize];
            if !f.on {
                continue;
            }
            self.x[i] = (self.x[i] as f64 - f.o[0]) as f32;
            self.y[i] = (self.y[i] as f64 - f.o[1]) as f32;
            self.z[i] = (self.z[i] as f64 - f.o[2]) as f32;
            self.shift_velocities(i, [-f.v[0], -f.v[1], -f.v[2]]);
        }
    }

    /// Adds `by` to particle `i`'s velocity and to the velocities the first guesses keep from its last piece.
    fn shift_velocities(&mut self, i: usize, by: [f64; 3]) {
        for (v, k) in [(&mut self.vx, 0), (&mut self.vy, 1), (&mut self.vz, 2), (&mut self.vbx, 0), (&mut self.vby, 1), (&mut self.vbz, 2), (&mut self.cbx, 0), (&mut self.cby, 1), (&mut self.cbz, 2)] {
            v[i] = (v[i] as f64 + by[k]) as f32;
        }
    }

    /// The frames take a piece's gravity and mean acceleration and move on through it, as the particles do (semi-implicit
    /// Euler, `pre_head`).
    pub(crate) fn advance_frames(&mut self, h: f32, gravity: [f32; 3]) {
        if !self.framed {
            return;
        }
        let h = h as f64;
        for b in 0..self.bodies {
            let scale = self.gravity_scale[b] as f64;
            let f = &mut self.frame[b];
            if !f.on {
                continue;
            }
            for k in 0..3 {
                f.v[k] += h * (gravity[k] as f64 * scale + f.a[k]);
                f.o[k] += h * f.v[k];
            }
        }
    }

    /// The momentum each body in a frame has before the piece's solves, its particles' velocities predicted (`pre_head`).
    pub(crate) fn predict_frames(&mut self) {
        if !self.framed {
            return;
        }
        for b in 0..self.bodies {
            self.frame[b].p = [0.0; 3];
        }
        for i in 0..self.particles {
            let b = self.pbody[i] as usize;
            if !self.frame[b].on {
                continue;
            }
            let m = 1.0 / self.w[i] as f64;
            let f = &mut self.frame[b];
            f.p[0] += m * self.vx[i] as f64;
            f.p[1] += m * self.vy[i] as f64;
            f.p[2] += m * self.vz[i] as f64;
        }
    }

    /// After a piece's solves and velocities: a body in a frame has only its own forces between its particles, and every one
    /// of them moves its particles by equal and opposite momenta, so its momentum leaves the piece as it was predicted, only
    /// damped by the body's linear damping. The particles' moves and velocities are float32 and hold that to their rounding;
    /// the frame takes back what rounding put in their mean, in f64: its velocity, so the body's momentum is the predicted one,
    /// and its origin, so the centre of mass has moved by the predicted velocity over the piece. Each particle keeps its own
    /// move and velocity relative to the others. This is the projection of a step onto the linear invariant its integrator
    /// keeps in exact arithmetic (Hairer, Lubich and Wanner 2006, section IV.4); `free_translation` makes the same projection
    /// of the vertex-block sweep's inertia, in the positions.
    pub(crate) fn settle_frames(&mut self, h: f32) {
        if !self.framed {
            return;
        }
        for b in 0..self.bodies {
            let f = &mut self.frame[b];
            f.s = [0.0; 3];
            f.u = [0.0; 3];
        }
        let inv = 1.0 / h as f64;
        for i in 0..self.particles {
            let b = self.pbody[i] as usize;
            if !self.frame[b].on {
                continue;
            }
            let m = 1.0 / self.w[i] as f64;
            let moved = [self.x[i] as f64 - self.px[i] as f64, self.y[i] as f64 - self.py[i] as f64, self.z[i] as f64 - self.pz[i] as f64];
            let v = [self.vx[i], self.vy[i], self.vz[i]];
            let f = &mut self.frame[b];
            for k in 0..3 {
                f.s[k] += m * moved[k] * inv;
                f.u[k] += m * v[k] as f64;
            }
        }
        for b in 0..self.bodies {
            let damp = 1.0 / (1.0 + h as f64 * self.linear_damping[b] as f64);
            let f = &mut self.frame[b];
            if !f.on {
                continue;
            }
            for k in 0..3 {
                let (predicted, moved, ended) = (f.p[k] / f.m, f.s[k] / f.m, f.u[k] / f.m);
                f.v[k] = damp * (f.v[k] + predicted) - ended;
                f.o[k] -= h as f64 * (moved - predicted);
            }
        }
    }

    /// Gives every body in a frame its world positions and velocities again.
    pub(crate) fn leave_frames(&mut self) {
        if !self.framed {
            return;
        }
        self.framed = false;
        for i in 0..self.particles {
            let f = self.frame[self.pbody[i] as usize];
            if !f.on {
                continue;
            }
            self.x[i] = (f.o[0] + self.x[i] as f64) as f32;
            self.y[i] = (f.o[1] + self.y[i] as f64) as f32;
            self.z[i] = (f.o[2] + self.z[i] as f64) as f32;
            self.shift_velocities(i, f.v);
        }
        for b in 0..self.bodies {
            self.frame[b].on = false;
        }
    }
}
