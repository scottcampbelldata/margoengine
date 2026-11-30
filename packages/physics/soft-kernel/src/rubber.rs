//! A compressible continuation of the Arruda–Boyce chain energy and the Gent–Thomas transverse invariant.
//! The volume term restores the caller's small-strain Lamé parameters and gives zero stress at rest.
//!
//! With a spread of 0 the law is instead the nonaffine network of Davidson and Goulbourne ("A nonaffine network model for
//! elastomers undergoing finite deformations", J. Mech. Phys. Solids 61, 2013), the membrane's law (membrane.rs) in a volume:
//!   W = Gc [I1 / 6 - lm^2 ln(3 lm^2 - I1)] + Ge sum_i (l_i + 1 / l_i) + (bulk / 2 (J - 1) - pressure) (J - 1).
//! With x = l_1 + l_2 + l_3 the sum is x + (x^2 - I1) / (2 J), and x is the largest root of
//! x^4 - 2 I1 x^2 - 8 J x + I1^2 - 4 I2 (its roots are the four sums of the stretches with an even number of minus signs;
//! Hoger and Carlson, "Determination of the stretch and rotation in the polar decomposition of the deformation gradient",
//! Q. Appl. Math. 42, 1984), so the law is still a function of I1, I2 and J.

use crate::math::sqrt64;
use crate::membrane::Law;
use crate::vertex_block::{Columns, Vec3, cross, dot, transform};
use margoengine_physics_kernel_common::pinned::ln;

const COEFFICIENTS: [f64; 5] = [
    0.5,
    1.0 / 20.0,
    11.0 / 1050.0,
    19.0 / 7000.0,
    519.0 / 673750.0,
];

#[derive(Clone, Copy)]
struct Term {
    energy: f64,
    first: f64,
    second: f64,
}

#[derive(Clone, Copy)]
pub(crate) struct RubberLaw {
    inverse_links: f64,
    chain_scale: f64,
    transverse: f64,
    spread: f64,
    pressure: f64,
    bulk: f64,
    /// The network's Ge and 3 lm^2 (both 0 for the chain series); `chain_scale` is then its Gc.
    entangle: f64,
    lock: f64,
}

/// 1 / v and its slope, continued below `crushed` by its tangent there, (2 - v / crushed) / crushed. A stretch below
/// `crushed` then has a finite energy whose slope always pushes it back out. The network takes 1 / lock for it, half the
/// smallest stretch a cell that keeps its volume can reach (2 / lock, stretched equally two ways to its lock), so no
/// stretch the law allows is touched. The continuation is on the smallest stretch itself, not on J: the sum of the
/// stretches' products is negative in an inverted cell, and times any continuation of 1 / J it pulled the cell further in.
fn soft_reciprocal(v: f64, crushed: f64) -> [f64; 2] {
    if v >= crushed {
        return [1.0 / v, -1.0 / (v * v)];
    }
    [(2.0 - v / crushed) / crushed, -1.0 / (crushed * crushed)]
}

/// The smallest (signed) principal stretch: the least root of t^3 - x t^2 + P t - J, whose roots are the three. Newton's
/// method from below every root (Cauchy's bound), where the cubic is concave and rising, so the steps only climb.
fn smallest_stretch(x: f64, pairs: f64, j: f64) -> f64 {
    let size = |v: f64| if v < 0.0 { -v } else { v };
    let mut t = -(1.0 + size(x) + size(pairs) + size(j));
    for _ in 0..80 {
        let rise = (3.0 * t - 2.0 * x) * t + pairs;
        if !(rise > 0.0) {
            break;
        }
        let step = (((t - x) * t + pairs) * t - j) / rise;
        t -= step;
        if !(-step > 1e-15 * (1.0 + size(t))) {
            break;
        }
    }
    t
}

