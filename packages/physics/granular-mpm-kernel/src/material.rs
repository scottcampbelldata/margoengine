use margoengine_physics_kernel_common::pinned::{exp, ln};

use super::tensor::{M, Spectrum, V, dot, sqrt};

#[repr(C)]
pub(crate) struct Material {
    pub(crate) shear: f64,
    pub(crate) lame: f64,
    pub(crate) friction: f64,
    pub(crate) cohesion: f64,
    pub(crate) snow: f64,
    pub(crate) compression: f64,
    pub(crate) stretch: f64,
    pub(crate) hardening: f64,
    pub(crate) static_friction: f64,
    pub(crate) friction_range: f64,
    pub(crate) inertial_scale: f64,
    // Undrained clay (total-stress Tresca matched to von Mises in shear): 1 selects it.
    pub(crate) clay: f64,
    // Intact undrained strength at the mudline in Pa, and its rise with depth in Pa/m.
    pub(crate) strength: f64,
    pub(crate) strength_gradient: f64,
    // Mudline elevation in the solver cell, metres.
    pub(crate) mudline: f64,
    // Strength rise per decade of shear rate above the reference rate (Einav and Randolph 2005).
    pub(crate) rate_coefficient: f64,
    pub(crate) reference_rate: f64,
    // Fully remoulded strength over intact strength, and the cumulative plastic shear strain for 95% remoulding.
    pub(crate) remoulded: f64,
    pub(crate) ductility: f64,
    // Pore water density over bulk density: the buoyant share of gravity, so the skeleton weighs its submerged weight.
    pub(crate) buoyancy: f64,
    // Mean tensile Kirchhoff stress the clay can carry before it parts, Pa (infinite: pure total-stress Tresca).
    pub(crate) tension: f64,
}

/// What an undrained clay row needs beyond the trial stretch.
#[derive(Clone, Copy)]
pub(crate) struct ClayState {
    /// Equivalent shear rate sqrt(2 D':D') in 1/s.
    pub(crate) rate: f64,
    /// Point elevation in the solver cell, metres.
    pub(crate) height: f64,
    /// Cumulative plastic engineering shear strain.
    pub(crate) sheared: f64,
}

impl Material {
    pub(crate) fn moduli(&self, plastic: f64) -> (f64, f64) {
        let factor = if self.snow == 0.0 {
            1.0
        } else {
            exp(self.hardening * (1.0 - exp(plastic)))
        };
        (self.shear * factor, self.lame * factor)
    }

    pub(crate) fn stress(&self, frame: &Spectrum, plastic: f64) -> M {
        let (mu, lambda) = self.moduli(plastic);
        let diagonal = if self.snow == 0.0 {
            let strain = frame.stretch.map(ln);
            let bulk = lambda * (strain[0] + strain[1] + strain[2]);
            strain.map(|value| 2.0 * mu * value + bulk)
        } else {
            let j = frame.stretch[0] * frame.stretch[1] * frame.stretch[2];
            let bulk = lambda * (j - 1.0) * j;
            frame
                .stretch
                .map(|value| 2.0 * mu * (value - 1.0) * value + bulk)
        };
        frame.kirchhoff(diagonal)
    }

    fn inertial_limit(&self, length: f64, trace: f64, plastic: f64, dt: f64) -> f64 {
        let pressure = -(self.lame + 2.0 * self.shear / 3.0) * trace;
        let shear_scale = core::f64::consts::SQRT_2 * self.shear;
        let static_limit = pressure * self.static_friction;
        let excess = length * shear_scale - static_limit;
        if excess <= 0.0 {
            return length;
        }
        // Plastic flow preserves the trace. Convert Kirchhoff pressure to Cauchy pressure for I.
        let range = pressure * self.friction_range;
        let scale =
            self.shear * dt * self.inertial_scale * sqrt(pressure) * exp(-0.5 * (trace + plastic));
        if range == 0.0 || !scale.is_finite() {
            return static_limit / shear_scale;
        }
        // The shifted quadratic for the excess shear x has x² - (a + b + c)x + ab = 0.
        // Normalization avoids range overflow, and the rationalized smaller root avoids cancellation.
        let max = excess.max(range).max(scale);
        let (a, b, c) = (excess / max, range / max, scale / max);
        let denominator = a + b + c + sqrt((a - b) * (a - b) + c * (2.0 * (a + b) + c));
        (static_limit + excess * (2.0 * b / denominator)) / shear_scale
    }

    /// Undrained strength now: the depth profile, times the rate factor, times the remoulding factor.
    pub(crate) fn undrained_strength(&self, state: ClayState) -> f64 {
        let intact = self.strength + self.strength_gradient * (self.mudline - state.height).max(0.0);
        let rate = if self.rate_coefficient > 0.0 && state.rate > self.reference_rate {
            1.0 + self.rate_coefficient * ln(state.rate / self.reference_rate) / core::f64::consts::LN_10
        } else {
            1.0
        };
        let remould = if self.ductility > 0.0 {
            self.remoulded + (1.0 - self.remoulded) * exp(-3.0 * state.sheared / self.ductility)
        } else {
            1.0
        };
        intact * rate * remould
    }

