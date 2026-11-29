// Chen, Liu, Yang and Yuksel, "Vertex Block Descent" (2024), with the log-free stable Neo-Hookean energy shown in
// Smith, de Goes and Kim (2018), Eq. 13. A tetrahedron's F changes by a rank-one matrix in one vertex, so J is affine
// and the three-DOF energy is quadratic there. Its exact SPD Hessian is a scalar identity plus determinant outer products.
use crate::World;
use crate::col::Col;
use crate::fem::{NONE, TORN_TET, VERTEX_BLOCK_TET};
use crate::orthotropic::orthotropic_split;
use crate::rubber::{self, COMPONENTS, RubberLaw};
use margoengine_physics_kernel_common::pinned::{exp, ln};

pub(crate) type Vec3 = [f64; 3];
pub(crate) type Columns = [Vec3; 3];

fn active_vertex_block(flag: u32) -> bool {
    flag & (TORN_TET | VERTEX_BLOCK_TET) == VERTEX_BLOCK_TET
}

pub(crate) struct VertexBlock {
    pub head: Col<u32>,
    pub next: Col<u32>,
    /// A body's gas chamber's volume as the sweep goes (`vb_on` 3), kept in f64: one particle's move changes it by less
    /// than a float32 of it holds.
    pub gas_volume: Col<f64>,
    /// Each particle's share of its bulk-at-the-particles cells (`nodal_cell`): a quarter of each one's rest volume, its
    /// volume now (kept up to date as the sweep moves the particles) and at the piece's start, and of each one's
    /// lambda times rest volume and damping times that (`measure_nodal_volumes`).
    pub nodal_rest: Col<f64>,
    pub nodal_now: Col<f64>,
    pub nodal_prior: Col<f64>,
    pub nodal_bulk: Col<f64>,
    pub nodal_damped: Col<f64>,
    /// A particle's gradient of its share of volume by the particle the sweep moves, and the sweep's mark on it.
    pub nodal_slope: Col<f64>,
    pub nodal_mark: Col<u32>,
    /// 1 for a cell whose bulk is held at its particles, 0 for one that holds its own.
    pub nodal_cell: Col<u8>,
    /// Some cell holds its bulk at its particles.
    pub nodal_any: bool,
    /// Each cell's relaxing arm for the piece, `cell_history`'s sum of strengths and H, worked out once when the arm
    /// advances: the sweep and its line search read it at every visit of a corner, where each term's exponential cost more
    /// than the rest of the visit (one a term a piece now, against one a term a visit). NaN first for a cell with no arm.
    pub arm: Col<[f64; 7]>,
    /// The first guess of each particle, and each body's incremental potential at the safeguard's start candidates and
    /// the share it starts at (`safeguard_vertex_blocks`).
    pub guess: Col<[f32; 3]>,
    pub phi: Col<f64>,
}

impl VertexBlock {
    pub const fn new() -> Self {
        Self {
            head: Col::new(),
            next: Col::new(),
            gas_volume: Col::new(),
            nodal_rest: Col::new(),
            nodal_now: Col::new(),
            nodal_prior: Col::new(),
            nodal_bulk: Col::new(),
            nodal_damped: Col::new(),
            nodal_slope: Col::new(),
            nodal_mark: Col::new(),
            nodal_cell: Col::new(),
            nodal_any: false,
            arm: Col::new(),
            guess: Col::new(),
            phi: Col::new(),
        }
    }
}

/// `vb_on` of a body of vertex-block cells that holds gas in the cavity its `vtri` triangles wall.
pub(crate) const CELL_GAS: u32 = 3;

pub(crate) fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(crate) fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub(crate) fn transform(f: Columns, g: Vec3) -> Vec3 {
    [0, 1, 2].map(|i| f[0][i] * g[0] + f[1][i] * g[1] + f[2][i] * g[2])
}

/// Nearest unit-length image of a rest-space fiber. At complete collapse all unit targets are tied.
pub(crate) fn fiber_target(image: Vec3, axis: Vec3) -> Vec3 {
    let length = crate::math::sqrt64(dot(image, image));
    if length == 0.0 { axis } else { image.map(|component| component / length) }
}

/// Below this J the arm's isochoric frame stops following the volume (J^-2/3 is held at its value here), so the arm of a
/// crushed or inverted cell stays finite and continuous and the line search can bring the cell back through it.
const ARM_FLOOR: f64 = 0.1;
/// How many Prony terms a relaxing cell may hold beyond its first (`fem.prony`): sixteen in all, a term a decade.
pub const PRONY_EXTRA: usize = 15;

/// A Prony term's strength a and its decay b for a step of h (`cell_relaxing`), or None for no term.
fn prony_term(strength: f64, time: f64, h: f64) -> Option<[f64; 2]> {
    if !(strength > 0.0 && time > 0.0) {
        return None;
    }
    let a = exp(-0.5 * h / time);
    Some([strength * a, a * a])
}

/// J^-2/3 (held below `ARM_FLOOR`), the scale from C to the isochoric C~, with I1~ and I2~.
fn isochoric(f: Columns, cof: Columns) -> (f64, f64, f64) {
    let j = dot(f[0], cof[0]);
    let scale = exp(-2.0 / 3.0 * ln(if j > ARM_FLOOR { j } else { ARM_FLOOR }));
    let i1 = f.iter().map(|&axis| dot(axis, axis)).sum::<f64>();
    let i2 = cof.iter().map(|&axis| dot(axis, axis)).sum::<f64>();
    (scale, scale * i1, scale * scale * i2)
}

/// H : C / 2 for H in (xx, yy, zz, xy, xz, yz).
fn half_work(f: Columns, h: [f64; 6]) -> f64 {
    COMPONENTS.into_iter().enumerate().map(|(k, (a, c))| if a == c { 0.5 } else { 1.0 } * h[k] * dot(f[a], f[c])).sum()
}

/// A symmetric LDL^T solve. Block inertia and shear are strictly positive for every moving vertex.
/// pull . d + d^T B d / 2, B the symmetric block (xx, yy, zz, xy, xz, yz): the change of a quadratic energy over a move d.
pub(crate) fn quadratic(pull: Vec3, [xx, yy, zz, xy, xz, yz]: [f64; 6], d: Vec3) -> f64 {
    let along = [xx * d[0] + xy * d[1] + xz * d[2], xy * d[0] + yy * d[1] + yz * d[2], xz * d[0] + yz * d[1] + zz * d[2]];
    dot(pull, d) + 0.5 * dot(d, along)
}

pub(crate) fn solve([xx, yy, zz, xy, xz, yz]: [f64; 6], b: Vec3) -> Vec3 {
    let yx = xy / xx;
    let zx = xz / xx;
    let dyy = yy - yx * xy;
    let zy = (yz - zx * xy) / dyy;
    let dzz = zz - zx * xz - zy * zy * dyy;
    let sy = b[1] - yx * b[0];
    let z = (b[2] - zx * b[0] - zy * sy) / dzz;
    let y = sy / dyy - zy * z;
    [b[0] / xx - yx * y - zx * z, y, z]
}

impl World {
    pub fn set_fiber(&mut self, first: usize, count: usize, fiber: [f32; 4]) {
        if count == 0 || (fiber[3] == 0.0 && self.fem.fiber.is_empty()) {
            return;
        }
        self.fem.fiber.resize(self.fem.count.max(first + count));
        self.fem.fiber[first..first + count].fill(fiber);
    }