/// The sum x of the principal stretches with its derivatives by I1, I2 and J, first and second (11, 22, JJ, 12, 1J, 2J):
/// the largest root of the quartic above, by Newton's method from sqrt(3 I1), which is never below it and from where the
/// quartic is convex, so the steps only descend. The derivatives are the implicit ones, x_k = -f_k / f_x and
/// x_kl = -(f_kl + f_xk x_l + f_xl x_k + f_xx x_k x_l) / f_x. At a root that is not simple (two stretches at zero) they
/// are returned as zero.
fn stretch_sum(i1: f64, i2: f64, j: f64) -> (f64, [f64; 3], [f64; 6]) {
    let mut x = sqrt64(3.0 * i1.max(0.0));
    let slope = |x: f64| 4.0 * ((x * x - i1) * x - 2.0 * j);
    for _ in 0..40 {
        let rise = slope(x);
        if !(rise > 0.0) {
            break;
        }
        let step = (((x * x - 2.0 * i1) * x - 8.0 * j) * x + i1 * i1 - 4.0 * i2) / rise;
        x -= step;
        if !(step > 1e-15 * x) {
            break;
        }
    }
    let rise = slope(x);
    if !(rise > 1e-9 * x * x * x) {
        return (x, [0.0; 3], [0.0; 6]);
    }
    let d = [2.0 * (x * x - i1) / rise, 4.0 / rise, 8.0 * x / rise];
    // f_x1 = -4 x, f_x2 = 0, f_xJ = -8, f_xx = 12 x^2 - 4 I1 and f_11 = 2; every other second derivative of f is zero.
    let cross = [-4.0 * x, 0.0, -8.0];
    let bend = 12.0 * x * x - 4.0 * i1;
    let second = COMPONENTS.map(|(a, b)| {
        let own = if a == 0 && b == 0 { 2.0 } else { 0.0 };
        -(own + cross[a] * d[b] + cross[b] * d[a] + bend * d[a] * d[b]) / rise
    });
    (x, d, second)
}

impl RubberLaw {
    pub(crate) fn new(
        mu: f64,
        lambda: f64,
        locking_stretch: f64,
        transverse_fraction: f64,
        spread: f64,
    ) -> Self {
        if spread == 0.0 {
            // The network: `transverse_fraction` is the entanglements' share of the shear modulus, mu = 2 A'(3) + Ge with
            // A the chains' energy. Zero stress at rest needs the pressure 2 A'(3) (the entanglement sum's own rest stress
            // is zero), and a hydrostatic strain's second derivative, 36 A'' - 6 A' + 9 bulk + 6 Ge = 9 (lambda + 2 mu / 3),
            // gives the bulk.
            let lm2 = locking_stretch * locking_stretch;
            let entangle = mu * transverse_fraction;
            let gc = (mu - entangle) / (1.0 / 3.0 + 2.0 * lm2 / (3.0 * (lm2 - 1.0)));
            let lock = 3.0 * lm2;
            let [_, l1, l2] = (Law { mu: gc, entangle: 0.0, lock }).chain(3.0);
            let a1 = gc * (1.0 / 6.0 + lm2 * l1);
            return Self {
                inverse_links: 0.0,
                chain_scale: gc,
                transverse: 0.0,
                spread,
                pressure: 2.0 * a1,
                bulk: lambda + 2.0 * a1 - 4.0 * gc * lm2 * l2,
                entangle,
                lock,
            };
        }
        let inverse_links = 1.0 / (locking_stretch * locking_stretch);
        let rest = chain(3.0, inverse_links);
        let transverse = 0.5 * mu * transverse_fraction;
        let chain_scale = (0.5 * mu - transverse) / rest.first;
        let chain_rest = chain_scale * rest.first;
        let pressure = 2.0 * chain_rest + 4.0 * transverse;
        let bulk = lambda + 2.0 * chain_rest - 4.0 * chain_scale * rest.second
            + 16.0 * transverse / spread;
        Self {
            inverse_links,
            chain_scale,
            transverse,
            spread,
            pressure,
            bulk,
            entangle: 0.0,
            lock: 0.0,
        }
    }

