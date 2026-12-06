import type { Channels, WaterOptics } from './lake-optics.js';

/**
 * Clear tropical ocean water in linear RGB (610, 550 and 465 nm), per metre.
 * The model is anchored to the 5 m sample at BIOSOPE station STB-7. See the
 * water README for the measured inputs and the spectral approximations.
 */
export const clearTropicalWater: WaterOptics = /* @__PURE__ */ Object.freeze({
  // Pope and Fry water + Morel et al. dissolved matter + an exponential fit
  // anchored to the measured 420 nm particle absorption.
  absorption: /* @__PURE__ */ Object.freeze([0.2646880808, 0.0571564544, 0.0123024022] as const),
  // Morel molecular scattering with the salinity correction at 35 PSU.
  waterScattering: /* @__PURE__ */ Object.freeze([0.0015660654, 0.0024494466, 0.0050586896] as const),
  // Morel and Maritorena (2001), equations 12–14 at 0.022 mg/m³ chlorophyll.
  particleScattering: /* @__PURE__ */ Object.freeze([0.0202011351, 0.0223557428, 0.0263482835] as const),
  backscatterFraction: 0.0111439433,
});

const water = clearTropicalWater.waterScattering;
const particles = clearTropicalWater.particleScattering;

/** Clear tropical absorption and combined scattering for the daylight Underwater pass. */
export const clearTropicalUnderwater: Readonly<{ absorption: Channels; scattering: Channels }> =
  /* @__PURE__ */ Object.freeze({
    absorption: clearTropicalWater.absorption,
    scattering: /* @__PURE__ */ Object.freeze([
      water[0] + particles[0],
      water[1] + particles[1],
      water[2] + particles[2],
    ] as const),
  });
