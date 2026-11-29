// Lanes: the contact solve's arithmetic written once, for one pair (`f32`) and for four pairs side by side (`F4`).
//
// Every operation here is one correctly rounded IEEE 754 operation a lane, or a choice between two values by a compare: plus,
// minus, times, divide, square root, the sign bit and a select. A lane's result is then a function of that lane's inputs alone,
// the same bits whether it runs as an `f32`, as one of four in a Wasm `v128` (the SIMD and threads builds), or as one of four in
// an array (the scalar Wasm build and native code). No fused multiply-add, no relaxed SIMD, and none of Wasm's `min` and `max`,
// whose answer on a NaN or on zeros of two signs is not the compare's: a larger or smaller value is always chosen by `select`.
// A branch of the one-pair code is a select here, so a lane that takes the other side of it computes the same value as the
// branch would have.
use crate::math::{sqrt, V3};

/// A value in every lane.
pub trait Lane: Copy {
    /// One truth value a lane.
    type Mask: Copy;
    /// How many pairs run side by side.
    const WIDTH: usize;
    fn splat(value: f32) -> Self;
    /// Lane `i` holds `of(i)`.
    fn from_fn(of: impl FnMut(usize) -> f32) -> Self;
    fn lane(self, i: usize) -> f32;
    fn add(self, o: Self) -> Self;
    fn sub(self, o: Self) -> Self;
    fn mul(self, o: Self) -> Self;
    fn div(self, o: Self) -> Self;
    fn sqrt(self) -> Self;
    fn neg(self) -> Self;
    fn abs(self) -> Self;
    fn gt(self, o: Self) -> Self::Mask;
    fn ge(self, o: Self) -> Self::Mask;
    fn lt(self, o: Self) -> Self::Mask;
    fn le(self, o: Self) -> Self::Mask;
    fn ne(self, o: Self) -> Self::Mask;
    /// `yes` where the mask holds, `no` elsewhere.
    fn select(mask: Self::Mask, yes: Self, no: Self) -> Self;
    fn mask(value: bool) -> Self::Mask;
    fn mask_from_fn(of: impl FnMut(usize) -> bool) -> Self::Mask;
    fn and(a: Self::Mask, b: Self::Mask) -> Self::Mask;
    fn or(a: Self::Mask, b: Self::Mask) -> Self::Mask;
    fn not(a: Self::Mask) -> Self::Mask;
    fn any(a: Self::Mask) -> bool;
    fn test(a: Self::Mask, i: usize) -> bool;
}

impl Lane for f32 {
    type Mask = bool;
    const WIDTH: usize = 1;
    #[inline(always)]
    fn splat(value: f32) -> Self {
        value
    }
    #[inline(always)]
    fn from_fn(mut of: impl FnMut(usize) -> f32) -> Self {
        of(0)
    }
    #[inline(always)]
    fn lane(self, _: usize) -> f32 {
        self
    }
    #[inline(always)]
    fn add(self, o: Self) -> Self {
        self + o
    }
    #[inline(always)]
    fn sub(self, o: Self) -> Self {
        self - o
    }
    #[inline(always)]
    fn mul(self, o: Self) -> Self {
        self * o
    }
    #[inline(always)]
    fn div(self, o: Self) -> Self {
        self / o
    }
    #[inline(always)]
    fn sqrt(self) -> Self {
        sqrt(self)
    }
    #[inline(always)]
    fn neg(self) -> Self {
        -self
    }
    #[inline(always)]
    fn abs(self) -> Self {
        f32::from_bits(self.to_bits() & 0x7fff_ffff)
    }
    #[inline(always)]
    fn gt(self, o: Self) -> bool {
        self > o
    }
    #[inline(always)]
    fn ge(self, o: Self) -> bool {
        self >= o
    }
    #[inline(always)]
    fn lt(self, o: Self) -> bool {
        self < o
    }
    #[inline(always)]
    fn le(self, o: Self) -> bool {
        self <= o
    }
    #[inline(always)]
    fn ne(self, o: Self) -> bool {
        self != o
    }
    #[inline(always)]
    fn select(mask: bool, yes: Self, no: Self) -> Self {
        if mask { yes } else { no }
    }
    #[inline(always)]
    fn mask(value: bool) -> bool {
        value
    }
    #[inline(always)]
    fn mask_from_fn(mut of: impl FnMut(usize) -> bool) -> bool {
        of(0)
    }
    #[inline(always)]
    fn and(a: bool, b: bool) -> bool {
        a & b
    }
    #[inline(always)]
    fn or(a: bool, b: bool) -> bool {
        a | b
    }
    #[inline(always)]
    fn not(a: bool) -> bool {
        !a
    }
    #[inline(always)]
    fn any(a: bool) -> bool {
        a
    }
    #[inline(always)]
    fn test(a: bool, _: usize) -> bool {
        a
    }
}

