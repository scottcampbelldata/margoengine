#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, v128};

#[cfg(target_arch = "wasm32")]
#[derive(Clone, Copy)]
pub(super) struct Pair(v128);

#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone, Copy)]
pub(super) struct Pair([f64; 2]);

impl Pair {
    pub(super) fn new(a: f64, b: f64) -> Self {
        #[cfg(target_arch = "wasm32")]
        {
            Self(f64x2(a, b))
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Self([a, b])
        }
    }

    pub(super) fn add(self, other: Self) -> Self {
        #[cfg(target_arch = "wasm32")]
        {
            Self(f64x2_add(self.0, other.0))
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Self([self.0[0] + other.0[0], self.0[1] + other.0[1]])
        }
    }

    pub(super) fn scale(self, factor: f64) -> Self {
        #[cfg(target_arch = "wasm32")]
        {
            Self(f64x2_mul(self.0, f64x2_splat(factor)))
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Self([self.0[0] * factor, self.0[1] * factor])
        }
    }

    pub(super) fn lanes(self) -> [f64; 2] {
        #[cfg(target_arch = "wasm32")]
        {
            [
                f64x2_extract_lane::<0>(self.0),
                f64x2_extract_lane::<1>(self.0),
            ]
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.0
        }
    }
}
