//! Density that the closed `walls` faces lend a particle: the Poly6 kernel integrated over the solid past each face,
//! the continuous form of Harada et al. 2007's wall weight function. A lone face is a half-space, exact in closed form.
//! Faces on two or three axes overlap near an edge or corner of the box, so the union of their half-spaces is summed by
//! inclusion and exclusion; the quarter- and eighth-space terms take the depth integral in closed form and the rest
//! with tensor Gauss-Legendre quadrature (8 points a direction, about 1e-8 against the exact quarter and eighth).
//! Lengths are in kernel supports. The gradient is with respect to the particle position, also per support.

use crate::vector::{Vec3, ZERO, sqrt};

const POLY6: f64 = 315.0 / (64.0 * core::f64::consts::PI);
// Gauss-Legendre 8-point abscissae and weights on [-1, 1], written out: the kernel module may hold no static data.
#[inline(never)]
fn gauss(low: f64, high: f64, mut f: impl FnMut(f64) -> f64) -> f64 {
    if high <= low {
        return 0.0;
    }
    let m = 0.5 * (low + high);
    let r = 0.5 * (high - low);
    let mut pair = |x: f64, w: f64| w * (f(m - r * x) + f(m + r * x));
    let sum = pair(0.183_434_642_495_649_8, 0.362_683_783_378_362)
        + pair(0.525_532_409_916_329, 0.313_706_645_877_887_3)
        + pair(0.796_666_477_413_626_7, 0.222_381_034_453_374_5)
        + pair(0.960_289_856_497_536_3, 0.101_228_536_290_376_3);
    sum * r
}

/// A face's depth grows as the point moves away from it: +1 along the axis for the lower face, −1 for the upper.
fn sign(side: usize) -> f64 {
    if side == 0 { 1.0 } else { -1.0 }
}

fn root(value: f64) -> f64 {
    sqrt(value.max(0.0))
}

/// Integral of (1 - r²)³ along a whole chord through the ball at squared radial offset 1 - `a`: (32/35) a^(7/2).
fn chord(a: f64) -> f64 {
    if a <= 0.0 {
        0.0
    } else {
        32.0 / 35.0 * a * a * a * sqrt(a)
    }
}

/// Integral of (a - z²)³ for z from `c` to the ball's surface √a.
fn tail(a: f64, c: f64) -> f64 {
    if a <= c * c {
        return 0.0;
    }
    let antiderivative = |z: f64| {
        let z2 = z * z;
        z * (a * a * a - a * a * z2 + 0.6 * a * z2 * z2 - z2 * z2 * z2 / 7.0)
    };
    antiderivative(sqrt(a)) - antiderivative(c)
}

/// The half-space past a face at depth `d`: 1/2 − (315/256)(d − 4d³/3 + 6d⁵/5 − 4d⁷/7 + d⁹/9), and its d-derivative.
fn half(d: f64) -> (f64, f64) {
    if d >= 1.0 {
        return (0.0, 0.0);
    }
    let d2 = d * d;
    let primitive = d * (1.0 + d2 * (-4.0 / 3.0 + d2 * (1.2 + d2 * (-4.0 / 7.0 + d2 / 9.0))));
    let remainder = 1.0 - d2;
    let r2 = remainder * remainder;
    (0.5 - 315.0 / 256.0 * primitive, -315.0 / 256.0 * r2 * r2)
}

/// The quarter-space past two faces on different axes at depths `a` and `b`, and its derivatives in a and b.
#[inline(never)]
fn quarter(a: f64, b: f64) -> (f64, f64, f64) {
    if a * a + b * b >= 1.0 {
        return (0.0, 0.0, 0.0);
    }
    let value = gauss(a, root(1.0 - b * b), |x| {
        gauss(b, root(1.0 - x * x), |y| chord(1.0 - x * x - y * y))
    });
    let along_a = gauss(b, root(1.0 - a * a), |y| chord(1.0 - a * a - y * y));
    let along_b = gauss(a, root(1.0 - b * b), |x| chord(1.0 - x * x - b * b));
    (POLY6 * value, -POLY6 * along_a, -POLY6 * along_b)
}

/// The eighth-space past three faces on the three axes, and its derivative in `a` (the others by symmetry).
#[inline(never)]
fn eighth(a: f64, b: f64, c: f64) -> f64 {
    if a * a + b * b + c * c >= 1.0 {
        return 0.0;
    }
    POLY6
        * gauss(a, root(1.0 - b * b - c * c), |x| {
            gauss(b, root(1.0 - x * x - c * c), |y| {
                tail(1.0 - x * x - y * y, c)
            })
        })
}

#[inline(never)]
fn eighth_slope(a: f64, b: f64, c: f64) -> f64 {
    if a * a + b * b + c * c >= 1.0 {
        return 0.0;
    }
    -POLY6
        * gauss(b, root(1.0 - a * a - c * c), |y| {
            tail(1.0 - a * a - y * y, c)
        })
}

/// Wall density at `point` and its gradient, both per support `h`, from the faces set in the `walls` mask
/// (bit 2·axis the lower face, 2·axis + 1 the upper). A point past a face counts as on it.
pub fn density(point: Vec3, lower: Vec3, upper: Vec3, h: f64, walls: u32) -> (f64, Vec3) {
    // One face per axis can reach a point unless the box is under two supports wide; two faces of one axis bound
    // disjoint half-spaces and never overlap, so the overlap terms pair faces on different axes only.
    let mut depth = [[1.0_f64; 2]; 3];
    let mut any = false;
    for axis in 0..3 {
        if walls & (1 << (2 * axis)) != 0 {
            depth[axis][0] = ((point[axis] - lower[axis]) / h).max(0.0);
        }
        if walls & (1 << (2 * axis + 1)) != 0 {
            depth[axis][1] = ((upper[axis] - point[axis]) / h).max(0.0);
        }
        any |= depth[axis][0] < 1.0 || depth[axis][1] < 1.0;
    }
    if !any {
        return (0.0, ZERO);
    }
    let mut value = 0.0;
    let mut slope = ZERO;
    for axis in 0..3 {
        for side in 0..2 {
            let (w, dw) = half(depth[axis][side]);
            value += w;
            slope[axis] += sign(side) * dw;
        }
    }
    for first in 0..3 {
        for second in first + 1..3 {
            for s1 in 0..2 {
                for s2 in 0..2 {
                    let (q, qa, qb) = quarter(depth[first][s1], depth[second][s2]);
                    value -= q;
                    slope[first] -= sign(s1) * qa;
                    slope[second] -= sign(s2) * qb;
                }
            }
        }
    }
    for sx in 0..2 {
        for sy in 0..2 {
            for sz in 0..2 {
                let (a, b, c) = (depth[0][sx], depth[1][sy], depth[2][sz]);
                value += eighth(a, b, c);
                slope[0] += sign(sx) * eighth_slope(a, b, c);
                slope[1] += sign(sy) * eighth_slope(b, a, c);
                slope[2] += sign(sz) * eighth_slope(c, a, b);
            }
        }
    }
    (value, slope)
}