/// Four lanes: a Wasm `v128` where the build has SIMD.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod four {
    use super::Lane;
    use core::arch::wasm32::*;

    #[derive(Clone, Copy)]
    pub struct F4(v128);
    #[derive(Clone, Copy)]
    pub struct M4(v128);

    impl Lane for F4 {
        type Mask = M4;
        const WIDTH: usize = 4;
        #[inline(always)]
        fn splat(value: f32) -> Self {
            F4(f32x4_splat(value))
        }
        #[inline(always)]
        fn from_fn(mut of: impl FnMut(usize) -> f32) -> Self {
            let (a, b, c, d) = (of(0), of(1), of(2), of(3));
            F4(f32x4(a, b, c, d))
        }
        #[inline(always)]
        fn lane(self, i: usize) -> f32 {
            match i {
                0 => f32x4_extract_lane::<0>(self.0),
                1 => f32x4_extract_lane::<1>(self.0),
                2 => f32x4_extract_lane::<2>(self.0),
                _ => f32x4_extract_lane::<3>(self.0),
            }
        }
        #[inline(always)]
        fn add(self, o: Self) -> Self {
            F4(f32x4_add(self.0, o.0))
        }
        #[inline(always)]
        fn sub(self, o: Self) -> Self {
            F4(f32x4_sub(self.0, o.0))
        }
        #[inline(always)]
        fn mul(self, o: Self) -> Self {
            F4(f32x4_mul(self.0, o.0))
        }
        #[inline(always)]
        fn div(self, o: Self) -> Self {
            F4(f32x4_div(self.0, o.0))
        }
        #[inline(always)]
        fn sqrt(self) -> Self {
            F4(f32x4_sqrt(self.0))
        }
        #[inline(always)]
        fn neg(self) -> Self {
            F4(f32x4_neg(self.0))
        }
        #[inline(always)]
        fn abs(self) -> Self {
            F4(f32x4_abs(self.0))
        }
        #[inline(always)]
        fn gt(self, o: Self) -> M4 {
            M4(f32x4_gt(self.0, o.0))
        }
        #[inline(always)]
        fn ge(self, o: Self) -> M4 {
            M4(f32x4_ge(self.0, o.0))
        }
        #[inline(always)]
        fn lt(self, o: Self) -> M4 {
            M4(f32x4_lt(self.0, o.0))
        }
        #[inline(always)]
        fn le(self, o: Self) -> M4 {
            M4(f32x4_le(self.0, o.0))
        }
        #[inline(always)]
        fn ne(self, o: Self) -> M4 {
            M4(f32x4_ne(self.0, o.0))
        }
        #[inline(always)]
        fn select(mask: M4, yes: Self, no: Self) -> Self {
            F4(v128_bitselect(yes.0, no.0, mask.0))
        }
        #[inline(always)]
        fn mask(value: bool) -> M4 {
            M4(u32x4_splat(if value { u32::MAX } else { 0 }))
        }
        #[inline(always)]
        fn mask_from_fn(mut of: impl FnMut(usize) -> bool) -> M4 {
            let bits = |on: bool| if on { u32::MAX } else { 0 };
            let (a, b, c, d) = (bits(of(0)), bits(of(1)), bits(of(2)), bits(of(3)));
            M4(u32x4(a, b, c, d))
        }
        #[inline(always)]
        fn and(a: M4, b: M4) -> M4 {
            M4(v128_and(a.0, b.0))
        }
        #[inline(always)]
        fn or(a: M4, b: M4) -> M4 {
            M4(v128_or(a.0, b.0))
        }
        #[inline(always)]
        fn not(a: M4) -> M4 {
            M4(v128_not(a.0))
        }
        #[inline(always)]
        fn any(a: M4) -> bool {
            v128_any_true(a.0)
        }
        #[inline(always)]
        fn test(a: M4, i: usize) -> bool {
            u32x4_bitmask(a.0) >> i & 1 != 0
        }
    }
}

