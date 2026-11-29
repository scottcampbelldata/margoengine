// A floating origin (KB-PHYS-POSEROUND1). An f32 pose a kilometre out moves only in whole units of its last place, 6.1e-5 m, so
// every substep's move there rounds, and a box riding a deck at 17 m/s falls back along it 0.47 m a minute. Moving the world's
// zero to where the scene is keeps every pose in the binades near zero, where the same move rounds a thousand times finer.
//
// `shift_origin` subtracts one offset from every stored world place and touches nothing else: no wake, no move mark, no event,
// no sleep timer. x - d is exact when d is a whole multiple of x's last place and the result lies in x's binade or a lower one
// (Goldberg, "What Every Computer Scientist Should Know About Floating-Point Arithmetic", ACM Computing Surveys 23(1), 1991,
// on Sterbenz's lemma and exact subtraction), which holds for every word that moves toward the new zero by a grain that is a
// power of two at least its last place. A word that moves outward into a higher binade rounds once: a pose to nearest, a box's
// ends outward (min down, max up), so every box still holds its shape and every node of the tree its children's boxes, as a
// directed rounding is monotone and commutes with min and max. Only then can the sorted lists of the sweep meet ends that
// now touch, and those colliders' ends walk to their places as a step's moved ends do (broad.rs `walk`); the tree meets them
// (tree.rs `tree_meet`). Each difference is taken in doubles with its exact error (Knuth's two-sum: plus and minus only, as
// the head of lib.rs asks), so whether it was exact, and which way a rounding goes, is decided on the exact value.
//
// Shifted: what a world place is (`SHIFTED`), a pulley's two ground points and a begun rack's starting centre (couplings).
// Kept: rotations, speeds, forces, every impulse and warm start, anchors and arms (body frames), separations, ranks, pairs,
// islands, sleep, shapes (their own frames), paths (A's frame), events. JOINT_SCRATCH holds the bodies' poses at a substep's
// start (joints.rs `LockStart`), but the substep's first refresh writes them before anything reads them, so no step carries
// one from before a shift. Call it between steps only.
use crate::couplings::{Coupling, PULLEY, RACK_AND_PINION};
use crate::layout::*;
use crate::world::World;

/// The f32 columns that hold a world place, x of each three: a body's pose, its pose before the step, its centre of mass and a
/// kinematic body's target; a collider's fat box; the ends of the sweep's lists; the tree's boxes; a contact's point.
pub const SHIFTED: [usize; 10] =
    [POSITION_X, PREVIOUS_X, CENTER_X, TARGET_X, FAT_MIN_X, FAT_MAX_X, ENDPOINT_VALUE_X, TREE_MIN_X, TREE_MAX_X, CONTACT_X];

/// How a shifted word rounds when x - d is not exact.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Round {
    Nearest,
    Down,
    Up,
}

/// The next f32 above or below a finite one (an f32 at the top of the range stays, as an infinite box end would).
#[inline(never)]
fn step_toward(r: f32, up: bool) -> f32 {
    if r.is_nan() || r.is_infinite() {
        return r;
    }
    if r == 0.0 {
        let tiny = f32::from_bits(1);
        return if up { tiny } else { -tiny };
    }
    let bits = r.to_bits();
    let away = (r > 0.0) == up;
    let next = f32::from_bits(if away { bits + 1 } else { bits - 1 });
    if next.is_infinite() { r } else { next }
}

/// x - d rounded as asked, and whether it was exact. The difference is taken in doubles, s with its exact error e
/// (s + e = x - d, Knuth's two-sum), so the f32 nearest s and the side the exact value lies on decide the rounding.
#[inline(never)]
fn shifted(x: f32, d: f64, round: Round) -> (f32, bool) {
    let a = x as f64;
    let s = a - d;
    let virtual_a = s + d;
    let virtual_d = virtual_a - s;
    let e = (a - virtual_a) + (-d - (-virtual_d));
    let r = s as f32;
    let rs = r as f64;
    let exact = rs == s && e == 0.0;
    if exact {
        return (r, true);
    }
    let r = match round {
        Round::Nearest => r,
        Round::Down => {
            if rs > s || (rs == s && e < 0.0) {
                step_toward(r, false)
            } else {
                r
            }
        }
        Round::Up => {
            if rs < s || (rs == s && e > 0.0) {
                step_toward(r, true)
            } else {
                r
            }
        }
    };
    (r, false)
}

impl World {
    /// Where the world's zero lies in the scene, in metres (`Header::origin`).
    pub fn origin(&self) -> [f64; 3] {
        let w = self.header().origin;
        let word = |k: usize| f64::from_bits(w[2 * k] as u64 | (w[2 * k + 1] as u64) << 32);
        [word(0), word(1), word(2)]
    }

    fn set_origin(&mut self, o: [f64; 3]) {
        let mut w = [0u32; 6];
        for k in 0..3 {
            let bits = o[k].to_bits();
            w[2 * k] = bits as u32;
            w[2 * k + 1] = (bits >> 32) as u32;
        }
        self.header_mut().origin = w;
    }

    /// Subtracts `rows` words of column `column` by `d`, rounding as `round` says when not exact. Returns the words that were not.
    #[inline(never)]
    fn shift_words(&mut self, column: usize, rows: usize, d: f64, round: Round) -> u32 {
        let mut inexact = 0;
        let data = self.f(column);
        for at in 0..rows {
            self.in_rows(column, at);
            let (value, exact) = shifted(unsafe { *data.add(at) }, d, round);
            unsafe { *data.add(at) = value };
            inexact += !exact as u32;
        }
        inexact
    }