    pub(crate) fn fiber(&self, t: usize) -> (Vec3, f64) {
        let Some([x, y, z, modulus]) = self.fem.fiber.get(t).copied() else { return ([0.0; 3], 0.0) };
        ([x as f64, y as f64, z as f64], modulus as f64)
    }
    pub fn set_prony(&mut self, cell: usize, term: usize, strength: f32, time: f32) {
        if term == 0 || term > PRONY_EXTRA || (strength == 0.0 && self.fem.prony.is_empty()) {
            return;
        }
        self.fem.prony.resize(PRONY_EXTRA * self.fem.count.max(cell + 1));
        let row = &mut self.fem.prony[cell * PRONY_EXTRA + term - 1];
        row[0] = strength;
        row[1] = time;
    }

    /// A cell's further Prony terms (`fem.prony`), up to the first of strength 0.
    fn prony_rows(&self, t: usize) -> &[[f32; 8]] {
        let rows = self.fem.prony.get(t * PRONY_EXTRA..(t + 1) * PRONY_EXTRA).unwrap_or(&[]);
        &rows[..rows.iter().position(|row| row[0] == 0.0).unwrap_or(rows.len())]
    }

    pub fn set_rubber(&mut self, row: usize, config: [f32; 3]) {
        if config[0] == 0.0 && self.fem.rubber.is_empty() {
            return;
        }
        self.fem.rubber.resize(self.fem.count.max(row + 1));
        self.fem.rubber[row] = config;
    }

    fn rubber_law(&self, row: usize) -> Option<RubberLaw> {
        let &[locking, transverse, spread] = self.fem.rubber.get(row)?;
        if locking == 0.0 {
            return None;
        }
        let (mu, lambda) = (self.fem.mu[row] as f64, self.fem.lambda[row] as f64);
        let law = RubberLaw::new(mu, lambda, locking as f64, transverse as f64, spread as f64);
        debug_assert!(law.valid());
        Some(if self.nodal(row) { law.without_bulk(lambda) } else { law })
    }

    /// A cell's elastic energy and its slopes by I1, I2 and J: its rubber law's, or the stable neo-Hookean's.
    fn cell_law(&self, t: usize, i1: f64, i2: f64, j: f64) -> (f64, [f64; 3]) {
        if let Some(law) = self.rubber_law(t) {
            let (value, slopes, _) = law.invariants(i1, i2, j);
            return (value, slopes);
        }
        let mu = self.fem.mu[t] as f64;
        let lambda = self.fem.lambda[t] as f64 + mu;
        let gap = j - 1.0;
        (0.5 * mu * (i1 - 3.0) + (0.5 * lambda * gap - mu) * gap, [0.5 * mu, 0.0, lambda * gap - mu])
    }

    /// A cell's relaxing arm for a step of h, as the membrane's (membrane.rs, `Relaxing`): the standard linear solid at
    /// finite strain of Simo (1987) in the form of Holzapfel (1996), whose Maxwell arm relaxes the isochoric stress only
    /// and leaves the bulk elastic. Beside the elastic law psi(C), whose stress S_e is the long-time one, the arm holds
    /// the law's isochoric energy psi~ = psi(I1~, I2~, 1) (I1~ = J^-2/3 I1, I2~ = J^-4/3 I2) at `strength` times its
    /// stiffness, and an overstress Q that relaxes over `time`: Q_n+1 = b Q_n + strength a (S_iso,n+1 - S_iso,n),
    /// S_iso = 2 dpsi~/dC = J^-2/3 DEV[S~] (zero at rest and under a change of volume alone), a = exp(-h / 2 time),
    /// b = a^2. The step's energy is psi(C) + strength a psi~ + H : C / 2 with H = b Q_n - strength a S_iso,n known when
    /// the step starts, so its stress is S_e + Q_n+1. Returns strength a and b, or None for a cell with no arm.
    fn cell_relaxing(&self, t: usize, h: f64) -> Option<[f64; 2]> {
        prony_term(self.fem.relax[0][t] as f64, self.fem.relax[1][t] as f64, h)
    }

    /// The arm's strength a and its H (xx, yy, zz, xy, xz, yz), or None for a cell with no arm. A Prony series
    /// (Simo 1987, eq. 3.11; Holzapfel 1996) has a term i of strength_i and time_i beside the first, each with its own
    /// overstress Q_i: as every term relaxes the same S_iso, the step's energy is psi(C) + (sum a_i) psi~ + H : C / 2 with
    /// H = sum (b_i Q_i,n - a_i S_iso,n), so the solve sees the sums alone. With one term the sums are its own terms.
    fn cell_history(&self, t: usize) -> Option<(f64, [f64; 6])> {
        let [total, xx, yy, zz, xy, xz, yz] = self.fem.vertex_block.arm[t];
        if total.is_nan() { None } else { Some((total, [xx, yy, zz, xy, xz, yz])) }
    }

    /// `cell_history` worked out from the cell's terms for a step of h.
    fn work_cell_history(&self, t: usize, h: f64) -> Option<(f64, [f64; 6])> {
        let [arm, keep] = self.cell_relaxing(t, h)?;
        let r = &self.fem.relax;
        let mut history: [f64; 6] = core::array::from_fn(|k| keep * r[2 + k][t] as f64 - arm * r[8 + k][t] as f64);
        let mut total = arm;
        for row in self.prony_rows(t) {
            let Some([arm, keep]) = prony_term(row[0] as f64, row[1] as f64, h) else { continue };
            total += arm;
            for (k, value) in history.iter_mut().enumerate() {
                *value += keep * row[2 + k] as f64 - arm * r[8 + k][t] as f64;
            }
        }
        Some((total, history))
    }