/// Four lanes as an array, each lane the `f32` operation: the scalar Wasm build and native code.
#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod four {
    use super::Lane;

    #[derive(Clone, Copy)]
    pub struct F4([f32; 4]);
    #[derive(Clone, Copy)]
    pub struct M4([bool; 4]);

    macro_rules! each {
        ($a:expr, $b:expr, $op:ident) => {
            core::array::from_fn(|i| <f32 as Lane>::$op($a.0[i], $b.0[i]))
        };
    }

    impl Lane for F4 {
        type Mask = M4;
        const WIDTH: usize = 4;
        #[inline(always)]
        fn splat(value: f32) -> Self {
            F4([value; 4])
        }
        #[inline(always)]
        fn from_fn(of: impl FnMut(usize) -> f32) -> Self {
            F4(core::array::from_fn(of))
        }
        #[inline(always)]
        fn lane(self, i: usize) -> f32 {
            self.0[i]
        }
        #[inline(always)]
        fn add(self, o: Self) -> Self {
            F4(each!(self, o, add))
        }
        #[inline(always)]
        fn sub(self, o: Self) -> Self {
            F4(each!(self, o, sub))
        }
        #[inline(always)]
        fn mul(self, o: Self) -> Self {
            F4(each!(self, o, mul))
        }
        #[inline(always)]
        fn div(self, o: Self) -> Self {
            F4(each!(self, o, div))
        }
        #[inline(always)]
        fn sqrt(self) -> Self {
            F4(core::array::from_fn(|i| <f32 as Lane>::sqrt(self.0[i])))
        }
        #[inline(always)]
        fn neg(self) -> Self {
            F4(core::array::from_fn(|i| -self.0[i]))
        }
        #[inline(always)]
        fn abs(self) -> Self {
            F4(core::array::from_fn(|i| <f32 as Lane>::abs(self.0[i])))
        }
        #[inline(always)]
        fn gt(self, o: Self) -> M4 {
            M4(each!(self, o, gt))
        }
        #[inline(always)]
        fn ge(self, o: Self) -> M4 {
            M4(each!(self, o, ge))
        }
        #[inline(always)]
        fn lt(self, o: Self) -> M4 {
            M4(each!(self, o, lt))
        }
        #[inline(always)]
        fn le(self, o: Self) -> M4 {
            M4(each!(self, o, le))
        }
        #[inline(always)]
        fn ne(self, o: Self) -> M4 {
            M4(each!(self, o, ne))
        }
        #[inline(always)]
        fn select(mask: M4, yes: Self, no: Self) -> Self {
            F4(core::array::from_fn(|i| if mask.0[i] { yes.0[i] } else { no.0[i] }))
        }
        #[inline(always)]
        fn mask(value: bool) -> M4 {
            M4([value; 4])
        }
        #[inline(always)]
        fn mask_from_fn(of: impl FnMut(usize) -> bool) -> M4 {
            M4(core::array::from_fn(of))
        }
        #[inline(always)]
        fn and(a: M4, b: M4) -> M4 {
            M4(core::array::from_fn(|i| a.0[i] & b.0[i]))
        }
        #[inline(always)]
        fn or(a: M4, b: M4) -> M4 {
            M4(core::array::from_fn(|i| a.0[i] | b.0[i]))
        }
        #[inline(always)]
        fn not(a: M4) -> M4 {
            M4(core::array::from_fn(|i| !a.0[i]))
        }
        #[inline(always)]
        fn any(a: M4) -> bool {
            a.0[0] | a.0[1] | a.0[2] | a.0[3]
        }
        #[inline(always)]
        fn test(a: M4, i: usize) -> bool {
            a.0[i]
        }
    }
}

pub use four::F4;

/// A vector in every lane; each method is `V3`'s, operation for operation.
#[derive(Clone, Copy)]
pub struct V3L<L: Lane> {
    pub x: L,
    pub y: L,
    pub z: L,
}

impl<L: Lane> V3L<L> {
    #[inline(always)]
    pub fn from_fn(mut of: impl FnMut(usize) -> V3) -> Self {
        let mut each = [V3 { x: 0.0, y: 0.0, z: 0.0 }; 4];
        for (i, slot) in each.iter_mut().enumerate().take(L::WIDTH) {
            *slot = of(i);
        }
        V3L { x: L::from_fn(|i| each[i].x), y: L::from_fn(|i| each[i].y), z: L::from_fn(|i| each[i].z) }
    }
    #[inline(always)]
    pub fn lane(self, i: usize) -> V3 {
        V3 { x: self.x.lane(i), y: self.y.lane(i), z: self.z.lane(i) }
    }
    #[inline(always)]
    pub fn add(self, o: Self) -> Self {
        V3L { x: self.x.add(o.x), y: self.y.add(o.y), z: self.z.add(o.z) }
    }
    #[inline(always)]
    pub fn sub(self, o: Self) -> Self {
        V3L { x: self.x.sub(o.x), y: self.y.sub(o.y), z: self.z.sub(o.z) }
    }
    #[inline(always)]
    pub fn scale(self, s: L) -> Self {
        V3L { x: self.x.mul(s), y: self.y.mul(s), z: self.z.mul(s) }
    }
    #[inline(always)]
    pub fn mul(self, o: Self) -> Self {
        V3L { x: self.x.mul(o.x), y: self.y.mul(o.y), z: self.z.mul(o.z) }
    }
    #[inline(always)]
    pub fn dot(self, o: Self) -> L {
        self.x.mul(o.x).add(self.y.mul(o.y)).add(self.z.mul(o.z))
    }
    #[inline(always)]
    pub fn cross(self, o: Self) -> Self {
        V3L {
            x: self.y.mul(o.z).sub(self.z.mul(o.y)),
            y: self.z.mul(o.x).sub(self.x.mul(o.z)),
            z: self.x.mul(o.y).sub(self.y.mul(o.x)),
        }
    }
    #[inline(always)]
    pub fn select(mask: L::Mask, yes: Self, no: Self) -> Self {
        V3L { x: L::select(mask, yes.x, no.x), y: L::select(mask, yes.y, no.y), z: L::select(mask, yes.z, no.z) }
    }
}