    /// The network's value and derivatives; the second ones are the whole symmetric matrix (11, 22, JJ, 12, 1J, 2J).
    fn network(self, first: f64, second: f64, jacobian: f64) -> (f64, [f64; 3], [f64; 6]) {
        let lm2 = self.lock / 3.0;
        let sheet = Law { mu: self.chain_scale, entangle: 0.0, lock: self.lock };
        let [l, l1, l2] = sheet.chain(first);
        let [rest, _, _] = sheet.chain(3.0);
        let (x, dx, ddx) = stretch_sum(first, second, jacobian);
        // The entanglement sum B = x + T, T the sum of 1 / l_i, with P = (x^2 - I1) / 2 the sum of the stretches' products.
        let pairs = 0.5 * (x * x - first);
        let dp = [x * dx[0] - 0.5, x * dx[1], x * dx[2]];
        let gap = jacobian - 1.0;
        let e = self.entangle;
        // No stretch is crushed where `crushed` lies below every root of the stretches' cubic c: c <= 0, rising and concave.
        let crushed = 1.0 / self.lock;
        let c = ((crushed - x) * crushed + pairs) * crushed - jacobian;
        let open = c <= 0.0 && (3.0 * crushed - 2.0 * x) * crushed + pairs > 0.0 && 3.0 * crushed < x;
        let (sum, slope, mut curvature) = if open {
            // T = P / J, with its whole second derivative.
            let (k, k1, k2) = (1.0 / jacobian, -1.0 / (jacobian * jacobian), 2.0 / (jacobian * jacobian * jacobian));
            let curvature: [f64; 6] = core::array::from_fn(|n| {
                let (a, b) = COMPONENTS[n];
                let by_j = |c: usize| if c == 2 { k1 } else { 0.0 };
                let own = if a == 2 && b == 2 { pairs * k2 } else { 0.0 };
                e * (ddx[n] + (dx[a] * dx[b] + x * ddx[n]) * k + dp[a] * by_j(b) + dp[b] * by_j(a) + own)
            });
            (pairs * k, [dp[0] * k, dp[1] * k, dp[2] * k + pairs * k1], curvature)
        } else {
            // A crushed cell: with s the smallest stretch, N = x - s the others' sum and D = P - s N their product,
            // T = N / D + 1 / s, each reciprocal continued. s follows (x, P, J) through the cubic: its derivatives are
            // s^2, -s and 1 over c'(s). The block is left to the chains and the volume term here.
            let s = smallest_stretch(x, pairs, jacobian);
            let rise = (3.0 * s - 2.0 * x) * s + pairs;
            let (n, d) = (x - s, pairs - s * (x - s));
            let [q, q1] = soft_reciprocal(d, crushed);
            let [r, r1] = soft_reciprocal(s, crushed);
            let by_s = if rise > 1e-12 { (-q + n * q1 * (2.0 * s - x) + r1) / rise } else { 0.0 };
            let (tx, tp, tj) = (q - n * q1 * s + by_s * s * s, n * q1 - by_s * s, by_s);
            (n * q + r, [tx * dx[0] + tp * dp[0], tx * dx[1] + tp * dp[1], tx * dx[2] + tp * dp[2] + tj], [0.0; 6])
        };
        let value = self.chain_scale * ((first - 3.0) / 6.0 + lm2 * (l - rest))
            + e * (x + sum - 6.0)
            + (0.5 * self.bulk * gap - self.pressure) * gap;
        let derivative = [
            self.chain_scale * (1.0 / 6.0 + lm2 * l1) + e * (dx[0] + slope[0]),
            e * (dx[1] + slope[1]),
            self.bulk * gap - self.pressure + e * (dx[2] + slope[2]),
        ];
        curvature[0] += self.chain_scale * lm2 * l2;
        curvature[2] += self.bulk;
        (value, derivative, curvature)
    }

    pub(crate) fn valid(self) -> bool {
        self.bulk.is_finite() && self.bulk > 0.0
    }

    /// The law with `lambda` of its volume modulus taken off, for a cell whose particles hold that part of its bulk
    /// (vertex_block.rs, `mark_nodal_cells`). What is left, of the order of mu, keeps zero stress at rest and, with the
    /// particles' lambda, the small-strain Lamé parameters.
    pub(crate) fn without_bulk(mut self, lambda: f64) -> Self {
        self.bulk -= lambda;
        self
    }

    /// Value and first/second derivative with respect to I₁, I₂ and J.
    pub(crate) fn invariants(
        self,
        first: f64,
        second: f64,
        jacobian: f64,
    ) -> (f64, [f64; 3], [f64; 6]) {
        if self.lock > 0.0 {
            return self.network(first, second, jacobian);
        }
        let t1 = chain(first, self.inverse_links);
        let rest = chain(3.0, self.inverse_links).energy;
        let t2 = transverse(second, self.spread);
        let gap = jacobian - 1.0;
        let value = self.chain_scale * (t1.energy - rest)
            + self.transverse * t2.energy
            + (0.5 * self.bulk * gap - self.pressure) * gap;
        let derivative = [
            self.chain_scale * t1.first,
            self.transverse * t2.first,
            self.bulk * gap - self.pressure,
        ];
        let curvature = [
            self.chain_scale * t1.second,
            self.transverse * t2.second,
            self.bulk,
            0.0,
            0.0,
            0.0,
        ];
        (value, derivative, curvature)
    }
}