    /// Brings each relaxing cell's overstress up to the start of this step, from the isochoric stress where the last
    /// step left it (the previous positions): S_iso = k (2 W1~ I + 2 W2~ (I1~ I - k C)) - 2/3 (W1~ I1~ + 2 W2~ I2~) C^-1,
    /// k = J^-2/3 and W~ the slopes of psi(I1~, I2~, 1); the C^-1 term only where k follows J (`isochoric`).
    fn advance_cell_history(&mut self, h: f64) {
        for t in 0..self.fem.count {
            if !active_vertex_block(self.fem.flags[t]) || self.bsleep[self.fem.body[t] as usize] != 0 {
                continue;
            }
            let Some([arm, keep]) = self.cell_relaxing(t, h) else { continue };
            let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
            let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
            let f = self.vertex_deformation(corners, b, true);
            let cof = [cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1])];
            let (scale, i1, i2) = isochoric(f, cof);
            let j = dot(f[0], cof[0]);
            let [w1, w2, _] = self.cell_law(t, i1, i2, 1.0).1;
            // C^-1 = cof^T cof / J^2.
            let inverse = if j > ARM_FLOOR { 2.0 / 3.0 * (w1 * i1 + 2.0 * w2 * i2) / (j * j) } else { 0.0 };
            for (k, (a, c)) in COMPONENTS.into_iter().enumerate() {
                let unit = if a == c { 1.0 } else { 0.0 };
                let stress = scale * (2.0 * w1 * unit + 2.0 * w2 * (i1 * unit - scale * dot(f[a], f[c]))) - inverse * dot(cof[a], cof[c]);
                let last = self.fem.relax[8 + k][t] as f64;
                let rows = self.fem.prony.get_mut(t * PRONY_EXTRA..(t + 1) * PRONY_EXTRA).unwrap_or(&mut []);
                for row in rows.iter_mut().take_while(|row| row[0] != 0.0) {
                    let Some([arm, keep]) = prony_term(row[0] as f64, row[1] as f64, h) else { continue };
                    row[2 + k] = (keep * row[2 + k] as f64 + arm * (stress - last)) as f32;
                }
                let r = &mut self.fem.relax;
                r[2 + k][t] = (keep * r[2 + k][t] as f64 + arm * (stress - r[8 + k][t] as f64)) as f32;
                r[8 + k][t] = stress as f32;
            }
        }
        self.fem.vertex_block.arm.resize(self.fem.count);
        for t in 0..self.fem.count {
            self.fem.vertex_block.arm[t] = match self.work_cell_history(t, h) {
                Some((total, [xx, yy, zz, xy, xz, yz])) => [total, xx, yy, zz, xy, xz, yz],
                None => [f64::NAN; 7],
            };
        }
    }

    /// The arm's energy, strength a psi~ + H : C / 2 (`cell_relaxing`), at a cell's F.
    fn arm_energy(&self, t: usize, f: Columns, cof: Columns, arm: f64, h: [f64; 6]) -> f64 {
        let (_, i1, i2) = isochoric(f, cof);
        arm * self.cell_law(t, i1, i2, 1.0).0 + half_work(f, h)
    }

    /// The arm's energy gradient by the corner whose rest-shape gradient is g, and a positive semidefinite block for
    /// its Newton step (the isochoric slopes' and H's positive parts; the line search makes up the rest). With
    /// k = J^-2/3, the gradient is arm (W1~ k dI1 + W2~ k^2 dI2 - 2 / 3J (W1~ I1~ + 2 W2~ I2~) dJ) + F H g, the dJ term
    /// only where k follows J (`isochoric`).
    fn arm_terms(&self, t: usize, f: Columns, cof: Columns, g: Vec3, arm: f64, h: [f64; 6]) -> (Vec3, [f64; 6]) {
        let (scale, i1, i2) = isochoric(f, cof);
        let j = dot(f[0], cof[0]);
        let [w1, w2, _] = self.cell_law(t, i1, i2, 1.0).1;
        let [xx, yy, zz, xy, xz, yz] = h;
        let hg = [xx * g[0] + xy * g[1] + xz * g[2], xy * g[0] + yy * g[1] + yz * g[2], xz * g[0] + yz * g[1] + zz * g[2]];
        let pull = transform(f, hg);
        let fg = transform(f, g);
        let dj = transform(cof, g);
        let (g2, h2) = rubber::second_invariant_terms(f, cof, g);
        let volumetric = if j > ARM_FLOOR { -2.0 / (3.0 * j) * (w1 * i1 + 2.0 * w2 * i2) } else { 0.0 };
        let grad = [0, 1, 2].map(|axis| arm * (2.0 * w1 * scale * fg[axis] + w2 * scale * scale * g2[axis] + volumetric * dj[axis]) + pull[axis]);
        let isotropic = 2.0 * arm * scale * w1.max(0.0) * dot(g, g) + dot(g, hg).max(0.0);
        let curved = arm * (w2 * scale * scale).max(0.0);
        let block = core::array::from_fn(|k| {
            let (a, c) = COMPONENTS[k];
            (if a == c { isotropic } else { 0.0 }) + curved * h2[k]
        });
        (grad, block)
    }

    /// Gas inside a shell of vertex-block cells (`vb_on` 3): the isothermal chamber of volume.rs as its energy,
    /// -nRT ln V + p_out V, in each particle's block beside its cells' energy, as the membrane holds its gas
    /// (membrane.rs). V is the volume the body's `vtri` triangles close, the cavity's wall wound to face out of the gas, and
    /// is linear in one particle's place, so the block's gas gradient (p_out - nRT / V) dV/dx and Hessian
    /// nRT / V^2 dV/dx dV/dx^T are exact. Solved by position projection after the sweep instead, the push would be undone
    /// by the next sweep, whose blocks would not know of it. Lists the wall's corners at each particle; `membranes` says
    /// the membranes' lists were laid this piece (they share `mh_head`).
    pub(crate) fn prepare_cell_gas(&mut self, membranes: bool) {
        if !(0..self.bodies).any(|b| self.vb_on[b] == CELL_GAS && self.vb_count[b] > 0) {
            return;
        }
        self.mh_head.resize(self.particles);
        self.mh_next.resize(self.vtri.len());
        self.fem.vertex_block.gas_volume.resize(self.bodies);
        if !membranes {
            for i in 0..self.particles {
                self.mh_head[i] = NONE;
            }
        }
        for b in 0..self.bodies {
            if self.vb_on[b] != CELL_GAS {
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
    }

    /// Before a sweep: each gas chamber's volume where its particles stand now.
    pub(crate) fn measure_cell_gas(&mut self) {
        for b in 0..self.bodies {
            if self.vb_on[b] == CELL_GAS && self.vb_count[b] > 0 {
                self.fem.vertex_block.gas_volume[b] = self.membrane_volume(b);
            }
        }
    }

    /// The gas at particle `i` of a chamber: nRT, the pressure outside, the chamber's volume now and its gradient by the
    /// particle's place (a third of the area normals of the wall's triangles at it). None off a chamber's wall, and
    /// while a chamber is turned inside out (no positive volume), when its cells alone bring it back.
    fn cell_gas(&self, i: usize) -> Option<(f64, f64, f64, Vec3)> {
        let b = self.pbody[i] as usize;
        if self.vb_on[b] != CELL_GAS || self.vb_count[b] == 0 || self.mh_head[i] == NONE {
            return None;
        }
        let volume = self.fem.vertex_block.gas_volume[b];
        if !(volume > 0.0) {
            return None;
        }
        let at = |p: u32| [self.x[p as usize] as f64, self.y[p as usize] as f64, self.z[p as usize] as f64];
        let mut gv = [0.0; 3];
        let mut slot = self.mh_head[i];
        while slot != NONE {
            let t = slot as usize / 3;
            slot = self.mh_next[slot as usize];
            let [a, b, c] = [at(self.vtri[3 * t]), at(self.vtri[3 * t + 1]), at(self.vtri[3 * t + 2])];
            let an = cross([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
            for k in 0..3 {
                gv[k] += an[k] / 6.0;
            }
        }
        Some((self.vb_target[b] as f64, self.vb_ambient[b] as f64, volume, gv))
    }

    /// Builds a deterministic incident-corner list. Rebuilding from live flags also handles tears and new body pieces.
    pub(crate) fn prepare_vertex_blocks(&mut self, h: f32, gravity: [f32; 3]) -> bool {
        if !(0..self.fem.count).any(|t| active_vertex_block(self.fem.flags[t])) {
            self.fem.vertex_block.nodal_any = false;
            return false;
        }
        for b in 0..self.bodies {
            self.pressed[b] = 0;
        }
        let head = &mut self.fem.vertex_block.head;
        for i in 0..self.particles {
            head[i] = NONE;
        }
        let next = &mut self.fem.vertex_block.next;
        for t in 0..self.fem.count {
            if active_vertex_block(self.fem.flags[t]) {
                for k in 0..4 {
                    let index = 4 * t + k;
                    let particle = self.fem.p[k][t] as usize;
                    next[index] = head[particle];
                    head[particle] = index as u32;
                }
            }
        }
        self.mark_nodal_cells();
        self.advance_cell_history(h as f64);
        self.first_guess(h, gravity);
        self.schedule_sweeps();
        true
    }

    /// Volumetric locking (Hughes, "The Finite Element Method", 1987, chapter 4): a tetrahedron of four corners has one
    /// strain, so a nearly incompressible solid of them holds a volume constraint a cell, more of them than its particles
    /// have freedoms, and the mesh can hardly change shape at constant volume: a rubber ball (Poisson's ratio 0.4998) rang
    /// as if a quarter stiffer, and a viscoelastic one lost too little of its bounce (Diani's ball at 88.5 C, 0.297 against
    /// 0.223 with the bulk at the particles). The bulk term is then held
    /// at the particles instead, as in the average nodal pressure tetrahedron of Bonet and Burton ("A simple average nodal
    /// pressure tetrahedral element for incompressible and nearly incompressible dynamic explicit applications", Commun.
    /// Numer. Meth. Engng 14, 437-449, 1998): each particle owns a quarter of each of its cells' volumes, v_n now and V_n at
    /// rest, and the energy lambda_n V_n (v_n / V_n - 1)^2 / 2 of its volume ratio, one constraint a particle; the cell keeps
    /// the rest of the stable neo-Hookean energy with mu in place of lambda + mu. v_n is linear in any one particle's place,
    /// so a block's bulk gradient and Hessian are exact: the sum over the particles n near it of lambda_n (J_n - 1) / V_n
    /// g_n and lambda_n / V_n^2 g_n g_n^T, g_n = d v_n / d x. Held for cells of lambda >= 49 mu (Poisson's ratio 0.49 or
    /// more), where a rubber ball's contact time with the bulk in each cell was 0.9% short at 0.49 and 9% at 0.4998.
    /// A rubber law or network (rubber.rs) gives the particles the same lambda and keeps the rest of its volume modulus,
    /// of the order of mu (`RubberLaw::without_bulk`); an orthotropic cell gives them the part of its tensor that is
    /// lambda times the identity's outer product (`nodal_lambda`). Either way the small-strain stiffness is unchanged.
    fn mark_nodal_cells(&mut self) {
        let count = self.fem.count;
        let vb = &mut self.fem.vertex_block;
        vb.nodal_cell.resize(count);
        vb.nodal_any = false;
        for t in 0..count {
            let (lambda, mu) = match self.orthotropic_tensor(t) {
                Some(tensor) => orthotropic_split(tensor),
                None => (self.fem.lambda[t] as f64, self.fem.mu[t] as f64),
            };
            let held = active_vertex_block(self.fem.flags[t]) && lambda >= 49.0 * mu && mu > 0.0;
            self.fem.vertex_block.nodal_cell[t] = held as u8;
            self.fem.vertex_block.nodal_any |= held;
        }
        if self.fem.vertex_block.nodal_any {
            let n = self.particles;
            let vb = &mut self.fem.vertex_block;
            for column in [&mut vb.nodal_rest, &mut vb.nodal_now, &mut vb.nodal_prior, &mut vb.nodal_bulk, &mut vb.nodal_damped] {
                column.resize(n);
            }
            vb.nodal_slope.resize(3 * n);
            vb.nodal_mark.resize(n);
            for i in 0..n {
                vb.nodal_mark[i] = 0;
            }
        }
    }

    /// A cell whose bulk its particles hold (`mark_nodal_cells`).
    pub(crate) fn nodal(&self, t: usize) -> bool {
        self.fem.vertex_block.nodal_any && self.fem.vertex_block.nodal_cell[t] != 0
    }

    /// The bulk modulus a cell's particles hold for it: its lambda, or its orthotropic tensor's (`orthotropic_split`),
    /// as softened by its cracks.
    fn nodal_lambda(&self, t: usize) -> f64 {
        match self.orthotropic_tensor(t) {
            Some(base) => orthotropic_split(self.softened_stiffness(t, base)).0,
            None => self.fem.lambda[t] as f64,
        }
    }

    /// The particles' bulk at particle `i`, times h^2: each particle n near it once, its energy's slope and curvature
    /// along g_n = d v_n / d x_i. None where no cell at `i` gives its particles its bulk.
    pub(crate) fn nodal_terms(&mut self, i: usize, h2: f64) -> Option<(Vec3, [f64; 6])> {
        if !self.fem.vertex_block.nodal_any {
            return None;
        }
        // This sweep's marks on the particles near i: being summed, then summed in.
        let (summing, summed) = (2 * i as u32 + 1, 2 * i as u32 + 2);
        let mut any = false;
        let mut linked = self.fem.vertex_block.head[i];
        while linked != NONE {
            let t = (linked / 4) as usize;
            let c = (linked % 4) as usize;
            linked = self.fem.vertex_block.next[linked as usize];
            if !self.nodal(t) {
                continue;
            }
            any = true;
            let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
            let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
            let g = if c == 0 { [0, 1, 2].map(|j| -b[0][j] - b[1][j] - b[2][j]) } else { b[c - 1] };
            let f = self.vertex_deformation(corners, b, false);
            let dj = transform([cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1])], g);
            let share = dj.map(|x| 0.25 * self.fem.vol0[t] as f64 * x);
            let vb = &mut self.fem.vertex_block;
            for n in corners {
                if vb.nodal_mark[n] != summing {
                    vb.nodal_mark[n] = summing;
                    vb.nodal_slope[3 * n..3 * n + 3].copy_from_slice(&[0.0; 3]);
                }
                for axis in 0..3 {
                    vb.nodal_slope[3 * n + axis] += share[axis];
                }
            }
        }
        if !any {
            return None;
        }
        let mut pull = [0.0; 3];
        let mut block = [0.0; 6];
        let mut linked = self.fem.vertex_block.head[i];
        while linked != NONE {
            let t = (linked / 4) as usize;
            linked = self.fem.vertex_block.next[linked as usize];
            if !self.nodal(t) {
                continue;
            }
            for k in 0..4 {
                let n = self.fem.p[k][t] as usize;
                let vb = &mut self.fem.vertex_block;
                if vb.nodal_mark[n] != summing {
                    continue;
                }
                vb.nodal_mark[n] = summed;
                let (rest, now, prior) = (vb.nodal_rest[n], vb.nodal_now[n], vb.nodal_prior[n]);
                let (bulk, damped) = (vb.nodal_bulk[n], vb.nodal_damped[n]);
                let g = [vb.nodal_slope[3 * n], vb.nodal_slope[3 * n + 1], vb.nodal_slope[3 * n + 2]];
                let slope = h2 * (bulk * (now / rest - 1.0) + damped * (now - prior) / rest) / rest;
                let curve = h2 * (bulk + damped) / (rest * rest);
                for axis in 0..3 {
                    pull[axis] += slope * g[axis];
                }
                for (a, (p, q)) in COMPONENTS.into_iter().enumerate() {
                    block[a] += curve * g[p] * g[q];
                }
            }
        }
        Some((pull, block))
    }

    /// Before a sweep: each particle's shares of its bulk-at-the-particles cells where the particles stand now and stood
    /// when the piece began.
    pub(crate) fn measure_nodal_volumes(&mut self, h: f32) {
        if !self.fem.vertex_block.nodal_any {
            return;
        }
        for i in 0..self.particles {
            let vb = &mut self.fem.vertex_block;
            vb.nodal_rest[i] = 0.0;
            vb.nodal_now[i] = 0.0;
            vb.nodal_prior[i] = 0.0;
            vb.nodal_bulk[i] = 0.0;
            vb.nodal_damped[i] = 0.0;
        }
        for t in 0..self.fem.count {
            if !self.nodal(t) {
                continue;
            }
            let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
            let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
            let volume = |f: Columns| dot(f[0], cross(f[1], f[2]));
            let share = 0.25 * self.fem.vol0[t] as f64;
            let now = share * volume(self.vertex_deformation(corners, b, false));
            let prior = share * volume(self.vertex_deformation(corners, b, true));
            let lambda = self.nodal_lambda(t);
            let damping = self.fem.imp.beta[t] as f64 / h as f64;
            for c in corners {
                let vb = &mut self.fem.vertex_block;
                vb.nodal_rest[c] += share;
                vb.nodal_now[c] += now;
                vb.nodal_prior[c] += prior;
                vb.nodal_bulk[c] += share * lambda;
                vb.nodal_damped[c] += share * lambda * damping;
            }
        }
    }

    /// After particle `i` moved by `moved`: its bulk-at-the-particles cells' shares of volume follow, exactly, as a cell's
    /// volume is linear in one corner's place.
    fn nodal_moved(&mut self, i: usize, moved: Vec3) {
        if !self.fem.vertex_block.nodal_any {
            return;
        }
        let mut linked = self.fem.vertex_block.head[i];
        while linked != NONE {
            let t = (linked / 4) as usize;
            let c = (linked % 4) as usize;
            linked = self.fem.vertex_block.next[linked as usize];
            if !self.nodal(t) {
                continue;
            }
            let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
            let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
            let g = if c == 0 { [0, 1, 2].map(|j| -b[0][j] - b[1][j] - b[2][j]) } else { b[c - 1] };
            let f = self.vertex_deformation(corners, b, false);
            let change = 0.25 * self.fem.vol0[t] as f64 * dot(transform([cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1])], g), moved);
            for n in corners {
                self.fem.vertex_block.nodal_now[n] += change;
            }
        }
    }

    /// The fixed schedule of a sweep split over `sweep_parts` threads: the bodies with cells, in the order of their
    /// particles, cut into that many runs of about as many cells each (a body goes to the run its first cell's place in
    /// the count falls in). A sweep visits one particle at a time and reads only the cells at it, so bodies that share no
    /// cell are swept in any order, or at once, to the same bits. The sweep stays whole (`SWEEP_SERIAL`) for one thread,
    /// and where a cell joins two bodies or a body's particles are not one run of rows.
    fn schedule_sweeps(&mut self) {
        use crate::world::{SWEEP_PARTS, SWEEP_SERIAL};
        self.sweep_cut[0] = SWEEP_SERIAL;
        let parts = (self.sweep_parts as usize).min(SWEEP_PARTS);
        if parts <= 1 {
            return;
        }
        self.sweep_weight.resize(self.bodies);
        self.sweep_bodies.resize(self.bodies);
        for b in 0..self.bodies {
            self.sweep_weight[b] = 0;
        }
        let mut total = 0u64;
        for t in 0..self.fem.count {
            if active_vertex_block(self.fem.flags[t]) {
                let b = self.fem.body[t];
                if (b as usize) >= self.bodies || (0..4).any(|k| self.pbody[self.fem.p[k][t] as usize] != b) {
                    return;
                }
                self.sweep_weight[b as usize] += 1;
                total += 1;
            }
        }
        let mut listed = 0;
        let mut seen = 0u64;
        let mut part = 0;
        let mut cut = [0u32; SWEEP_PARTS + 1];
        let mut i = 0;
        while i < self.particles {
            let b = self.pbody[i] as usize;
            if b >= self.bodies || self.b_first[b] as usize != i || self.b_count[b] == 0 {
                return;
            }
            i += self.b_count[b] as usize;
            let weight = self.sweep_weight[b] as u64;
            if weight == 0 {
                continue;
            }
            let run = ((seen * parts as u64) / total) as usize;
            while part < run {
                part += 1;
                cut[part] = listed as u32;
            }
            self.sweep_bodies[listed] = b as u32;
            listed += 1;
            seen += weight;
        }
        if seen != total {
            return;
        }
        while part < parts {
            part += 1;
            cut[part] = listed as u32;
        }
        self.sweep_cut = cut;
    }

    /// Thread `part`'s share of a sweep: the bodies the schedule gave it, or the whole sweep on the first thread when it
    /// is not split.
    pub fn sweep_part(&mut self, h: f32, part: usize) {
        if self.sweep_cut[0] == crate::world::SWEEP_SERIAL {
            if part == 0 {
                self.sweep_range(h, 0, self.particles, 0);
            }
            return;
        }
        for k in self.sweep_cut[part] as usize..self.sweep_cut[part + 1] as usize {
            let b = self.sweep_bodies[k] as usize;
            let first = self.b_first[b] as usize;
            self.sweep_range(h, first, first + self.b_count[b] as usize, part);
        }
    }

    /// The passes' first guess (Chen et al. 2024, section 3.6, adaptive initialization): the predicted move takes the piece's
    /// accelerations (gravity and the forces put on the particle) only as far as the particle was last accelerating along them,
    /// so a body at rest under a load starts the passes where it rests. The inertial target the passes minimize toward keeps the
    /// whole acceleration; only where they start moves. Started from the full prediction, a pass count that leaves the sweep
    /// unconverged put the fixed point a load's h^2 a over one minus the sweep's convergence off the equilibrium: a hemisphere
    /// pressed on a floor at 8 pieces of 2 passes flattened (KB-SOFT-VBDGUESS1).
    fn first_guess(&mut self, h: f32, gravity: [f32; 3]) {
        for i in 0..self.particles {
            if self.fem.vertex_block.head[i] == NONE || !(self.w[i] > 0.0) || self.bsleep[self.pbody[i] as usize] != 0 {
                continue;
            }
            let a = self.piece_accel(i, gravity);
            let a2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
            let v = [self.vx[i] - h * a[0], self.vy[i] - h * a[1], self.vz[i] - h * a[2]];
            let along = if a2 > 0.0 {
                let last = [(v[0] - self.vbx[i]) / h, (v[1] - self.vby[i]) / h, (v[2] - self.vbz[i]) / h];
                ((last[0] * a[0] + last[1] * a[1] + last[2] * a[2]) / a2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let back = h * h * (1.0 - along);
            self.x[i] -= back * a[0];
            self.y[i] -= back * a[1];
            self.z[i] -= back * a[2];
            self.vbx[i] = v[0];
            self.vby[i] = v[1];
            self.vbz[i] = v[2];
        }
    }

    /// The first guess's safeguard (as `safeguard_cloth_blocks` is the sheets'): each body's passes start from its first
    /// guess while that is no higher in incremental potential than where its particles were, and otherwise from the least
    /// of the points 1/2, 1/4, 1/8 and 1/16 of the way from where they were to it and where they were. Every block step
    /// lowers the potential, so a piece then ends no higher than where it began, the minimizing-movement estimate of
    /// implicit Euler (Ortiz and Stainier, "The variational formulation of viscoplastic constitutive updates", CMAME 171,
    /// 1999; Kane, Marsden, Ortiz and West, "Variational integrators and the Newmark algorithm", IJNME 49, 2000), which the
    /// passes alone do not promise. Started from the inertial guess, a body whose bulk is far stiffer than its inertia over
    /// a piece (lambda h^2 / (rho l^2) of 160 for a block of 0.13 m cells at Poisson's ratio 0.4998 and E = 200 kPa, 4
    /// pieces of 60 Hz) began each piece compressed by its own velocity's divergence, a potential up to that ratio times
    /// its kinetic energy, which two passes left mostly in place; the velocity read from the move then carried it, and a
    /// free block nudged at one corner gained energy each piece until it was NaN (KB-SOFT-NODALBLOWUP1). Where the guess
    /// is no higher, the passes start where they did before.
    pub(crate) fn safeguard_vertex_blocks(&mut self, h: f32) {
        const SHARES: [f32; 6] = [1.0, 0.0, 0.5, 0.25, 0.125, 0.0625];
        let n = self.bodies;
        let mut phi = core::mem::take(&mut self.fem.vertex_block.phi);
        phi.resize((SHARES.len() + 1) * n);
        self.fem.vertex_block.guess.resize(self.particles);
        for i in 0..self.particles {
            self.fem.vertex_block.guess[i] = [self.x[i], self.y[i], self.z[i]];
        }
        let finite = |value: f64| if value.is_nan() { f64::INFINITY } else { value };
        let mut searched = false;
        for (k, &share) in SHARES.iter().enumerate() {
            if k == 2 {
                searched = (0..n).any(|b| !(finite(phi[b]) <= finite(phi[n + b])));
                if !searched {
                    break;
                }
            }
            for b in 0..n {
                phi[SHARES.len() * n + b] = share as f64;
            }
            let (head, tail) = phi.split_at_mut(SHARES.len() * n);
            self.place_vertex_blocks(tail);
            self.vertex_block_potentials(h, &mut head[k * n..(k + 1) * n]);
        }
        for b in 0..n {
            let mut best = 0;
            if searched && !(finite(phi[b]) <= finite(phi[n + b])) {
                best = 1;
                for k in 2..SHARES.len() {
                    if finite(phi[k * n + b]) < finite(phi[best * n + b]) {
                        best = k;
                    }
                }
            }
            phi[SHARES.len() * n + b] = SHARES[best] as f64;
        }
        self.place_vertex_blocks(&phi[SHARES.len() * n..]);
        self.fem.vertex_block.phi = phi;
    }

    /// Each moving block particle at `share[body]` of the way from where it was to its first guess.
    fn place_vertex_blocks(&mut self, share: &[f64]) {
        for i in 0..self.particles {
            if self.fem.vertex_block.head[i] == NONE || !(self.w[i] > 0.0) || self.bsleep[self.pbody[i] as usize] != 0 {
                continue;
            }
            let t = share[self.pbody[i] as usize] as f32;
            let guess = self.fem.vertex_block.guess[i];
            [self.x[i], self.y[i], self.z[i]] = if t == 1.0 {
                guess
            } else {
                let was = [self.px[i], self.py[i], self.pz[i]];
                [0, 1, 2].map(|a| was[a] + t * (guess[a] - was[a]))
            };
        }
    }

    /// Each body's incremental potential where its particles stand, the objective the passes lower: the inertial term,
    /// its cells' energy over the piece (`cell_objective`, or an orthotropic cell's), the particles' bulk
    /// (`nodal_terms`) and its gas (`cell_gas`), each times h^2.
    fn vertex_block_potentials(&mut self, h: f32, out: &mut [f64]) {
        let dt = h as f64;
        for value in out.iter_mut() {
            *value = 0.0;
        }
        for i in 0..self.particles {
            if self.fem.vertex_block.head[i] == NONE || !(self.w[i] > 0.0) || self.bsleep[self.pbody[i] as usize] != 0 {
                continue;
            }
            // The sweep's own f32 inertial target.
            let target = [self.px[i] + h * self.vx[i], self.py[i] + h * self.vy[i], self.pz[i] + h * self.vz[i]];
            let r = [self.x[i] as f64 - target[0] as f64, self.y[i] as f64 - target[1] as f64, self.z[i] as f64 - target[2] as f64];
            out[self.pbody[i] as usize] += 0.5 * dot(r, r) / self.w[i] as f64;
        }
        for t in 0..self.fem.count {
            if !active_vertex_block(self.fem.flags[t]) {
                continue;
            }
            let energy = if self.has_orthotropy(t) {
                self.orthotropic_cell_energy(4 * t as u32, dt)
            } else {
                let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
                let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
                let f = self.vertex_deformation(corners, b, false);
                dt * dt * self.fem.vol0[t] as f64 * self.cell_objective(t, corners, b, f, dt)
            };
            out[self.fem.body[t] as usize] += energy;
        }
        if self.fem.vertex_block.nodal_any {
            self.measure_nodal_volumes(h);
            let vb = &self.fem.vertex_block;
            for i in 0..self.particles {
                let rest = vb.nodal_rest[i];
                if rest > 0.0 {
                    let gap = vb.nodal_now[i] / rest - 1.0;
                    let rate = (vb.nodal_now[i] - vb.nodal_prior[i]) / rest;
                    out[self.pbody[i] as usize] += 0.5 * dt * dt * (vb.nodal_bulk[i] * gap * gap + vb.nodal_damped[i] * rate * rate);
                }
            }
        }
        for b in 0..self.bodies {
            if self.vb_on[b] == CELL_GAS && self.vb_count[b] > 0 {
                let volume = self.membrane_volume(b);
                out[b] += if volume > 0.0 {
                    dt * dt * (self.vb_ambient[b] as f64 * volume - self.vb_target[b] as f64 * ln(volume))
                } else {
                    f64::INFINITY
                };
            }
        }
    }

    /// D_s D_m^-1, computed with local f64 edges. Each entry in the result is a column.
    pub(crate) fn vertex_deformation(&self, corners: [usize; 4], b: [Vec3; 3], previous: bool) -> Columns {
        let at = |i| {
            if previous {
                [self.px[i] as f64, self.py[i] as f64, self.pz[i] as f64]
            } else {
                [self.x[i] as f64, self.y[i] as f64, self.z[i] as f64]
            }
        };
        let origin = at(corners[0]);
        let edges = [1, 2, 3].map(|i| {
            let position = at(corners[i]);
            [0, 1, 2].map(|j| position[j] - origin[j])
        });
        [0, 1, 2].map(|j| transform(edges, [b[0][j], b[1][j], b[2][j]]))
    }

    pub(crate) fn solve_vertex_blocks(&mut self, h: f32) {
        self.sweep_range(h, 0, self.particles, 0);
    }

    /// Sweeps particles `first` to `last`, on thread `part`. It writes those particles' positions, their contacts' impulses
    /// and their bodies' `pressed`, and that thread's work counts, and nothing else.
    fn sweep_range(&mut self, h: f32, first: usize, last: usize, part: usize) {
        let dt = h as f64;
        let h2 = dt * dt;
        let mut vertices = 0u32;
        let mut cells = 0u32;
        for k in first..last {
            let i = if self.sweep_backward { first + last - 1 - k } else { k };
            let mut linked = self.fem.vertex_block.head[i];
            if linked == NONE || self.w[i] == 0.0 || self.bsleep[self.pbody[i] as usize] != 0 {
                continue;
            }
            vertices += 1;
            if self.has_orthotropy((linked / 4) as usize) {
                let before = [self.x[i] as f64, self.y[i] as f64, self.z[i] as f64];
                self.solve_orthotropic_vertex(i, linked, h);
                self.hold_still_contacts(i, h);
                self.nodal_moved(i, [self.x[i] as f64 - before[0], self.y[i] as f64 - before[1], self.z[i] as f64 - before[2]]);
                continue;
            }
            let mass = 1.0 / self.w[i] as f64;
            let current = [self.x[i] as f64, self.y[i] as f64, self.z[i] as f64];
            // Match the native f32 inertial prediction used at the start of the substep.
            let target = [(self.px[i] + h * self.vx[i]) as f64, (self.py[i] + h * self.vy[i]) as f64, (self.pz[i] + h * self.vz[i]) as f64];
            let mut grad = [0, 1, 2].map(|j| mass * (current[j] - target[j]));
            let mut isotropic = mass;
            let mut determinant = [0.0; 6];
            let mut searched = false;
            while linked != NONE {
                let t = (linked / 4) as usize;
                let c = (linked % 4) as usize;
                linked = self.fem.vertex_block.next[linked as usize];
                cells += 1;
                let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][t] as usize);
                let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][t] as f64));
                let g = if c == 0 { [0, 1, 2].map(|j| -b[0][j] - b[1][j] - b[2][j]) } else { b[c - 1] };
                let f = self.vertex_deformation(corners, b, false);
                let cof = [cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1])];
                let j = dot(f[0], cof[0]);
                let dj = transform(cof, g);
                let mu = self.fem.mu[t] as f64;
                // The energy's lambda includes mu to recover the caller's Lamé parameters at rest. A cell whose
                // particles hold its bulk keeps mu of it (`mark_nodal_cells`).
                let lambda = if self.nodal(t) { mu } else { self.fem.lambda[t] as f64 + mu };
                let scale = h2 * self.fem.vol0[t] as f64;
                let damping = self.fem.imp.beta[t] as f64 / dt;
                let prior = if damping > 0.0 { self.vertex_deformation(corners, b, true) } else { f };
                let fg = transform(f, g);
                if let Some((arm, history)) = self.cell_history(t) {
                    // The arm's block is not its exact Hessian: the step is searched.
                    searched = true;
                    let (pull, block) = self.arm_terms(t, f, cof, g, arm, history);
                    for axis in 0..3 {
                        grad[axis] += scale * pull[axis];
                    }
                    for (a, value) in block.into_iter().enumerate() {
                        determinant[a] += scale * value;
                    }
                }
                if let Some(law) = self.rubber_law(t) {
                    searched = true;
                    let (elastic, hessian) = rubber::vertex_terms(law, f, cof, g);
                    let pg = transform(prior, g);
                    let prior_j = dot(prior[0], cross(prior[1], prior[2]));
                    for axis in 0..3 {
                        let viscous = mu * (fg[axis] - pg[axis]) + lambda * (j - prior_j) * dj[axis];
                        grad[axis] += scale * (elastic[axis] + damping * viscous);
                    }
                    let viscous_scale = scale * damping;
                    isotropic += viscous_scale * mu * dot(g, g);
                    for (a, (j, k)) in COMPONENTS.into_iter().enumerate() {
                        determinant[a] += scale * hessian[a] + viscous_scale * lambda * dj[j] * dj[k];
                    }
                } else {
                    let now = fg;
                    let mut fg = fg;
                    let mut volumetric = lambda * (j - 1.0) - mu;
                    if damping > 0.0 {
                        let pg = transform(prior, g);
                        for axis in 0..3 {
                            fg[axis] += damping * (now[axis] - pg[axis]);
                        }
                        volumetric += damping * lambda * (j - dot(prior[0], cross(prior[1], prior[2])));
                    }
                    for axis in 0..3 {
                        grad[axis] += scale * (mu * fg[axis] + volumetric * dj[axis]);
                    }
                    let stiff = scale * (1.0 + damping);
                    isotropic += stiff * mu * dot(g, g);
                    for (a, (j, k)) in [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)].into_iter().enumerate() {
                        determinant[a] += stiff * lambda * dj[j] * dj[k];
                    }
                }
                let (axis, modulus) = self.fiber(t);
                if modulus > 0.0 {
                    let axial_gradient = dot(g, axis);
                    let image = transform(f, axis);
                    let target = fiber_target(image, axis);
                    let w = scale * modulus;
                    let old = transform(prior, axis);
                    for j in 0..3 {
                        grad[j] += w * axial_gradient * (image[j] - target[j] + damping * (image[j] - old[j]));
                    }
                    isotropic += w * (1.0 + damping) * axial_gradient * axial_gradient;
                }
            }
            for diagonal in determinant.iter_mut().take(3) {
                *diagonal += isotropic;
            }
            // The particles' bulk (`mark_nodal_cells`).
            let nodal = self.nodal_terms(i, h2);
            let nodal_cells = nodal.is_some();
            let (nodal_pull, nodal_block) = nodal.unwrap_or(([0.0; 3], [0.0; 6]));
            if nodal_cells {
                for axis in 0..3 {
                    grad[axis] += nodal_pull[axis];
                }
                for a in 0..6 {
                    determinant[a] += nodal_block[a];
                }
            }
            let gas = self.cell_gas(i);
            if let Some((nrt, ambient, volume, gv)) = gas {
                let pull = h2 * (ambient - nrt / volume);
                let curve = h2 * nrt / (volume * volume);
                for axis in 0..3 {
                    grad[axis] += pull * gv[axis];
                }
                for (a, (j, k)) in COMPONENTS.into_iter().enumerate() {
                    determinant[a] += curve * gv[j] * gv[k];
                }
            }
            let mut direction = solve(determinant, grad).map(|value| -value);
            // The gas's -ln V is not quadratic in the particle's place as the cells' energy is: its step is searched too.
            if searched || gas.is_some() {
                if !direction.iter().all(|value| value.is_finite()) || dot(direction, direction) == 0.0 {
                    continue;
                }
                // The particles' bulk is quadratic in the particle's place: its change is exactly its pull and block's.
                let objective = |delta: Vec3| {
                    let cells = self.vertex_objective(i, current, target, mass, dt, delta) + quadratic(nodal_pull, nodal_block, delta);
                    match gas {
                        // The gas's energy from where the particle stands, so the search compares small numbers.
                        Some((nrt, ambient, volume, gv)) => {
                            let change = dot(gv, delta);
                            if volume + change > 0.0 {
                                cells + h2 * (ambient * change - nrt * ln((volume + change) / volume))
                            } else {
                                f64::INFINITY
                            }
                        }
                        None => cells,
                    }
                };
                let initial = objective([0.0; 3]);
                // The majorized block gives a descent direction. Backtracking accepts an actual energy decrease.
                let mut accepted = false;
                for _ in 0..24 {
                    let next = objective(direction);
                    if next.is_finite() && next < initial {
                        accepted = true;
                        break;
                    }
                    direction = direction.map(|value| value * 0.5);
                }
                if !accepted {
                    continue;
                }
            }
            if let Some((_, _, volume, gv)) = gas {
                self.fem.vertex_block.gas_volume[self.pbody[i] as usize] = volume + dot(gv, direction);
            }
            self.x[i] = (current[0] + direction[0]) as f32;
            self.y[i] = (current[1] + direction[1]) as f32;
            self.z[i] = (current[2] + direction[2]) as f32;
            self.hold_still_contacts(i, h);
            if nodal_cells {
                self.nodal_moved(i, [self.x[i] as f64 - current[0], self.y[i] as f64 - current[1], self.z[i] as f64 - current[2]]);
            }
        }
        self.sweep_work[2 * part] = self.sweep_work[2 * part].wrapping_add(vertices);
        self.sweep_work[2 * part + 1] = self.sweep_work[2 * part + 1].wrapping_add(cells);
    }

    fn vertex_objective(&self, particle: usize, current: Vec3, target: Vec3, mass: f64, dt: f64, delta: Vec3) -> f64 {
        let residual = [0, 1, 2].map(|i| current[i] + delta[i] - target[i]);
        let mut value = 0.5 * mass * dot(residual, residual);
        let mut linked = self.fem.vertex_block.head[particle];
        while linked != NONE {
            let cell = linked as usize / 4;
            let corner = linked as usize % 4;
            linked = self.fem.vertex_block.next[linked as usize];
            let corners = [0, 1, 2, 3].map(|j| self.fem.p[j][cell] as usize);
            let b = [0, 1, 2].map(|j| [0, 1, 2].map(|k| self.fem.b[3 * j + k][cell] as f64));
            let g = if corner == 0 { [0, 1, 2].map(|j| -b[0][j] - b[1][j] - b[2][j]) } else { b[corner - 1] };
            let mut f = self.vertex_deformation(corners, b, false);
            for column in 0..3 {
                for axis in 0..3 {
                    f[column][axis] += delta[axis] * g[column];
                }
            }
            value += dt * dt * self.fem.vol0[cell] as f64 * self.cell_objective(cell, corners, b, f, dt);
        }
        value
    }

    /// A cell's energy density at deformation `f` over the piece: elastic, its relaxing arm's, viscous and its fiber's.
    fn cell_objective(&self, cell: usize, corners: [usize; 4], b: [Vec3; 3], f: Columns, dt: f64) -> f64 {
        {
            let cof = [cross(f[1], f[2]), cross(f[2], f[0]), cross(f[0], f[1])];
            let i1 = f.iter().map(|&axis| dot(axis, axis)).sum::<f64>();
            let j = dot(f[0], cof[0]);
            let mu = self.fem.mu[cell] as f64;
            let lambda = if self.nodal(cell) { mu } else { self.fem.lambda[cell] as f64 + mu };
            let elastic = if let Some(law) = self.rubber_law(cell) {
                let i2 = cof.iter().map(|&axis| dot(axis, axis)).sum();
                law.invariants(i1, i2, j).0
            } else {
                let gap = j - 1.0;
                0.5 * mu * (i1 - 3.0) + (0.5 * lambda * gap - mu) * gap
            };
            let elastic = match self.cell_history(cell) {
                Some((arm, h)) => elastic + self.arm_energy(cell, f, cof, arm, h),
                None => elastic,
            };
            let damping = self.fem.imp.beta[cell] as f64 / dt;
            let prior = if damping > 0.0 { self.vertex_deformation(corners, b, true) } else { f };
            let viscous = if damping > 0.0 {
                let delta_j = j - dot(prior[0], cross(prior[1], prior[2]));
                let delta_f = [0, 1, 2].map(|j| [0, 1, 2].map(|i| f[j][i] - prior[j][i]));
                0.5 * damping * (mu * delta_f.iter().map(|&axis| dot(axis, axis)).sum::<f64>() + lambda * delta_j * delta_j)
            } else { 0.0 };

            let (axis, modulus) = self.fiber(cell);
            let fiber = if modulus > 0.0 {
                let image = transform(f, axis);
                let elongation = crate::math::sqrt64(dot(image, image)) - 1.0;
                let old = transform(prior, axis);
                let displacement = [0, 1, 2].map(|i| image[i] - old[i]);
                0.5 * modulus * (elongation * elongation + damping * dot(displacement, displacement))
            } else { 0.0 };
            elastic + viscous + fiber
        }
    }

    /// Minimize the implicit objective along the free translation after the local sweeps.
    /// Internal strain and its damping only depend on relative positions. Translating an
    /// unpinned body to its inertial mass center changes only the quadratic inertial term.
    /// Takes off the net translation a body's block passes left in it. Its elastic energy does not change when the whole
    /// body moves, so the step's potential is least, over such moves, where the mass-weighted mean of (x - target) is zero:
    /// the passes, which visit one particle at a time, reach that only once converged, and until then the body would gain
    /// momentum from its own inner forces.
    pub(crate) fn free_translation(&mut self, b: usize, h: f32) {
        // A body the passes held off a still body has an outside reaction, as a pinned one has: its translation is not free.
        if self.bsleep[b] != 0 || self.pressed[b] != 0 {
            return;
        }
        let first = self.b_first[b] as usize;
        let last = first + self.b_count[b] as usize;
        let mut total_mass = 0.0;
        let mut residual = [0.0; 3];
        for i in first..last {
            let inverse_mass = self.w[i] as f64;
            if inverse_mass == 0.0 {
                // A pin supplies an external reaction, so uniform translation is not free.
                total_mass = 0.0;
                break;
            }
            let mass = inverse_mass.recip();
            total_mass += mass;
            let target = [self.px[i] + h * self.vx[i], self.py[i] + h * self.vy[i], self.pz[i] + h * self.vz[i]];
            let solved = [self.x[i], self.y[i], self.z[i]];
            for a in 0..3 {
                residual[a] += mass * (target[a] as f64 - solved[a] as f64);
            }
        }
        if total_mass == 0.0 {
            return;
        }
        let delta = residual.map(|value| value / total_mass);
        for i in first..last {
            self.x[i] = (self.x[i] as f64 + delta[0]) as f32;
            self.y[i] = (self.y[i] as f64 + delta[1]) as f32;
            self.z[i] = (self.z[i] as f64 + delta[2]) as f32;
        }
    }

    pub(crate) fn solve_vertex_block_translation(&mut self, h: f32) {
        // The host keeps cell ranges contiguous by body, including after compaction or a cut.
        let mut previous = None;
        for cell in 0..self.fem.count {
            if !active_vertex_block(self.fem.flags[cell]) {
                continue;
            }
            let b = self.fem.body[cell] as usize;
            if previous == Some(b) {
                continue;
            }
            previous = Some(b);
            self.free_translation(b, h);
        }
    }
}