    // Return mapping of the Hencky strain onto the von Mises cylinder sqrt(J2) = su, which in shear is the Tresca
    // limit (Skempton 1951's total-stress clay). Plastic shear keeps the volume. Mean tension past `tension` is cut
    // on the volumetric part only, so the clay parts from a body without losing its shear strength.
    fn clay(&self, trial: &Spectrum, state: ClayState) -> (V, f64) {
        let log_stretch = trial.stretch.map(ln);
        let trace = log_stretch[0] + log_stretch[1] + log_stretch[2];
        let bulk = self.lame + 2.0 * self.shear / 3.0;
        let mean = trace.min(self.tension / bulk) / 3.0;
        let mean_trial = trace / 3.0;
        let deviator = log_stretch.map(|strain| strain - mean_trial);
        let length = sqrt(dot(deviator, deviator));
        // |dev tau| = 2 mu |dev e| and sqrt(J2) = |dev tau| / sqrt 2, so the elastic limit is su / (sqrt 2 mu).
        let allowed = self.undrained_strength(state) / (core::f64::consts::SQRT_2 * self.shear);
        if length > allowed {
            let elastic = deviator.map(|strain| exp(mean + strain * allowed / length));
            (elastic, core::f64::consts::SQRT_2 * (length - allowed))
        } else {
            (deviator.map(|strain| exp(mean + strain)), 0.0)
        }
    }

    pub(crate) fn project(
        &self,
        trial: &Spectrum,
        previous_plastic: f64,
        dt: f64,
        state: ClayState,
    ) -> (V, f64, f64) {
        let mut sheared = 0.0;
        let elastic = if self.clay != 0.0 {
            let (elastic, shear) = self.clay(trial, state);
            sheared = shear;
            elastic
        } else if self.snow != 0.0 {
            trial
                .stretch
                .map(|value| value.max(1.0 - self.compression).min(1.0 + self.stretch))
        } else {
            let log_stretch = trial.stretch.map(ln);
            let trace = log_stretch[0] + log_stretch[1] + log_stretch[2];
            let apex = self.cohesion / (self.friction * (3.0 * self.lame + 2.0 * self.shear));
            if trace > apex {
                [exp(apex / 3.0); 3]
            } else {
                let mean = trace / 3.0;
                let deviator = log_stretch.map(|strain| strain - mean);
                let length = sqrt(dot(deviator, deviator));
                let pressure = -(3.0 * self.lame + 2.0 * self.shear) * trace;
                let allowed = if self.inertial_scale > 0.0 {
                    self.inertial_limit(length, trace, previous_plastic, dt)
                } else {
                    ((self.cohesion + self.friction * pressure) / (2.0 * self.shear)).max(0.0)
                };
                if length > allowed {
                    deviator.map(|strain| exp(mean + strain * allowed / length))
                } else {
                    trial.stretch
                }
            }
        };
        let plastic = ln(trial.stretch[0] / elastic[0])
            + ln(trial.stretch[1] / elastic[1])
            + ln(trial.stretch[2] / elastic[2]);
        (elastic, plastic, sheared)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clay(strength: f64) -> Material {
        Material {
            shear: 1.0e6,
            lame: 9.0e6,
            friction: 0.0,
            cohesion: 0.0,
            snow: 0.0,
            compression: 0.0,
            stretch: 0.0,
            hardening: 0.0,
            static_friction: 0.0,
            friction_range: 0.0,
            inertial_scale: 0.0,
            clay: 1.0,
            strength,
            strength_gradient: 0.0,
            mudline: 0.0,
            rate_coefficient: 0.0,
            reference_rate: 1.0e-5,
            remoulded: 1.0,
            ductility: 10.0,
            buoyancy: 0.0,
            tension: f64::INFINITY,
        }
    }

    fn diagonal(s: V) -> Spectrum {
        Spectrum::of([[s[0], 0.0, 0.0], [0.0, s[1], 0.0], [0.0, 0.0, s[2]]]).unwrap()
    }

    fn j2_root(model: &Material, stretch: V) -> f64 {
        let tau = model.stress(&diagonal(stretch), 0.0);
        let diag = [tau[0][0], tau[1][1], tau[2][2]];
        let mean = (diag[0] + diag[1] + diag[2]) / 3.0;
        sqrt(0.5 * diag.iter().map(|d| (d - mean) * (d - mean)).sum::<f64>())
    }

    #[test]
    fn the_clay_return_lands_on_the_von_mises_cylinder_and_keeps_the_volume() {
        let model = clay(10_000.0);
        let trial = [exp(0.02), exp(-0.03), exp(0.01)];
        let state = ClayState { rate: 0.0, height: 0.0, sheared: 0.0 };
        let (elastic, plastic, sheared) = model.project(&diagonal(trial), 0.0, 1.0e-3, state);
        let root = j2_root(&model, elastic);
        assert!((root - 10_000.0).abs() < 1e-6, "sqrt J2 = {root}");
        assert!(plastic.abs() < 1e-14);
        let volume = |s: V| s[0] * s[1] * s[2];
        assert!((volume(elastic) - volume(trial)).abs() < 1e-14);
        assert!(sheared > 0.0);
        let fast = Material { rate_coefficient: 0.1, ..clay(10_000.0) };
        let state = ClayState { rate: 1.0e-2, ..state };
        assert!((fast.undrained_strength(state) - 13_000.0).abs() < 1e-9);
        let soft = Material { remoulded: 0.25, ductility: 3.0, ..clay(10_000.0) };
        let state = ClayState { sheared: 1.0e6, rate: 0.0, ..state };
        assert!((soft.undrained_strength(state) - 2_500.0).abs() < 1e-9);
    }
}
