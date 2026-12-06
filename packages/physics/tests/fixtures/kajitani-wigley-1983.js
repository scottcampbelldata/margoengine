// Kajitani, Miyata, Ikehata, Tanaka, Adachi, Namimatsu and Ogiwara, "The Summary of the Cooperative Experiment on
// Wigley Parabolic Model in Japan" (Second DTNSRDC Workshop on Ship Wave-Resistance Computations, 1983; DTIC
// ADP003037). Measured data only, held out: no solver setting was taken from it (THIRD-PARTY-NOTICES.md).

/** The fixed 2.5 m University of Tokyo model: B / L = 0.1, T / L = 0.0624. */
export const model = { length: 2.5, beam: 0.25, draft: 0.156 };

/** 2x/L along the waterline, -1 at the stem and +1 at the stern (Table I). */
export const stations = [
  -1, -0.95, -0.9, -0.85, -0.8, -0.75, -0.7, -0.65, -0.6, -0.5, -0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6,
  0.7, 0.8, 0.9, 0.95, 1,
];

/**
 * Wave elevation on the hull, 2 g zeta / U^2 (zeta over the stagnation head U^2 / 2g), fixed model (Table I continued,
 * printed page 22), by Froude number. The bow crest 0.328 at Froude 0.316 is zeta / L = 0.0164, the experiment Raven
 * (1996) plots in his Figure 7.8.
 */
export const profile = {
  0.25: [
    0.307, 0.397, 0.346, 0.218, 0.077, -0.064, -0.141, -0.179, -0.179, -0.128, -0.051, 0.026, 0.013, -0.026, -0.077,
    -0.102, -0.09, -0.064, -0.026, -0.013, 0, -0.013, -0.013, 0, 0.026, 0.141,
  ],
  0.267: [
    0.246, 0.358, 0.336, 0.224, 0.101, -0.011, -0.09, -0.146, -0.168, -0.157, -0.112, -0.045, -0.011, 0, -0.022, -0.056,
    -0.078, -0.09, -0.078, -0.056, -0.034, -0.011, 0, 0.011, 0.056, 0.157,
  ],
  0.289: [
    0.192, 0.326, 0.346, 0.259, 0.163, 0.058, -0.019, -0.086, -0.134, -0.163, -0.144, -0.096, -0.058, -0.019, -0.01,
    -0.01, -0.029, -0.048, -0.058, -0.067, -0.058, -0.048, -0.019, 0.019, 0.048, 0.125,
  ],
  0.316: [
    0.16, 0.312, 0.328, 0.264, 0.192, 0.104, 0.024, -0.032, -0.088, -0.144, -0.16, -0.136, -0.104, -0.072, -0.048,
    -0.028, -0.016, -0.012, -0.016, -0.032, -0.048, -0.056, -0.064, -0.04, -0.016, 0.024,
  ],
  0.354: [
    0.128, 0.256, 0.307, 0.269, 0.218, 0.154, 0.09, 0.032, -0.026, -0.102, -0.141, -0.141, -0.134, -0.115, -0.096,
    -0.077, -0.058, -0.038, -0.026, -0.013, -0.013, -0.019, -0.026, -0.013, 0, 0.038,
  ],
};

/**
 * Pressure resistance coefficient Rp / (1/2 rho U^2 S) from the hull's measured pressures (printed page 23), fixed UT
 * model, by Froude number. It holds the viscous pressure drag as well as the wave resistance. The same model free to
 * sink and trim, and the IHI and SRI models, scatter 5 to 10 % about each other.
 */
export const pressureResistance = { 0.25: 0.941e-3, 0.267: 0.827e-3, 0.289: 1.221e-3, 0.316: 1.786e-3 };
