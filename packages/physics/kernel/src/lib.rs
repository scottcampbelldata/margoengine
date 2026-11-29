// Margo Engine physics kernel: the step of the own solver, written from papers (docs/clean-room.md).
// No dependencies. Native builds exist for `cargo test`; the shipped build is wasm32 with simd128.
// Determinism rule: only + - * / sqrt, compares and integer operations reach the state. No trigonometry, no fused
// multiply-add, no relaxed SIMD, no hash of an address, no order that depends on a table's size.
#![cfg_attr(target_arch = "wasm32", no_std)]

pub mod api;
pub mod batch;
pub mod broad;
pub mod bvh;
pub mod cast;
pub mod ccd;
pub mod compound;
pub mod contact;
pub mod couplings;
pub mod cuts;
pub mod events;
pub mod face;
pub mod gjk;
pub mod halfspace;
pub mod hull;
pub mod integrate;
pub mod island;
pub mod joints;
pub mod lanes;
pub mod layout;
pub mod mass;
pub mod math;
pub mod memory;
pub mod multibody;
pub mod mesh;
pub mod pair;
pub mod probe;
pub mod narrow;
pub mod origin;
pub mod query;
pub mod revolve;
pub mod sat;
pub mod smooth;
pub mod solver;
pub mod tilt;
pub mod soup;
pub mod strike;
pub mod tree;
pub mod voxel;
pub mod world;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
