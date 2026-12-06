// Skin against measured data and the published models: Jensen et al. 2001 (measured skin), Prahl's hemoglobin
// spectra, the CIE 1931 observer and D65, the ColorChecker skin patches, NIST's measured skin spectra (Cooksey, Allen
// and Tsai 2017), Xiao et al. 2017 (skin colour), the International Skin Spectra Archive (Lu, Xiao, Pointer et al.
// 2025), Donner and Jensen 2006 (the spectral model) and Christensen and Burley 2015 (diffusion profiles fitted to
// Monte Carlo).
//
// Tolerances. Colour: 2.5 CIELAB units, the mean colour difference between the archive instruments' 3 mm and 8 mm
// apertures on the same skin (2.48 and 3.04 at the two pressures; Lu et al. 2025, Technical Validation): a closer
// match to a mean measured with either aperture means nothing. Spectrum: 0.028 rms from 400 to 700 nm, the largest
// difference between two laboratories' mean cheek spectra of the same population in the archive (its Caucasian
// datasets 1, 6 and 7 differ by 0.012 to 0.028 rms, computed here from the records). Physiology: melanin 0 to 0.5 and
// dermal blood 0.001 to 0.1 (Donner et al. 2008, Table 1), oxygen 39% to 99.3% (in vivo skin and dermis, Jacques
// 2013, Table 3), and the melanin blend at the 74% eumelanin that chemistry finds in every skin colour (Del Bino et
// al. 2015).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  diffusionReflectance,
  skin,
  skinColor,
  skinFrequency,
  skinProfileOf,
  skinPublishedProfile,
  skinReflectance,
  skinSurfaceReflectance,
  skinTones,
  skinWavelengths,
} from '../dist/skin.js';

// Bessel J1, Abramowitz and Stegun 9.4.4 and 9.4.6 (error below 1e-7).
function j1(x) {
  const ax = Math.abs(x);
  if (ax <= 3) {
    const y = (x / 3) ** 2;
    return (
      x *
      (0.5 +
        y *
          (-0.56249985 + y * (0.21093573 + y * (-0.03954289 + y * (0.00443319 + y * (-0.00031761 + y * 0.00001109))))))
    );
  }
  const y = 3 / ax,
    f =
      0.79788456 +
      y * (0.00000156 + y * (0.01659667 + y * (0.00017105 + y * (-0.00249511 + y * (0.00113653 - y * 0.00020033))))),
    t =
      ax -
      2.35619449 +
      y * (0.12499612 + y * (0.0000565 + y * (-0.00637879 + y * (0.00074348 + y * (0.00079824 - y * 0.00029166)))));
  return (Math.sign(x) * f * Math.cos(t)) / Math.sqrt(ax);
}
// The share of a radial profile's light within radius r, from its frequency profile F (F(0) = 1): r int F(k) J1(k r) dk.
function enclosedFrom(samples, dk, r) {
  let s = 0;
  samples.forEach((v, i) => (s += v * j1((i + 0.5) * dk * r) * dk));
  return r * s;
}
const gaussiansEnclosed = (profile, c, r) =>
  profile.reduce((s, row) => s + row[1 + c] * (1 - Math.exp((-r * r) / (2 * row[0]))), 0);
const median = (f) => {
  let lo = 0,
    hi = 50;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (f(m) < 0.5) lo = m;
    else hi = m;
  }
  return lo;
};

