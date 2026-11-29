//! SEA-12 radiation memory of many compact bodies: Cummins's kernel as passive exponentials and resonant terms in a
//! principal degree of freedom, and the six-axis rank-one coupled realization. Each row is one body. A body owns its
//! own words of the history and of the output, so any split of the rows over threads gives the same bits. Every
//! operation is in the order of the TypeScript path it replaces (loads/solver.ts `loadBody` under `history`,
//! loads/coupled-radiation.ts `addCoupledRadiation`): no fused multiply-add, no reassociation. The caller adds each
//! mode's load and inertia into the shared rigid row, in body order.

/// f64 words of a body's row: q (4), v (3), w (3), the wet share, dt, the load axes in world (9, rows), the body's
/// address in the table (words), its coupled modes (-1: not coupled), exponentials and resonances, the coupled
/// history index, the coupled reference immersion and the body's address in the output (words).
pub const RADIATION_INPUT_WORDS: usize = 28;
/// f64 words of a mode in the table: axis, history index, decay | inverse, integral | stiffnessTime, strength, a
/// spare, then a coupled mode's direction (6). A coupled body's 36 words of infinite-frequency mass come first.
pub const RADIATION_MODE_WORDS: usize = 12;
/// f64 words written a coupled body (the 21 upper entries of its world mass), a coupled mode (wrench, inertia, world
/// direction) and a principal mode (load, inertia).
pub const RADIATION_MASS_WORDS: usize = 21;
pub const RADIATION_COUPLED_WORDS: usize = 8;
pub const RADIATION_PRINCIPAL_WORDS: usize = 2;

type V3 = [f64; 3];
type Six = [f64; 6];

#[inline(always)]
fn sqrt(x: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane as lane, f64x2_splat, f64x2_sqrt};
    lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}

#[inline(always)]
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// A whole number of words below 2^32, or none.
#[inline(always)]
fn whole(x: f64) -> Option<usize> {
    let n = x as u32;
    (x == f64::from(n)).then_some(n as usize)
}

/// coupled-radiation.ts `rotation`.
#[inline(always)]
fn rotation(x: f64, y: f64, z: f64, w: f64) -> [V3; 3] {
    [
        [
            1.0 - 2.0 * (y * y + z * z),
            2.0 * (x * y - z * w),
            2.0 * (x * z + y * w),
        ],
        [
            2.0 * (x * y + z * w),
            1.0 - 2.0 * (x * x + z * z),
            2.0 * (y * z - x * w),
        ],
        [
            2.0 * (x * z - y * w),
            2.0 * (y * z + x * w),
            1.0 - 2.0 * (x * x + y * y),
        ],
    ]
}

/// coupled-radiation.ts `worldDirection`.
#[inline(always)]
fn world_direction(d: &Six, b: &[V3; 3]) -> Six {
    [
        b[0][0] * d[0] + b[0][1] * d[1] + b[0][2] * d[2],
        b[1][0] * d[0] + b[1][1] * d[1] + b[1][2] * d[2],
        b[2][0] * d[0] + b[2][1] * d[1] + b[2][2] * d[2],
        b[0][0] * d[3] + b[0][1] * d[4] + b[0][2] * d[5],
        b[1][0] * d[3] + b[1][1] * d[4] + b[1][2] * d[5],
        b[2][0] * d[3] + b[2][1] * d[4] + b[2][2] * d[5],
    ]
}

/// coupled-radiation.ts `projection`.
#[inline(always)]
fn projection(d: &Six, v: V3, w: V3) -> f64 {
    d[0] * v[0] + d[1] * v[1] + d[2] * v[2] + d[3] * w[0] + d[4] * w[1] + d[5] * w[2]
}

#[inline(always)]
fn pick(rows: &[V3; 3], index: usize) -> V3 {
    if index == 0 {
        rows[0]
    } else if index == 1 {
        rows[1]
    } else {
        rows[2]
    }
}