fn chain(invariant: f64, inverse_links: f64) -> Term {
    let ratio = invariant * inverse_links;
    let mut energy = 0.0;
    let mut first = 0.0;
    let mut second = 0.0;
    for k in (1..=COEFFICIENTS.len()).rev() {
        let coefficient = COEFFICIENTS[k - 1];
        energy = energy * ratio + coefficient;
        first = first * ratio + k as f64 * coefficient;
        if k >= 2 {
            second = second * ratio + (k * (k - 1)) as f64 * coefficient;
        }
    }
    Term {
        energy: invariant * energy,
        first,
        second: inverse_links * second,
    }
}

/// Continues the logarithm with its second-order Taylor polynomial below I₂ = 3. The
/// isochoric law is exact on I₂ ≥ 3. A collapsed element still has finite stresses.
fn transverse(invariant: f64, spread: f64) -> Term {
    let delta = invariant - 3.0;
    let q = delta / spread;
    if delta < 0.0 {
        return Term {
            energy: delta * (1.0 - q * 0.5),
            first: 1.0 - q,
            second: -1.0 / spread,
        };
    }
    let reciprocal = 1.0 / (1.0 + q);
    Term {
        energy: spread * ln(1.0 + q),
        first: reciprocal,
        second: -reciprocal * reciprocal / spread,
    }
}

pub(crate) const COMPONENTS: [(usize, usize); 6] = [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)];

/// I2's gradient by one corner's place (`shape` the corner's rest-shape gradient) and the block of its second
/// derivative that a corner's Newton step uses.
pub(crate) fn second_invariant_terms(f: Columns, cofactor: Columns, shape: Vec3) -> (Vec3, [f64; 6]) {
    let mut g2 = [0.0; 3];
    let mut h2 = [0.0; 6];
    for (column, a, b) in [(0, 1, 2), (1, 2, 0), (2, 0, 1)] {
        let u = [0, 1, 2].map(|axis| shape[a] * f[b][axis] - shape[b] * f[a][axis]);
        let g = cross(u, cofactor[column]);
        for axis in 0..3 {
            g2[axis] += 2.0 * g[axis];
        }
        let u2 = dot(u, u);
        for (k, (a, b)) in COMPONENTS.into_iter().enumerate() {
            h2[k] += 2.0 * ((if a == b { u2 } else { 0.0 }) - u[a] * u[b]);
        }
    }
    (g2, h2)
}