// The CIE 1931 2 degree observer x, y, z and CIE illuminant D65, every 5 nm from 380 to 780 nm, read from the CIE's
// 1 nm tables (DOI 10.25039/CIE.DS.xvudnb9b and 10.25039/CIE.DS.hjfjmt59, CC BY-SA 4.0), five figures.
const cie = [
  0.001368, 0.000039, 0.00645, 49.975, 0.002236, 0.000064, 0.01055, 52.312, 0.004243, 0.00012, 0.02005, 54.648, 0.00765,
  0.000217, 0.03621, 68.701, 0.01431, 0.000396, 0.06785, 82.755, 0.02319, 0.00064, 0.1102, 87.12, 0.04351, 0.00121,
  0.2074, 91.486, 0.07763, 0.00218, 0.3713, 92.459, 0.13438, 0.004, 0.6456, 93.432, 0.21477, 0.0073, 1.0391, 90.057,
  0.2839, 0.0116, 1.3856, 86.682, 0.3285, 0.01684, 1.623, 95.774, 0.34828, 0.023, 1.7471, 104.86, 0.34806, 0.0298,
  1.7826, 110.94, 0.3362, 0.038, 1.7721, 117.01, 0.3187, 0.048, 1.7441, 117.41, 0.2908, 0.06, 1.6692, 117.81, 0.2511,
  0.0739, 1.5281, 116.34, 0.19536, 0.09098, 1.2876, 114.86, 0.1421, 0.1126, 1.0419, 115.39, 0.09564, 0.13902, 0.81295,
  115.92, 0.05795, 0.1693, 0.6162, 112.37, 0.03201, 0.20802, 0.46518, 108.81, 0.0147, 0.2586, 0.3533, 109.08, 0.0049,
  0.323, 0.272, 109.35, 0.0024, 0.4073, 0.2123, 108.58, 0.0093, 0.503, 0.1582, 107.8, 0.0291, 0.6082, 0.1117, 106.3,
  0.06327, 0.71, 0.07825, 104.79, 0.1096, 0.7932, 0.05725, 106.24, 0.1655, 0.862, 0.04216, 107.69, 0.22575, 0.91485,
  0.02984, 106.05, 0.2904, 0.954, 0.0203, 104.41, 0.3597, 0.9803, 0.0134, 104.22, 0.43345, 0.99495, 0.00875, 104.05,
  0.51205, 1, 0.00575, 102.02, 0.5945, 0.995, 0.0039, 100, 0.6784, 0.9786, 0.00275, 98.167, 0.7621, 0.952, 0.0021,
  96.334, 0.8425, 0.9154, 0.0018, 96.061, 0.9163, 0.87, 0.00165, 95.788, 0.9786, 0.8163, 0.0014, 92.237, 1.0263, 0.757,
  0.0011, 88.686, 1.0567, 0.6949, 0.001, 89.346, 1.0622, 0.631, 0.0008, 90.006, 1.0456, 0.5668, 0.0006, 89.803, 1.0026,
  0.503, 0.00034, 89.599, 0.9384, 0.4412, 0.00024, 88.649, 0.85445, 0.381, 0.00019, 87.699, 0.7514, 0.321, 0.0001,
  85.494, 0.6424, 0.265, 0.00005, 83.289, 0.5419, 0.217, 0.00003, 83.494, 0.4479, 0.175, 0.00002, 83.699, 0.3608,
  0.1382, 0.00001, 81.863, 0.2835, 0.107, 0, 80.027, 0.2187, 0.0816, 0, 80.121, 0.1649, 0.061, 0, 80.215, 0.1212,
  0.04458, 0, 81.246, 0.0874, 0.032, 0, 82.278, 0.0636, 0.0232, 0, 80.281, 0.04677, 0.017, 0, 78.284, 0.0329, 0.01192,
  0, 74.003, 0.0227, 0.00821, 0, 69.721, 0.01584, 0.005723, 0, 70.665, 0.011359, 0.004102, 0, 71.609, 0.0081109,
  0.002929, 0, 72.979, 0.0057903, 0.002091, 0, 74.349, 0.0041095, 0.001484, 0, 67.977, 0.0028993, 0.001047, 0, 61.604,
  0.0020492, 0.00074, 0, 65.745, 0.00144, 0.00052, 0, 69.886, 0.00099995, 0.0003611, 0, 72.486, 0.00069008, 0.0002492,
  0, 75.087, 0.00047602, 0.0001719, 0, 69.34, 0.0003323, 0.00012, 0, 63.593, 0.00023483, 0.0000848, 0, 55.005,
  0.00016615, 0.00006, 0, 46.418, 0.00011741, 0.0000424, 0, 56.612, 0.000083075, 0.00003, 0, 66.805, 0.000058707,
  0.0000212, 0, 65.094, 0.00004151, 0.00001499, 0, 63.383,
];
const cube = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116),
  white = [0, 1, 2].map((c) =>
    Array.from({ length: 81 }, (_, i) => cie[4 * i + 3] * cie[4 * i + c]).reduce((s, v) => s + v),
  );