/// The table, the history and the output: their addresses and their lengths in f64 words.
#[derive(Clone, Copy)]
pub struct Regions {
    pub table: *const f64,
    pub table_words: usize,
    pub history: *mut f64,
    pub history_words: usize,
    pub output: *mut f64,
    pub output_words: usize,
}

/// A mode's axis, its history index checked for `slots` words, and its three coefficients.
#[inline(always)]
unsafe fn mode(
    r: &Regions,
    at: usize,
    slots: usize,
    axes: usize,
) -> Option<(usize, usize, f64, f64, f64)> {
    let m = unsafe { r.table.add(at) };
    let axis = whole(unsafe { *m })?;
    let index = whole(unsafe { *m.add(1) })?;
    if axis >= axes || index == 0 || index + slots > r.history_words {
        return None;
    }
    Some((
        axis,
        index,
        unsafe { *m.add(2) },
        unsafe { *m.add(3) },
        unsafe { *m.add(4) },
    ))
}

/// One body's radiation: advances its history and writes its modes' loads. False for a row outside the regions.
///
/// # Safety
/// The regions hold `*_words` f64 words each, and no other thread touches this body's history or output words.
pub unsafe fn radiation_row(row: &[f64; RADIATION_INPUT_WORDS], r: &Regions) -> bool {
    let v = [row[4], row[5], row[6]];
    let w = [row[7], row[8], row[9]];
    let wet = row[10];
    let dt = row[11];
    let axes = [
        [row[12], row[13], row[14]],
        [row[15], row[16], row[17]],
        [row[18], row[19], row[20]],
    ];
    let coupled = if row[22] == -1.0 {
        None
    } else {
        let Some(count) = whole(row[22]) else {
            return false;
        };
        Some(count)
    };
    let (Some(mut at), Some(exponentials), Some(resonances), Some(mut out)) = (
        whole(row[21]),
        whole(row[23]),
        whole(row[24]),
        whole(row[27]),
    ) else {
        return false;
    };
    // u32 counts of 12-word modes cannot wrap a 64-bit sum; wasm32 sums are taken in u64.
    let table_need = coupled.map_or(0, |n| 36 + n as u64 * RADIATION_MODE_WORDS as u64)
        + (exponentials as u64 + resonances as u64) * RADIATION_MODE_WORDS as u64;
    let output_need = coupled.map_or(0, |n| {
        RADIATION_MASS_WORDS as u64 + n as u64 * RADIATION_COUPLED_WORDS as u64
    }) + (exponentials as u64 + resonances as u64)
        * RADIATION_PRINCIPAL_WORDS as u64;
    if at as u64 + table_need > r.table_words as u64
        || out as u64 + output_need > r.output_words as u64
        || r.history_words == 0
    {
        return false;
    }
    let h = r.history;
    let started = unsafe { *h } == 1.0;

    if let Some(count) = coupled {
        let Some(index) = whole(row[25]) else {
            return false;
        };
        if index == 0 || index + 5 > r.history_words {
            return false;
        }
        let scale = wet / row[26];
        let exposed = sqrt(scale);
        let last_exposed = unsafe { *h.add(index + 4) };
        let basis = rotation(row[0], row[1], row[2], row[3]);
        let last_basis = if last_exposed > 0.0 {
            Some(unsafe {
                rotation(
                    *h.add(index),
                    *h.add(index + 1),
                    *h.add(index + 2),
                    *h.add(index + 3),
                )
            })
        } else {
            None
        };
        unsafe {
            *h.add(index) = row[0];
            *h.add(index + 1) = row[1];
            *h.add(index + 2) = row[2];
            *h.add(index + 3) = row[3];
            *h.add(index + 4) = exposed;
        }
        let mass = wet > 0.0;
        let local = unsafe { r.table.add(at) };
        if mass {
            // coupled-radiation.ts `addWorldMass`: the 21 values `scale * entry`, i <= j.
            let mut n = 0;
            let mut i = 0;
            while i < 6 {
                let left = pick(&basis, i % 3);
                let block = if i < 3 { 0 } else { 18 };
                let mut j = i;
                while j < 6 {
                    let right = pick(&basis, j % 3);
                    let column = if j < 3 { 0 } else { 3 };
                    let mut entry = 0.0;
                    let mut k = 0;
                    while k < 3 {
                        let mut l = 0;
                        while l < 3 {
                            entry += pick3(left, k)
                                * unsafe { *local.add(block + 6 * k + column + l) }
                                * pick3(right, l);
                            l += 1;
                        }
                        k += 1;
                    }
                    unsafe { *r.output.add(out + n) = scale * entry };
                    n += 1;
                    j += 1;
                }
                i += 1;
            }
        }
        at += 36;
        out += RADIATION_MASS_WORDS;
        let mut m = 0;
        while m < count {
            let Some((_, p, inverse, stiffness_time, strength)) =
                (unsafe { mode(r, at, 2, usize::MAX) })
            else {
                return false;
            };
            let d = unsafe { &*(r.table.add(at + 6) as *const Six) };
            let last_input = match &last_basis {
                Some(last) => last_exposed * projection(&world_direction(d, last), v, w),
                None => 0.0,
            };
            unsafe {
                *h.add(p + 1) =
                    inverse * (*h.add(p + 1) - stiffness_time * *h.add(p) + dt * last_input);
                *h.add(p) += dt * *h.add(p + 1);
            }
            if mass {
                let direction = world_direction(d, &basis);
                let predicted = inverse
                    * (unsafe { *h.add(p + 1) - stiffness_time * *h.add(p) }
                        + dt * exposed * projection(&direction, v, w));
                unsafe {
                    let o = r.output.add(out);
                    *o = -strength * exposed * predicted;
                    *o.add(1) = strength * scale * dt * dt * inverse;
                    *(o.add(2) as *mut Six) = direction;
                }
            }
            at += RADIATION_MODE_WORDS;
            out += RADIATION_COUPLED_WORDS;
            m += 1;
        }
    }

    let exposed = sqrt(wet);
    let mut m = 0;
    while m < exponentials {
        let Some((axis, p, decay, integral, strength)) = (unsafe { mode(r, at, 2, 6) }) else {
            return false;
        };
        let velocity = dot(if axis >= 3 { w } else { v }, pick(&axes, axis % 3));
        unsafe {
            if started {
                *h.add(p) = decay * *h.add(p) + integral * *h.add(p + 1) * velocity;
            }
            *h.add(p + 1) = exposed;
            let o = r.output.add(out);
            // Eliminate the end-of-step velocity from the implicit exponential update.
            *o = -strength * exposed * (decay * *h.add(p) + integral * exposed * velocity);
            *o.add(1) = strength * integral * wet * dt;
        }
        at += RADIATION_MODE_WORDS;
        out += RADIATION_PRINCIPAL_WORDS;
        m += 1;
    }
    m = 0;
    while m < resonances {
        let Some((axis, p, inverse, stiffness_time, strength)) = (unsafe { mode(r, at, 3, 6) })
        else {
            return false;
        };
        let velocity = dot(if axis >= 3 { w } else { v }, pick(&axes, axis % 3));
        unsafe {
            if started {
                *h.add(p + 1) = inverse
                    * (*h.add(p + 1) - stiffness_time * *h.add(p) + dt * *h.add(p + 2) * velocity);
                *h.add(p) += dt * *h.add(p + 1);
            }
            *h.add(p + 2) = exposed;
            let predicted =
                inverse * (*h.add(p + 1) - stiffness_time * *h.add(p) + dt * exposed * velocity);
            let o = r.output.add(out);
            *o = -strength * exposed * predicted;
            *o.add(1) = strength * wet * dt * dt * inverse;
        }
        at += RADIATION_MODE_WORDS;
        out += RADIATION_PRINCIPAL_WORDS;
        m += 1;
    }
    true
}

#[inline(always)]
fn pick3(v: V3, index: usize) -> f64 {
    if index == 0 {
        v[0]
    } else if index == 1 {
        v[1]
    } else {
        v[2]
    }
}