/// Per-vertex energy derivative. F is affine and both its determinant and cofactor are affine in a single vertex update.
pub(crate) fn vertex_terms(
    law: RubberLaw,
    f: Columns,
    cofactor: Columns,
    shape: Vec3,
) -> (Vec3, [f64; 6]) {
    let i1 = f.iter().map(|&axis| dot(axis, axis)).sum();
    let i2 = cofactor.iter().map(|&axis| dot(axis, axis)).sum();
    let j = dot(f[0], cofactor[0]);
    let (_, s, h) = law.invariants(i1, i2, j);
    let g1 = transform(f, shape).map(|value| 2.0 * value);
    let gj = transform(cofactor, shape);
    let (g2, h2) = second_invariant_terms(f, cofactor, shape);

    let volume = 2.0 * dot(shape, shape);
    let grad = [0, 1, 2].map(|i| s[0] * g1[i] + s[1] * g2[i] + s[2] * gj[i]);
    // The network's second derivatives go in whole where they are positive semidefinite (every principal minor), which
    // makes the block the exact Hessian; elsewhere, and for the chain series, the diagonal's positive part stands in.
    let whole = law.lock > 0.0
        && h[0] >= 0.0
        && h[1] >= 0.0
        && h[2] >= 0.0
        && h[0] * h[1] >= h[3] * h[3]
        && h[0] * h[2] >= h[4] * h[4]
        && h[1] * h[2] >= h[5] * h[5]
        && h[0] * (h[1] * h[2] - h[5] * h[5]) - h[3] * (h[3] * h[2] - h[5] * h[4]) + h[4] * (h[3] * h[5] - h[1] * h[4]) >= 0.0;
    let slopes = [g1, g2, gj];
    // Take the tangent majorizer of the concave transverse energy. Its dropped term is negative semidefinite.
    let block = core::array::from_fn(|component| {
        let (a, b) = COMPONENTS[component];
        // Both slopes are positive for the chain series; the network's are held at zero where they are not.
        let isotropic = if a == b { s[0].max(0.0) * volume } else { 0.0 };
        let curved = if whole {
            COMPONENTS.into_iter().enumerate().map(|(n, (k, l))| {
                h[n] * if k == l { slopes[k][a] * slopes[k][b] } else { slopes[k][a] * slopes[l][b] + slopes[l][a] * slopes[k][b] }
            }).sum()
        } else {
            h[0].max(0.0) * g1[a] * g1[b] + h[2].max(0.0) * gj[a] * gj[b]
        };
        isotropic + s[1].max(0.0) * h2[component] + curved
    });
    (grad, block)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derivatives_and_lame_constants_at_rest() {
        let (mu, lambda) = (9000.0, 45000.0);
        let law = RubberLaw::new(mu, lambda, 4.0, 0.37, 3.0);
        assert!(law.valid());
        let (energy, p, h) = law.invariants(3.0, 3.0, 1.0);
        assert_eq!(energy, 0.0);
        assert!((2.0 * p[0] + 4.0 * p[1] + p[2]).abs() < 16.0 * f64::EPSILON * mu);
        assert!((2.0 * p[0] + 2.0 * p[1] - mu).abs() < 16.0 * f64::EPSILON * mu);
        assert!(
            (4.0 * h[0] + 16.0 * h[1] + h[2] - 2.0 * p[0] - lambda).abs()
                < 16.0 * f64::EPSILON * lambda
        );
    }

    #[test]
    fn network_rest_state_stretch_sum_and_slopes() {
        let (mu, lambda) = (4.0e5, 4.0e7);
        let law = RubberLaw::new(mu, lambda, 5.1, 0.4, 0.0);
        assert!(law.valid());
        let (energy, p, _) = law.invariants(3.0, 3.0, 1.0);
        assert!(energy.abs() < 1e-9);
        assert!((2.0 * p[0] + 4.0 * p[1] + p[2]).abs() < 64.0 * f64::EPSILON * mu);
        assert!((2.0 * p[0] + 2.0 * p[1] - mu).abs() < 64.0 * f64::EPSILON * mu);
        // Stretches (l1, l2, l3) through their invariants: the sum comes back, and the slopes are the energy's.
        let invariants = |l: [f64; 3]| {
            let [a, b, c] = l.map(|v| v * v);
            [a + b + c, a * b + b * c + a * c, l[0] * l[1] * l[2]]
        };
        // The last four are crushed or inverted: there the block leaves the entanglements out, so only the slopes are held.
        for l in [[2.0, 0.8, 0.7], [6.5, 0.4, 0.39], [1.0, 1.0, 1.0], [0.3, 0.2, 0.5], [1.5, 1.2, -0.2], [1.2, 0.9, 0.005], [0.6, 0.3, 0.004], [3.0, 1.1, -0.9]] {
            let open = l.iter().all(|&v| v >= 1.0 / law.lock);
            let [i1, i2, j] = invariants(l);
            let (x, _, _) = stretch_sum(i1, i2, j);
            assert!((x - (l[0] + l[1] + l[2])).abs() < 1e-12 * x.abs().max(1.0), "{l:?}: {x}");
            let inputs = [i1, i2, j];
            let (energy, derivative, curvature) = law.invariants(i1, i2, j);
            if open {
                let (chains, _, _) = RubberLaw { entangle: 0.0, ..law }.invariants(i1, i2, j);
                let sum: f64 = l.iter().map(|&v| v + 1.0 / v - 2.0).sum();
                assert!((energy - chains - law.entangle * sum).abs() < 1e-9 * energy.abs().max(mu), "{l:?}: {energy}");
            }
            for axis in 0..3 {
                let step = 1e-6 * inputs[axis].abs().max(1e-3);
                let (mut lower, mut upper) = (inputs, inputs);
                lower[axis] -= step;
                upper[axis] += step;
                let (e0, p0, _) = law.invariants(lower[0], lower[1], lower[2]);
                let (e1, p1, _) = law.invariants(upper[0], upper[1], upper[2]);
                let measured = (e1 - e0) / (2.0 * step);
                assert!((measured - derivative[axis]).abs() < 1e-5 * derivative[axis].abs().max(mu), "{l:?} axis {axis}: {measured} vs {}", derivative[axis]);
                for (n, (a, b)) in COMPONENTS.into_iter().enumerate() {
                    for (row, column) in [(a, b), (b, a)] {
                        if open && column == axis {
                            let tangent = (p1[row] - p0[row]) / (2.0 * step);
                            assert!((tangent - curvature[n]).abs() < 1e-4 * curvature[n].abs().max(mu), "{l:?} second {row}{column}: {tangent} vs {}", curvature[n]);
                        }
                    }
                }
            }
        }
        // Small-strain Lamé parameters: a hydrostatic strain's energy is 9 (lambda + 2 mu / 3) e^2 / 2.
        let e = 1e-4;
        let [i1, i2, j] = invariants([1.0 + e; 3]);
        let energy = law.invariants(i1, i2, j).0;
        let exact = 4.5 * (lambda + 2.0 * mu / 3.0) * e * e;
        assert!((energy - exact).abs() < 1e-3 * exact, "{energy} vs {exact}");
    }

    #[test]
    fn chain_series_is_arruda_boyce_to_its_truncation_order() {
        // KB-SOFT-ABCOEFF1: the fourth coefficient read 19 / 7050 for Arruda and Boyce's 19 / 7000 (1993, eq. 23). The
        // series is the chain slope W'(I1) = (1/2) L^-1(x) / (3 x), x^2 = I1 / (3 lm^2), with L(y) = coth y - 1/y the
        // Langevin function, expanded to x^8; its first omitted term is (1/2) (43733439 / 21896875) / 3 x^10 < x^10 / 2.
        // At x = 0.1 that is under 5e-11, while the wrong coefficient moved the slope by 4 (19/7000 - 19/7050) (3 x^2)^3,
        // 2.1e-9. The exact L^-1 is Newton's method on L(y) = x from y = 3 x.
        for x in [0.05_f64, 0.1] {
            let mut y = 3.0 * x;
            for _ in 0..60 {
                let (c, s) = (y.cosh() / y.sinh(), y.sinh());
                let step = (c - 1.0 / y - x) / (1.0 / (y * y) - 1.0 / (s * s));
                y -= step;
                if step.abs() < 1e-17 {
                    break;
                }
            }
            let exact = 0.5 * y / (3.0 * x);
            let series = chain(3.0 * x * x, 1.0).first;
            assert!((series - exact).abs() < x.powi(10), "x {x}: series {series}, exact {exact}");
        }
    }

    #[test]
    fn large_stretch_and_collapsed_inversion_have_consistent_derivatives() {
        let law = RubberLaw::new(6000.0, 60000.0, 4.2, 0.2, 3.0);
        for [i1, i2, jacobian] in [[29.0, 43.0, 1.0], [1.0, 0.1, -0.02], [3.45, 3.0, 0.25]] {
            let (_, derivative, curvature) = law.invariants(i1, i2, jacobian);
            let inputs = [i1, i2, jacobian];
            for axis in 0..3 {
                let step = 2e-5;
                let mut lower = inputs;
                let mut upper = inputs;
                lower[axis] -= step;
                upper[axis] += step;
                let (e0, p0, _) = law.invariants(lower[0], lower[1], lower[2]);
                let (e1, p1, _) = law.invariants(upper[0], upper[1], upper[2]);
                let measured = (e1 - e0) / (2.0 * step);
                let tangent = (p1[axis] - p0[axis]) / (2.0 * step);
                assert!(
                    (measured - derivative[axis]).abs() < 2e-5 * derivative[axis].abs().max(1.0)
                );
                assert!((tangent - curvature[axis]).abs() < 2e-5 * curvature[axis].abs().max(1.0));
            }
        }
    }
}