/** CIELAB under D65 of a spectrum sampled at skinWavelengths, read every 5 nm by straight lines. */
const labOf = (spectrum) => {
  const xyz = [0, 0, 0];
  for (let i = 0; i < 81; i++) {
    const t = (5 * i) / 4,
      j = Math.min(Math.floor(t), skinWavelengths.length - 2),
      v = spectrum[j] + (t - j) * (spectrum[j + 1] - spectrum[j]);
    for (let c = 0; c < 3; c++) xyz[c] += cie[4 * i + 3] * cie[4 * i + c] * v;
  }
  const [fx, fy, fz] = xyz.map((v, c) => cube(v / white[c]));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
/** CIELAB of a linear sRGB colour (IEC 61966-2-1, D65 white). */
const labOfRgb = ([r, g, b]) => {
  const x = 0.4124 * r + 0.3576 * g + 0.1805 * b,
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b,
    z = 0.0193 * r + 0.1192 * g + 0.9505 * b,
    [fx, fy, fz] = [cube(x / 0.9505), cube(y), cube(z / 1.089)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  typology = ([l, , b]) => (Math.atan((l - 50) / b) * 180) / Math.PI,
  // The mirror reflection a d/8 or 8/h instrument includes: the model's own surface, the stratum corneum (index 1.51)
  // over the tissue (1.4), 0.0426 at normal incidence. The bare 1.4 surface's 0.0278 left dark skin's blue a third
  // short of measured and sent the fits to excess deoxygenated blood to make up the red.
  mirror = skinSurfaceReflectance,
  // A Konica Minolta CM-2600d's 8 mm aperture, as the archive's cheeks were read: it reads a spot 8 mm across in a
  // lit one 11 mm across (the instrument's specification, MAV). Light that leaves past the read spot is lost, red most.
  port = { aperture: 4, illuminated: 5.5 },
  /** What a d/8 instrument with the 8 mm port reads of skin of `physiology`, mirror included. */
  readBy8mm = (physiology) => Array.from(skinReflectance(physiology, port), (v) => v + mirror),
  /** Rms difference from a spectrum every 20 nm from 400 nm. */
  rmsAgainst = (r, spectrum) =>
    Math.sqrt(spectrum.reduce((s, v, i) => s + (r[5 * i + 5] - v) ** 2, 0) / spectrum.length),
  colourBound = 2.5,
  spectrumBound = 0.028;

test('the diffusion reflectance gives the Rd that Jensen et al. 2001 list for their measured skin', () => {
  // Their Figure 5(b): reduced scattering and absorption in 1 / mm, red, green, blue, index 1.3, and the Rd measured.
  const measured = {
    skin1: [
      [0.74, 0.88, 1.01],
      [0.032, 0.17, 0.48],
      [0.44, 0.22, 0.13],
    ],
    skin2: [
      [1.09, 1.59, 1.79],
      [0.013, 0.07, 0.145],
      [0.63, 0.44, 0.34],
    ],
  };
  for (const [name, [scatter, absorb, rd]] of Object.entries(measured))
    for (let c = 0; c < 3; c++) {
      const got = diffusionReflectance(scatter[c], absorb[c], 1.3);
      assert.ok(Math.abs(got - rd[c]) < 0.012, `${name} channel ${c}: ${got} against ${rd[c]}`);
    }
  assert.throws(() => diffusionReflectance(0, 0.1), RangeError);
});

test('skinColor is the CIE 1931 colour of skinReflectance under D65', () => {
  // The model reads the CIE tables every 4 nm, this test every 5 nm: two sums of the same data, so they agree within a
  // tenth of a CIELAB unit, a quarter of the archive instruments' repeatability (0.40, Lu et al. 2025). The old
  // model's fitted observer under an equal-energy light was 0.7 to 1.0 a* away.
  for (const physiology of [
    {},
    { melanin: 0.002, hemoglobin: 0.05 },
    { melanin: 0.15, melaninBlend: 1 },
    { melanin: 0.3, oxygenation: 0.4 },
  ]) {
    const exact = labOf(skinReflectance(physiology)),
      got = labOfRgb(skinColor(physiology));
    assert.ok(distance(got, exact) < 0.1, `${JSON.stringify(physiology)}: ${got} against ${exact}`);
  }
});

test("skin's spectrum carries hemoglobin's measured bands and darkens with melanin", () => {
  assert.equal(skinWavelengths.length, 101);
  assert.equal(skinWavelengths[0], 380);
  assert.equal(skinWavelengths[100], 780);
  // Blood-rich fair skin: oxy-hemoglobin's two Q bands (542 and 576 nm in Prahl's data) are dips in what skin reflects,
  // the "W" of measured skin spectra, with the band between them reflecting more.
  const r = skinReflectance({ melanin: 0.002, hemoglobin: 0.05 }),
    at = (w) => r[(w - 380) / 4],
    minima = [];
  for (let w = 520; w <= 600; w += 4) if (at(w) < at(w - 4) && at(w) < at(w + 4)) minima.push(w);
  assert.ok(
    minima.some((w) => Math.abs(w - 542) <= 4) && minima.some((w) => Math.abs(w - 576) <= 4),
    `minima at ${minima}`,
  );
  assert.ok(at(556) > at(548) && at(556) > at(576));
  // Red passes blood: skin reflects more at 650 nm than at 550 nm. Melanin darkens every wavelength and blue most
  // (eumelanin absorbs as lambda^-3.33, pheomelanin as lambda^-4.75), so the blue to red ratio falls through every
  // measured tone, and at melanin 0.17 and past it (the `dark` preset takes 0.24) sits below the darkest of NIST's 100
  // forearms, R452 / R648 0.20 (Cooksey et al. 2017). The old model's ratio rose again past melanin 0.05, to 0.38 at
  // 0.1: melanin spread through 0.25 mm sent blue back from inside the pigment.
  let last = Infinity,
    ratio = Infinity;
  for (const melanin of [0.002, 0.01, 0.02, 0.05, 0.1, 0.17, 0.3]) {
    const s = skinReflectance({ melanin }),
      red = s[(648 - 380) / 4],
      blue = s[(452 - 380) / 4];
    assert.ok(red < last && blue / red < ratio, `melanin ${melanin}: ${blue / red}`);
    assert.ok(red > s[(548 - 380) / 4]);
    if (melanin >= 0.17) assert.ok(blue / red < 0.2, `melanin ${melanin}: ${blue / red}`);
    last = red;
    ratio = blue / red;
  }
  assert.throws(() => skinReflectance({ melanin: 0.6 }), RangeError);
  assert.throws(() => skinReflectance({ hemoglobin: 0 }), RangeError);
  assert.throws(() => skinReflectance({}, { aperture: 0 }), RangeError);
  assert.throws(() => skinReflectance({}, { aperture: 4, illuminated: 3 }), RangeError);
});

test('an instrument port loses the light that spreads past it, red most', () => {
  // Red, which reaches furthest, loses most, and more through a smaller spot; blue and green, which leave within a
  // fraction of a millimetre, lose nothing a spectrophotometer could read (the share's sum is good to 0.2%, against
  // the instruments' 0.40 CIELAB repeatability, about 1% of reflectance).
  const total = skinReflectance(),
    eight = skinReflectance({}, port),
    three = skinReflectance({}, { aperture: 1.5, illuminated: 3 }),
    share = (s, w) => s[(w - 380) / 4] / total[(w - 380) / 4];
  for (const w of [648, 700]) assert.ok(share(three, w) < share(eight, w) && share(eight, w) < 0.97, `${w}`);
  assert.ok(share(eight, 700) < share(eight, 648));
  for (const s of [eight, three])
    for (const w of [452, 548]) assert.ok(Math.abs(share(s, w) - 1) < 0.005, `${w}: ${share(s, w)}`);
});

const inPublishedRanges = (name, { melanin, melaninBlend, hemoglobin, oxygenation }) => {
  assert.ok(melanin > 0 && melanin <= 0.5 && melaninBlend === 0.74, `${name}: melanin ${melanin}, ${melaninBlend}`);
  assert.ok(hemoglobin >= 0.001 && hemoglobin <= 0.1, `${name}: blood ${hemoglobin}`);
  assert.ok(oxygenation >= 0.39 && oxygenation <= 0.993, `${name}: oxygen ${oxygenation}`);
};
// Blood a real dermis holds, 0.5% to 3% (median 1.1%, quartiles 0.71% and 1.6%, in the upper dermis of 3,526
// forearms, Jonasson et al. 2023; the published range of Donner et al. 2008 reaches 10%, far past it), so a fit that
// needs more blood than skin has fails. The `dark` preset once took 10% at 39% oxygen, and the African cheek 6.2%.
const physiological = (name, { hemoglobin }) =>
  assert.ok(hemoglobin >= 0.005 && hemoglobin <= 0.03, `${name}: blood ${hemoglobin}`);

test('skin colour reaches the ColorChecker skin patches within the published parameter ranges', () => {
  // The light skin and dark skin patches of the ColorChecker (McCamy, Marcus and Davidson 1976, made to match the
  // reflectance of skin), the manufacturer's sRGB (194, 150, 130) and (115, 82, 68), decoded to linear.
  const linear = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4,
    patches = { light: labOfRgb([194, 150, 130].map(linear)), dark: labOfRgb([115, 82, 68].map(linear)) },
    best = { light: Infinity, dark: Infinity },
    tries = {
      light: [
        [0.01, 0.015, 0.02, 0.025, 0.03, 0.04],
        [0.005, 0.01, 0.02, 0.05],
        [0.75, 0.99],
      ],
      dark: [
        [0.07, 0.09, 0.11, 0.14],
        [0.02, 0.05, 0.1],
        [0.6, 0.99],
      ],
    };
  for (const [name, [melanins, bloods, oxygens]] of Object.entries(tries))
    for (const melanin of melanins)
      for (const melaninBlend of [0, 0.3, 0.74, 1])
        for (const hemoglobin of bloods)
          for (const oxygenation of oxygens)
            best[name] = Math.min(
              best[name],
              distance(labOfRgb(skinColor({ melanin, melaninBlend, hemoglobin, oxygenation })), patches[name]),
            );
  // The light patch within the colour bound. The dark patch (L* 38, a* 11.8, b* 13.7) is skin of typology angle
  // -45 to -30, where the model at measured blood is least red (docs/limits.md); it must stay nearer than the model
  // before the three-layer fix came (4.7).
  assert.ok(best.light < colourBound && best.dark < 4.7, JSON.stringify(best));
  const fair = skinColor(),
    dark = skinColor({ melanin: 0.3 });
  assert.ok(fair[0] > fair[1] && fair[1] > fair[2], 'skin is red over green over blue');
  assert.ok(dark[0] < fair[0] / 4);
});

test('fair skin has the spectrum and colour of measured fair skin, not a grey one', () => {
  // The five fairest of NIST's 100 inner-forearm spectra (Cooksey, Allen and Tsai 2017, 8/h, 25 mm port, its mirror
  // reflection included), every 20 nm from 400 to 720 nm, their CIELAB from the CIE 1931 observer and D65 at 1 nm, and
  // the physiology inside the published ranges fitted to each, spectrum and colour together as for the archive below
  // (the port is wide enough to lose no light).
  // Before the 2026-11-29 fixes no physiology came within 0.045 of any of them, or nearer than 4.0 CIELAB units.
  const measured = [
    [
      [
        0.284, 0.263, 0.303, 0.385, 0.409, 0.432, 0.442, 0.415, 0.423, 0.422, 0.564, 0.632, 0.652, 0.661, 0.671, 0.68,
        0.679,
      ],
      [73.6, 8.1, 13.2],
      { melanin: 0.0141, melaninBlend: 0.74, hemoglobin: 0.0047, oxygenation: 0.641 },
    ],
    [
      [
        0.297, 0.277, 0.311, 0.381, 0.396, 0.416, 0.422, 0.407, 0.418, 0.423, 0.543, 0.606, 0.627, 0.639, 0.651, 0.662,
        0.664,
      ],
      [72.9, 8.3, 11.9],
      { melanin: 0.0137, melaninBlend: 0.74, hemoglobin: 0.0062, oxygenation: 0.476 },
    ],
    [
      [
        0.233, 0.234, 0.279, 0.371, 0.403, 0.425, 0.427, 0.395, 0.401, 0.402, 0.544, 0.617, 0.642, 0.657, 0.672, 0.686,
        0.688,
      ],
      [72.5, 8.2, 13.5],
      { melanin: 0.016, melaninBlend: 0.74, hemoglobin: 0.0051, oxygenation: 0.691 },
    ],
    [
      [
        0.253, 0.243, 0.28, 0.379, 0.41, 0.432, 0.429, 0.393, 0.399, 0.408, 0.53, 0.594, 0.615, 0.626, 0.638, 0.651,
        0.651,
      ],
      [72.3, 7, 12.3],
      { melanin: 0.0153, melaninBlend: 0.74, hemoglobin: 0.0058, oxygenation: 0.39 },
    ],
    [
      [
        0.228, 0.227, 0.266, 0.344, 0.366, 0.39, 0.406, 0.402, 0.409, 0.428, 0.536, 0.597, 0.62, 0.634, 0.649, 0.662,
        0.665,
      ],
      [72.3, 7.7, 16.2],
      { melanin: 0.0203, melaninBlend: 0.74, hemoglobin: 0.003, oxygenation: 0.66 },
    ],
  ];
  for (const [spectrum, target, physiology] of measured) {
    inPublishedRanges('NIST', physiology);
    const r = Array.from(skinReflectance(physiology), (v) => v + mirror),
      rms = rmsAgainst(r, spectrum),
      error = distance(labOf(r), target);
    assert.ok(rms < spectrumBound && error < colourBound, `${JSON.stringify(physiology)}: ${rms}, ${error}`);
  }
  // The default skin like for like with the measured means, mirror included: its redness and yellowness against the
  // mean of 960 Caucasian forehead, cheek, back of hand and inner arm measurements (Xiao et al. 2017, d/8, D65), a* 9.0
  // and b* 14.6 (the old default was 7.9 and 12.7, 2.2 away), and, read through the 8 mm port, the archive's `light`
  // group's cheeks, in whose typology group it falls.
  const fair = labOf(Array.from(skinReflectance(), (v) => v + mirror)),
    read = labOf(readBy8mm({}));
  assert.ok(Math.hypot(fair[1] - 9, fair[2] - 14.6) < colourBound, `${fair}`);
  assert.ok(distance(read, [64.8, 11, 13.9]) < colourBound && typology(read) > 41 && typology(read) < 55, `${read}`);
});

// Group means of the International Skin Spectra Archive (Lu, Xiao, Pointer et al., Scientific Data 2025, CC BY 4.0;
// d/8 with the mirror reflection, its own D65 CIELAB): name, records, mean colour, mean spectrum every 20 nm from 400
// to 700 nm, and the physiology of this model fitted to both, read through the 8 mm port, with the blend at 74%
// eumelanin and the rest inside the published ranges: least squares on the 16 reflectances and the colour together, a
// CIELAB unit weighing as 0.032 of reflectance (the squared colour difference times 0.001), since the archive's mean
// colour is a measurement of its own, the mean of every record's CIELAB, not the colour of the mean spectrum.
const archive = [
  [
    'Caucasian inner arm',
    171,
    [63.5, 6, 13.5],
    [0.167, 0.166, 0.199, 0.266, 0.292, 0.308, 0.311, 0.295, 0.299, 0.313, 0.393, 0.435, 0.449, 0.458, 0.465, 0.472],
    { melanin: 0.0317, melaninBlend: 0.74, hemoglobin: 0.0133, oxygenation: 0.39 },
  ],
  [
    'Japanese inner arm',
    118,
    [66.3, 7.1, 16.5],
    [0.176, 0.18, 0.211, 0.269, 0.295, 0.318, 0.333, 0.325, 0.335, 0.349, 0.438, 0.488, 0.509, 0.521, 0.534, 0.543],
    { melanin: 0.0305, melaninBlend: 0.74, hemoglobin: 0.0054, oxygenation: 0.613 },
  ],
  [
    'Chinese inner arm',
    317,
    [61.9, 7.5, 16.3],
    [0.133, 0.142, 0.173, 0.226, 0.252, 0.273, 0.282, 0.27, 0.281, 0.296, 0.378, 0.424, 0.444, 0.457, 0.469, 0.481],
    { melanin: 0.0407, melaninBlend: 0.74, hemoglobin: 0.009, oxygenation: 0.39 },
  ],
  [
    'Thai inner arm',
    700,
    [59.8, 7.2, 19],
    [0.106, 0.117, 0.148, 0.193, 0.217, 0.237, 0.251, 0.252, 0.264, 0.284, 0.352, 0.389, 0.41, 0.425, 0.44, 0.449],
    { melanin: 0.0539, melaninBlend: 0.74, hemoglobin: 0.0053, oxygenation: 0.39 },
  ],
  [
    'Iraqi inner arm',
    148,
    [60.5, 6.7, 16.3],
    [0.126, 0.138, 0.17, 0.212, 0.234, 0.253, 0.264, 0.262, 0.275, 0.29, 0.357, 0.391, 0.409, 0.421, 0.43, 0.431],
    { melanin: 0.0458, melaninBlend: 0.74, hemoglobin: 0.0103, oxygenation: 0.39 },
  ],
  [
    'Arabian inner arm',
    107,
    [62.9, 7.5, 17],
    [0.145, 0.154, 0.182, 0.235, 0.259, 0.279, 0.291, 0.288, 0.299, 0.314, 0.394, 0.44, 0.463, 0.478, 0.494, 0.507],
    { melanin: 0.0388, melaninBlend: 0.74, hemoglobin: 0.0069, oxygenation: 0.45 },
  ],
  [
    'South Asian inner arm',
    116,
    [54.3, 8.2, 17.7],
    [0.086, 0.097, 0.118, 0.155, 0.176, 0.193, 0.202, 0.199, 0.21, 0.225, 0.286, 0.326, 0.349, 0.367, 0.385, 0.401],
    { melanin: 0.0696, melaninBlend: 0.74, hemoglobin: 0.0132, oxygenation: 0.39 },
  ],
  [
    'African inner arm',
    15,
    [42.8, 9.8, 18.1],
    [0.05, 0.055, 0.063, 0.077, 0.087, 0.097, 0.107, 0.114, 0.125, 0.139, 0.173, 0.202, 0.225, 0.249, 0.274, 0.298],
    { melanin: 0.1627, melaninBlend: 0.74, hemoglobin: 0.0054, oxygenation: 0.558 },
  ],
  [
    'Caucasian cheek',
    539,
    [61.7, 13.1, 14.1],
    [0.167, 0.168, 0.195, 0.231, 0.251, 0.271, 0.275, 0.255, 0.268, 0.275, 0.408, 0.473, 0.493, 0.505, 0.514, 0.522],
    { melanin: 0.0333, melaninBlend: 0.74, hemoglobin: 0.0265, oxygenation: 0.993 },
  ],
  [
    'Japanese cheek',
    118,
    [64.3, 12.2, 15.2],
    [0.181, 0.184, 0.213, 0.248, 0.269, 0.292, 0.302, 0.287, 0.3, 0.306, 0.436, 0.507, 0.535, 0.55, 0.564, 0.574],
    { melanin: 0.029, melaninBlend: 0.74, hemoglobin: 0.0158, oxygenation: 0.993 },
  ],
  [
    'Chinese cheek',
    423,
    [61, 11.5, 15],
    [0.146, 0.154, 0.184, 0.218, 0.239, 0.261, 0.268, 0.254, 0.264, 0.273, 0.385, 0.448, 0.473, 0.488, 0.501, 0.512],
    { melanin: 0.0379, melaninBlend: 0.74, hemoglobin: 0.0206, oxygenation: 0.953 },
  ],
  [
    'Thai cheek',
    699,
    [58.6, 10.1, 18.6],
    [0.114, 0.122, 0.149, 0.18, 0.2, 0.221, 0.235, 0.235, 0.248, 0.268, 0.35, 0.396, 0.42, 0.438, 0.455, 0.466],
    { melanin: 0.0547, melaninBlend: 0.74, hemoglobin: 0.0097, oxygenation: 0.907 },
  ],
  [
    'Iraqi cheek',
    149,
    [57.9, 11.8, 15.8],
    [0.12, 0.131, 0.158, 0.187, 0.204, 0.222, 0.228, 0.223, 0.237, 0.253, 0.347, 0.398, 0.422, 0.436, 0.448, 0.451],
    { melanin: 0.0492, melaninBlend: 0.74, hemoglobin: 0.0245, oxygenation: 0.913 },
  ],
  [
    'Arabian cheek',
    107,
    [59.8, 13.9, 17.6],
    [0.132, 0.137, 0.163, 0.196, 0.216, 0.236, 0.246, 0.238, 0.251, 0.266, 0.384, 0.455, 0.485, 0.505, 0.525, 0.541],
    { melanin: 0.0421, melaninBlend: 0.74, hemoglobin: 0.0196, oxygenation: 0.993 },
  ],
  [
    'South Asian cheek',
    198,
    [55.1, 9.6, 17.5],
    [0.097, 0.109, 0.131, 0.158, 0.177, 0.195, 0.207, 0.206, 0.219, 0.232, 0.307, 0.349, 0.371, 0.388, 0.404, 0.418],
    { melanin: 0.0643, melaninBlend: 0.74, hemoglobin: 0.0149, oxygenation: 0.597 },
  ],
  [
    'African cheek',
    278,
    [40.1, 10.2, 14.8],
    [0.055, 0.058, 0.065, 0.072, 0.079, 0.086, 0.094, 0.1, 0.11, 0.122, 0.154, 0.181, 0.202, 0.225, 0.249, 0.273],
    { melanin: 0.1705, melaninBlend: 0.74, hemoglobin: 0.0283, oxygenation: 0.669 },
  ],
];

test('skin reaches the measured skin of every ethnic group in the archive, inner arm and cheek', () => {
  // Each group comes from one or two datasets, each read with one aperture and pressure the archive does not record
  // per dataset, so the larger of its two mean aperture differences, 3.04 at the firmer pressure (Lu et al. 2025),
  // bounds the colour here. Measured 0.3 to 2.5; the Arabian and Iraqi cheeks are the farthest (docs/limits.md).
  for (const [name, , target, spectrum, physiology] of archive) {
    inPublishedRanges(name, physiology);
    if (name.startsWith('African')) physiological(name, physiology);
    const r = readBy8mm(physiology),
      rms = rmsAgainst(r, spectrum),
      error = distance(labOf(r), target);
    assert.ok(rms < spectrumBound && error < 3.04, `${name}: ${rms}, ${error} (${labOf(r)})`);
  }
});

test('the skinTones presets are the fits to their typology groups, very light to dark', () => {
  // The six groups of the individual typology angle (Chardon et al. 1991; Del Bino and Bernerd 2013), all 2,511
  // archive cheeks: records, mean colour and mean spectrum. Mexican adults (PRODER 2019, wrist and back of hand;
  // Solis, Guemez and Campos Vazquez 2023) have a median ITA of 15.4, inside `tan`; no open spectra of Hispanic or
  // Latino skin were found, so that is all that places them.
  const groups = {
      veryLight: [
        44,
        [67.9, 10.4, 11.3],
        [0.246, 0.239, 0.27, 0.311, 0.332, 0.353, 0.356, 0.332, 0.342, 0.346, 0.48, 0.542, 0.559, 0.567, 0.573, 0.576],
      ],
      light: [
        538,
        [64.8, 11, 13.9],
        [0.187, 0.19, 0.221, 0.26, 0.281, 0.303, 0.311, 0.294, 0.306, 0.315, 0.439, 0.498, 0.518, 0.529, 0.538, 0.544],
      ],
      intermediate: [
        828,
        [61.1, 11.8, 16.2],
        [0.139, 0.147, 0.176, 0.211, 0.231, 0.253, 0.262, 0.251, 0.265, 0.278, 0.389, 0.449, 0.472, 0.487, 0.501, 0.51],
      ],
      tan: [
        614,
        [56.9, 11.6, 18.3],
        [0.102, 0.11, 0.136, 0.165, 0.184, 0.204, 0.215, 0.212, 0.226, 0.241, 0.332, 0.385, 0.412, 0.431, 0.449, 0.461],
      ],
      brown: [
        316,
        [48.2, 11.4, 18.7],
        [0.066, 0.072, 0.086, 0.103, 0.117, 0.131, 0.141, 0.145, 0.157, 0.172, 0.231, 0.27, 0.296, 0.318, 0.34, 0.359],
      ],
      dark: [
        171,
        [35.8, 9.3, 11.8],
        [
          0.051, 0.052, 0.055, 0.059, 0.063, 0.068, 0.073, 0.078, 0.085, 0.093, 0.115, 0.135, 0.155, 0.175, 0.198,
          0.221,
        ],
      ],
    },
    classes = {
      veryLight: [55, 90],
      light: [41, 55],
      intermediate: [28, 41],
      tan: [10, 28],
      brown: [-30, 10],
      dark: [-90, -30],
    };
  let previous = 0;
  for (const [tone, [, target, spectrum]] of Object.entries(groups)) {
    const physiology = skinTones[tone];
    inPublishedRanges(tone, physiology);
    physiological(tone, physiology);
    // Dark skin at physiological blood and oxygen: neither on a limit of its range (it once took both).
    if (tone === 'dark')
      assert.ok(physiology.oxygenation > 0.39 && physiology.oxygenation < 0.993, JSON.stringify(physiology));
    const r = readBy8mm(physiology),
      got = labOf(r),
      rms = rmsAgainst(r, spectrum),
      [low, high] = classes[tone];
    assert.ok(rms < spectrumBound && distance(got, target) < colourBound, `${tone}: ${rms}, ${distance(got, target)}`);
    // Each preset sits in its own group, and darker groups take more melanin.
    assert.ok(typology(got) > low && typology(got) < high, `${tone}: ITA ${typology(got)}`);
    assert.ok(physiology.melanin > previous, tone);
    previous = physiology.melanin;
  }
});

test('any melanin between the presets lands on measured skin, not only the presets', () => {
  // The archive's 2,511 cheeks binned by typology angle: bin, records and mean colour (computed here from the records).
  const bins = [
      [[-90, -45], 99, [33.5, 8.3, 9.7]],
      [[-45, -30], 72, [39, 10.6, 14.7]],
      [[-30, -15], 80, [42.9, 11.2, 17.3]],
      [[-15, 0], 99, [47.7, 11.2, 19]],
      [[0, 10], 137, [51.8, 11.7, 19.3]],
      [[10, 20], 244, [55.2, 11.6, 18.9]],
      [[20, 28], 370, [58.1, 11.6, 18]],
      [[28, 35], 463, [60.3, 11.7, 16.7]],
      [[35, 41], 365, [62.1, 11.8, 15.6]],
      [[41, 48], 339, [64.1, 11.2, 14.5]],
      [[48, 55], 199, [66, 10.5, 13]],
      [[55, 90], 44, [67.9, 10.4, 11.3]],
    ],
    // The measured colour at a typology angle: the bin means, by straight lines between their own angles.
    locus = (angle) => {
      const points = bins.map(([, , lab]) => [typology(lab), lab]);
      for (let i = 1; i < points.length; i++)
        if (angle <= points[i][0] || i === points.length - 1) {
          const [a0, l0] = points[i - 1],
            [a1, l1] = points[i],
            t = Math.min(1, Math.max(0, (angle - a0) / (a1 - a0)));
          return l0.map((v, c) => v + t * (l1[c] - v));
        }
    };
  // Melanin alone at the default blend, blood and oxygen, set to each bin's lightness (L*): every bin, all 2,511
  // cheeks, the darkest included, within the colour bound. With the bare 1.4 surface the bins below ITA -15 were 2.9
  // to 6.0 away (the darkest 6.0, too yellow and too red), and the two-layer model, its melanin spread through 0.25
  // mm, missed the lighter bins by 1.8 to 7.2 at its own defaults.
  for (const [[low], , target] of bins) {
    let lo = Math.log(0.001),
      hi = Math.log(0.5);
    for (let i = 0; i < 16; i++) {
      const m = (lo + hi) / 2;
      if (labOf(readBy8mm({ melanin: Math.exp(m) }))[0] > target[0]) lo = m;
      else hi = m;
    }
    const got = labOf(readBy8mm({ melanin: Math.exp((lo + hi) / 2) }));
    assert.ok(distance(got, target) < colourBound, `ITA from ${low}: ${got} against ${target}`);
  }
  // Halfway between neighbouring presets, in every parameter: the measured colour at the angle it lands on.
  const tones = Object.values(skinTones);
  for (let i = 1; i < tones.length; i++) {
    const half = Object.fromEntries(Object.keys(tones[i]).map((k) => [k, (tones[i - 1][k] + tones[i][k]) / 2])),
      got = labOf(readBy8mm(half)),
      target = locus(typology(got));
    assert.ok(distance(got, target) < colourBound, `${JSON.stringify(half)}: ${got} against ${target}`);
  }
});

// The model's profile in real space, from its frequency profile, and the fit skin() draws with.
const dk = 0.01,
  kmax = 300,
  radii = [0.05, 0.1, 0.2, 0.4, 0.7, 1, 1.5, 2, 3];
function realProfile(physiology) {
  const samples = [[], [], []];
  for (let k = dk / 2; k < kmax; k += dk) {
    const f = skinFrequency(physiology, k);
    for (let c = 0; c < 3; c++) samples[c].push(f[c]);
  }
  return (c, r) => enclosedFrom(samples[c], dk, r);
}
const skins = { 'very fair': 0.002, fair: 0.025, olive: 0.06, dark: 0.3 },
  profiles = Object.fromEntries(Object.entries(skins).map(([name, melanin]) => [name, realProfile({ melanin })]));

test("skin's fitted Gaussians hold the model's multipole profile", () => {
  for (const [name, melanin] of Object.entries(skins)) {
    const fit = skinProfileOf({ melanin }),
      real = profiles[name];
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(fit.reduce((s, row) => s + row[1 + c], 0) - 1) < 1e-9);
      for (const r of radii) {
        const want = real(c, r),
          got = gaussiansEnclosed(fit, c, r);
        assert.ok(Math.abs(got - want) < 0.025, `${name} channel ${c} at ${r} mm: ${got} against ${want}`);
      }
    }
  }
});

test('the published profile holds fair skin and misses melanin-rich skin, which skin({ melanin }) fixes', () => {
  // Fair: the published fit's median radius is within a factor of 2 of the model's in every colour.
  const fair = profiles.fair;
  for (let c = 0; c < 3; c++) {
    const ratio = median((r) => gaussiansEnclosed(skinPublishedProfile, c, r)) / median((r) => fair(c, r));
    assert.ok(ratio > 0.5 && ratio < 2, `fair channel ${c}: ${ratio}`);
  }
  // Dark (melanin 0.3): the epidermis absorbs what the dermis would spread, so half the red leaves close to where it
  // entered; the published fit spreads it more than twice as far (measured 4.6 times), past the factor that counts as
  // holding fair skin above. The physiology's own fit keeps it.
  const dark = profiles.dark,
    want = median((r) => dark(0, r));
  assert.ok(median((r) => gaussiansEnclosed(skinPublishedProfile, 0, r)) > 2 * want);
  assert.ok(Math.abs(median((r) => gaussiansEnclosed(skinProfileOf({ melanin: 0.3 }), 0, r)) - want) < 0.25 * want);
  // The material carries its physiology, and draws with that profile through thin parts too.
  const feature = skin({ melanin: 0.3, hemoglobin: 0.01 });
  assert.deepEqual(feature.serialization(), { unitsPerMeter: 1, thickness: 0.004, melanin: 0.3, hemoglobin: 0.01 });
  assert.deepEqual(skin().serialization(), { unitsPerMeter: 1, thickness: 0.004 });
  assert.throws(() => skin({ oxygenation: 2 }), RangeError);
});

test("the model's profile against Christensen and Burley 2015's Monte Carlo fit for the same dermis", () => {
  // Their searchlight curve for surface albedo A and volume mean free path l (here the dermis's 1 / sigma_t', Donner
  // and Jensen's Eq. 5 and 8, isotropic by similarity): s = 1.85 - A + 7 |0.8 - A|^3, and the share within r is
  // 1 - e^(-s r / l) / 4 - 3 e^(-s r / 3 l) / 4. The dermis absorbs as the model's does at the default physiology:
  // 1.3% blood at 75% oxygen (Prahl's molar extinction, oxy and deoxy, in 1 / (cm M) at 648, 548 and 452 nm, at 150
  // g / l), the bloodless baseline's exponential term and 65% water (Pope and Fry 1997, in 1 / cm). Diffusion is
  // known to spread light further than Monte Carlo near the source; the medians stay within a factor of 2.5.
  const fair = profiles.fair,
    colour = skinColor({ melanin: skins.fair }),
    wavelength = [648, 548, 452],
    hemoglobin = [
      [379.2, 3857.6],
      [46660, 52496],
      [58864, 62640],
    ],
    water = [0.003506, 0.000532, 0.0000841];
  for (let c = 0; c < 3; c++) {
    const w = wavelength[c],
      [oxy, deoxy] = hemoglobin[c],
      blood = ((0.013 * 2.303 * 150) / 64500 / 10) * (0.75 * oxy + 0.25 * deoxy),
      absorb = blood + 0.987 * 8.53 * Math.exp(-(w - 154) / 66.2) + (0.65 * water[c]) / 10,
      scatter = (14.74 * w ** -0.22 + 2.2e11 * w ** -4) / 2,
      length = 1 / (scatter + absorb),
      a = colour[c],
      s = 1.85 - a + 7 * Math.abs(0.8 - a) ** 3,
      burley = median((r) => 1 - Math.exp((-s * r) / length) / 4 - (3 * Math.exp((-s * r) / (3 * length))) / 4),
      ratio = median((r) => fair(c, r)) / burley;
    assert.ok(ratio > 1 / 2.5 && ratio < 2.5, `channel ${c}: ${ratio}`);
  }
});