    /// Moves the world's zero by `d` metres, so the scene's place of every world word is the same: each world place in the
    /// world goes down by `d` and `origin` up by it. Returns how many words were not exact (0 for a whole-grain shift toward
    /// the bodies, see the head of this file). Between steps only.
    #[inline(never)]
    pub fn shift_origin(&mut self, d: [f64; 3]) -> u32 {
        let header = self.header();
        let (bodies, colliders, endpoints, tree, contacts) = (
            header.rows as usize,
            header.collider_rows as usize,
            header.endpoints as usize,
            header.tree_used as usize,
            header.pair_rows as usize * MANIFOLD,
        );
        let mut inexact = 0;
        for k in 0..3 {
            if d[k] == 0.0 {
                continue;
            }
            for column in [POSITION_X, PREVIOUS_X, CENTER_X, TARGET_X] {
                inexact += self.shift_words(column + k, bodies, d[k], Round::Nearest);
            }
            inexact += self.shift_words(CONTACT_X + k, contacts, d[k], Round::Nearest);
            inexact += self.shift_words(TREE_MIN_X + k, tree, d[k], Round::Down);
            inexact += self.shift_words(TREE_MAX_X + k, tree, d[k], Round::Up);
            // A box end that rounds marks its collider, so its ends find their places in the sweep's lists below.
            for (column, round) in [(FAT_MIN_X, Round::Down), (FAT_MAX_X, Round::Up)] {
                for c in 0..colliders {
                    let (value, exact) = shifted(self.s(column + k, c), d[k], round);
                    self.set_s(column + k, c, value);
                    if !exact {
                        inexact += 1;
                        let state = self.uu(COLLIDER_STATE, c);
                        if state & IN_BROAD != 0 {
                            self.set_u(COLLIDER_STATE, c, state | MOVED);
                        }
                    }
                }
            }
            // The lists hold copies of the box ends, min ends at even ids: the same rounding keeps each equal to its end.
            for at in 0..endpoints {
                let round = if self.uu(ENDPOINT_ID_X + k, at) & 1 == 0 { Round::Down } else { Round::Up };
                let (value, exact) = shifted(self.s(ENDPOINT_VALUE_X + k, at), d[k], round);
                self.set_s(ENDPOINT_VALUE_X + k, at, value);
                inexact += !exact as u32;
            }
        }
        inexact += self.shift_couplings(d);
        // Ends that rounded may now touch ends they did not: they walk, or meet the tree, as a step's moved boxes do.
        if inexact > 0 {
            let tree = self.header().broad_kind == 1;
            for c in 0..colliders {
                let state = self.uu(COLLIDER_STATE, c);
                if state & MOVED == 0 {
                    continue;
                }
                self.set_u(COLLIDER_STATE, c, state & !MOVED);
                if tree {
                    self.tree_meet(c);
                } else {
                    let id = (c as u32) << 1;
                    for axis in 0..3 {
                        self.walk(axis, id | 1);
                        self.walk(axis, id);
                    }
                }
            }
        }
        let o = self.origin();
        self.set_origin([o[0] + d[0], o[1] + d[1], o[2] + d[2]]);
        inexact
    }

    /// A pulley's ground points and a begun rack's starting centre are world places in the couplings' words.
    fn shift_couplings(&mut self, d: [f64; 3]) -> u32 {
        let mut inexact = 0;
        for slot in 0..self.header().coupling_rows as usize {
            let at = unsafe { self.f(COUPLINGS).add(slot * COUPLING_WORDS as usize) as *mut Coupling };
            let mut c = unsafe { *at };
            let mut shift = |p: &mut [f32; 3]| {
                for k in 0..3 {
                    let (value, exact) = shifted(p[k], d[k], Round::Nearest);
                    p[k] = value;
                    inexact += !exact as u32;
                }
            };
            if c.kind == PULLEY {
                shift(&mut c.ground_a);
                shift(&mut c.ground_b);
            } else if c.kind == RACK_AND_PINION && c.indexed != 0 {
                shift(&mut c.anchor_b);
            } else {
                continue;
            }
            unsafe { *at = c };
        }
        inexact
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_difference_rounds_on_its_exact_value() {
        assert_eq!(shifted(1000.25, 992.0, Round::Nearest), (8.25, true));
        // 0.3 - 1000 lies between two f32s 6.1e-5 apart: down, up and nearest each pick theirs, and none is exact.
        let (down, a) = shifted(0.3, 1000.0, Round::Down);
        let (up, b) = shifted(0.3, 1000.0, Round::Up);
        let truth = 0.3f32 as f64 - 1000.0;
        assert!(!a && !b);
        assert!((down as f64) < truth && (up as f64) > truth);
        assert_eq!(step_toward(down, true), up);
        // An offset whose difference a double cannot hold: the error term decides the side.
        let d = 1.0e20 + 4096.0;
        let (down, _) = shifted(1.0, d, Round::Down);
        let (up, _) = shifted(1.0, d, Round::Up);
        assert!(down < up);
        assert_eq!(step_toward(0.0, true), f32::from_bits(1));
        assert_eq!(step_toward(-1.0, true), -1.0f32 + f32::EPSILON / 2.0);
    }
}
