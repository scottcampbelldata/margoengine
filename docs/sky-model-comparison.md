# Margo's day sky models against measured clear skies

KB-SKY-DEFAULTMODEL1 (docs/known-bugs.md): which day model should `Sky` use by default? This page compares what
Margo draws with each of its day skies against measured clear-sky radiance, and recommends a default with the numbers.
It changes nothing; switching the default is a separate decision.

Measured 2026-11-30 on the workstation (NVIDIA RTX A6000, Chromium WebGPU), `@margoengine/sky` as built from this tree,
with the turbidity haze of KB-SKY-BRUNETONAEROSOL1 (`hazeScattering`).

## Short answer

- **Keep `preetham` as the default for now, but the gap has closed.** Over seven measured clear skies its shape error
  (16.8 % RMS relative luminance after scaling to the measured mean) and colour error (xy RMS 0.019) are still a little
  under the `bruneton` defaults (23.6 %, 0.023) and well under `HillaireSky` (30.8 %, 0.037).
- **Preetham is still wrong where KB-SKY-PREETHAMHORIZON1 said.** With the sun 9 degrees up its horizon is 33 % too red
  and 27 % short of blue (horizon xy RMS 0.049), and it is 2.1 to 4.1 times too bright in absolute terms.
- **Bruneton's air now holds real haze** (KB-SKY-BRUNETONAEROSOL1, 2026-11-30). `turbidity` T sets the aerosol optical
  depth at 550 nm to (T - 1) x 0.108 as Preetham et al. (1999) define turbidity (it was 0.0027 at T 2 before, a
  fortieth of that). The default (T 2, 0.108) lost its blue excess (blue bias +31 % to -4 % over all captures, +45 % to
  -5 % on the horizon) and its colour error halved (xy 0.040 to 0.023). Its best turbidity is now 1.5 at every capture,
  next to the 1.58 that the air inverted from these very days by Bruneton (2016), optical depth 0.063, gives; drawn in
  that air (through `atmosphere`, not fitted) it beats Preetham on shape (16.3 %) and matches it on colour (xy 0.018).
- **Recommendation:** switch the default to `bruneton` at a turbidity of about 1.5 to 1.6 once its absolute brightness
  (1.2 times the measured) and its high-sun blue are confirmed on film stills; at T 2, today's default, it is still a
  little hazier than these days were.

## Data

Kider, Knowlton, Newlin, Li and Greenberg (2014) scanned the clear sky over Cornell University (42.443449 N,
76.481962 W) at 81 directions with a spectroradiometer, 350 to 2500 nm (sky-measurements-2014, Apache-2.0). Seven
captures were taken, chosen to span the sun heights the data hold:

| capture (EDT) | sun altitude | sun azimuth (from north) |
| --- | --- | --- |
| 2013-09-24 07:50 | 9.2 | 99.4 |
| 2013-05-27 09:30 | 41.1 | 98.1 |
| 2013-09-24 13:40 | 45.8 | 195.2 |
| 2013-09-24 13:10 | 46.8 | 184.5 |
| 2013-05-27 10:30 | 51.8 | 111.2 |
| 2013-05-27 12:00 | 65.2 | 143.0 |
| 2013-05-27 13:30 | 68.2 | 197.1 |

The 07:50 capture is the only low sun in the data set (the scans run 07:50 and 09:30 to 13:40), so the low band rests
on one sky.

Each spectrum is weighted by the CIE 1931 2 degree colour matching functions (360 to 830 nm, 1 nm) and 683 lm/W, giving
XYZ with Y in cd/m^2 (packages/sky/test/fixtures/kider2014/captures.json, with its NOTICE.md). Two readings of the data
were settled first, since neither the README nor the supplement states them:

- **Time:** EDT (UTC-4); the supplement labels its 12:15 figure "12:15 EDT".
- **Azimuth:** the file names count azimuth from north the other way round (west 90, south 180, east 270). Read so, the
  brightest sample lies 3.4 degrees from the computed sun at 07:50 and 6.9 to 9.8 degrees from it at 09:30, 12:00 and
  13:30 (the nearest samples there); read clockwise, the 07:50 peak falls in the west, away from a sun 9 degrees up in
  the east. Searching rotations and both senses for the one that puts the brightest samples round the sun, the opposite
  sense is never best, and the best rotation is 0 to 10 degrees from this reading for five captures (18 and 24 for the
  two high-sun ones, where the 72 degree ring has a sample only every 45 degrees).

The sun's place is `@margoengine/sky/astro` `sunPosition` (Meeus, low-accuracy solar position, refraction on).

## Method

1. **What Margo draws.** tools/sky-compare/sky-compare.html attaches each sky to a WebGPU engine, aims a 1 degree camera
   along each of the 81 directions and reads the HDR scene (Bloom's capture at strength 0, exposure 0, before any tone
   curve) back as the mean of the centre 4 x 4 pixels, in the sky's own units. The readings are proven against the
   Preetham shader's CPU twin (packages/sky/test/preetham-reference.js): the worst gap of any channel at any sample
   outside the sun cone, over 17 turbidities and 7 captures, is 8.6e-4 (half-float rounding), so the reads land on the
   directions asked for and hold what the shader computes.
2. **Skies drawn per capture**, with the capture's sun as `sunDirection`:
   - `preetham`, turbidity 2 to 10 in steps of 0.5 (Margo reads values under 2 as 2);
   - `bruneton`, turbidity 1 to 10 (11 values) with `groundAlbedo` 0 (default) and 0.2;
   - `bruneton` in the measured air ("bruneton-air"): turbidity 3, `groundAlbedo` 0.2 (grass), `atmosphere` with
     `mieAnisotropy` 0.704, `mieColor` 0.889 (single-scattering albedo 0.8), `ozone` 1 and `mie` 0.15 to 0.73. These are the
     values Bruneton (2016, sec. 14.2) inverted from these same captures with libRadtran: Angstrom alpha 0.816 and beta
     0.0384, so an aerosol optical depth of 0.0384 x 0.55^-0.816 = 0.063 at 550 nm, which is `mie` 0.29 at turbidity 3
     (Margo's haze optical depth there is (3 - 1) x 0.108 = 0.216), the same as turbidity 1.58 alone;
   - `HillaireSky` (`@margoengine/sky/hillaire`) at its defaults (Earth's air of Hillaire 2020; it has no turbidity).
3. **Samples.** Those within 15 degrees of the sun are left out (3 to 5 per capture): the sun's disc and glow, which
   no model here draws as measured (Bruneton 2016 sec. 14 finds every model low there), and the scanner's own
   circumsolar readings, which are uneven (at 2013-05-27 10:30 the sample 1.8 degrees from the sun reads below one 13
   degrees away; on 2013-09-24 afternoon the circumsolar samples are weaker than the horizon below the sun).
4. **Scores** (tools/sky-compare/analyse.mjs). Model linear sRGB goes to XYZ by the IEC 61966-2-1 matrix and the
   measured XYZ to linear sRGB by its inverse.
   - *Absolute:* the model's mean luminance over the measured mean, in cd/m^2. Preetham's unit is 20,000 cd/m^2 (its
     zenith luminance is in kcd/m^2 and Margo draws 0.05 of it); Bruneton and HillaireSky put the sun at 20 units above
     the air, so one unit is the luminous solar constant 133.8 klx over 20 (6,690 cd/m^2), corrected for the Earth-Sun
     distance on the day. Lit scenes rescale the sky to the engine light's units (`balance`), so this column says how
     far each model's own brightness is from the real one, not what a lit scene shows.
   - *Shape:* the model scaled so its mean luminance equals the measured mean; then the RMS of the relative luminance
     error, the mean signed relative error of each linear sRGB channel (positive: too much of it), and the RMS of the
     CIE 1931 xy distance. Each over all kept samples and over the horizon ring (altitude 12.1 degrees, the one ring
     below 15).
   - *Fitted:* turbidity (Preetham, Bruneton) or `mie` (bruneton-air) chosen per capture by least squares on the shape's
     relative luminance error over the drawn grid.

## Results

### By sun band (mean over the captures in each band)

| sun band | sky | captures | absolute | lum RMS | R / G / B bias | xy RMS | horizon lum RMS | horizon B bias | horizon xy RMS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| low (9 deg) | preetham default (T 2) | 1 | 4.07 | 10.9% | +24% / -2% / -21% | 0.0375 | 11.9% | -27% | 0.0489 |
| low (9 deg) | preetham fitted | 1 | 4.07 | 10.9% | +24% / -2% / -21% | 0.0375 | 11.9% | -27% | 0.0489 |
| low (9 deg) | bruneton default (T 2, albedo 0) | 1 | 1.48 | 18.1% | +1% / -7% / -24% | 0.0323 | 22.5% | -28% | 0.0418 |
| low (9 deg) | bruneton fitted | 1 | 1.37 | 9.3% | -2% / -1% / -14% | 0.0212 | 8.9% | -16% | 0.0292 |
| low (9 deg) | bruneton, measured air (mie 0.29) | 1 | 1.21 | 8.2% | +10% / -4% / -5% | 0.0140 | 8.3% | -10% | 0.0190 |
| low (9 deg) | bruneton, measured air fitted | 1 | 1.17 | 7.2% | +8% / -3% / -1% | 0.0110 | 6.3% | -5% | 0.0141 |
| low (9 deg) | hillaire default | 1 | 1.01 | 16.6% | +1% / +4% / +14% | 0.0187 | 19.8% | +12% | 0.0149 |
| mid (41-52 deg) | preetham default (T 2) | 4 | 2.89 | 16.8% | -2% / +2% / +7% | 0.0154 | 18.3% | +5% | 0.0109 |
| mid (41-52 deg) | preetham fitted | 4 | 2.89 | 16.8% | -2% / +2% / +7% | 0.0154 | 18.3% | +5% | 0.0109 |
| mid (41-52 deg) | bruneton default (T 2, albedo 0) | 4 | 1.25 | 25.3% | -7% / -3% / -5% | 0.0203 | 17.1% | -7% | 0.0163 |
| mid (41-52 deg) | bruneton fitted | 4 | 1.17 | 18.5% | -13% / +1% / +8% | 0.0194 | 20.9% | +13% | 0.0156 |
| mid (41-52 deg) | bruneton, measured air (mie 0.29) | 4 | 1.28 | 17.2% | -5% / +1% / +7% | 0.0160 | 19.8% | +10% | 0.0129 |
| mid (41-52 deg) | bruneton, measured air fitted | 4 | 1.34 | 16.1% | -2% / -0% / +2% | 0.0134 | 17.2% | +3% | 0.0097 |
| mid (41-52 deg) | hillaire default | 4 | 1.04 | 32.7% | -17% / +8% / +30% | 0.0351 | 39.1% | +42% | 0.0287 |
| high (65-68 deg) | preetham default (T 2) | 2 | 2.19 | 19.7% | -4% / +3% / +12% | 0.0164 | 21.2% | +18% | 0.0112 |
| high (65-68 deg) | preetham fitted | 2 | 2.19 | 19.2% | -2% / +5% / +11% | 0.0149 | 17.0% | +4% | 0.0094 |
| high (65-68 deg) | bruneton default (T 2, albedo 0) | 2 | 0.96 | 23.1% | -8% / +1% / +8% | 0.0238 | 16.0% | +10% | 0.0276 |
| high (65-68 deg) | bruneton fitted | 2 | 0.81 | 17.6% | -18% / +3% / +22% | 0.0327 | 19.8% | +33% | 0.0383 |
| high (65-68 deg) | bruneton, measured air (mie 0.29) | 2 | 1.07 | 18.5% | -10% / +3% / +18% | 0.0246 | 23.0% | +30% | 0.0282 |
| high (65-68 deg) | bruneton, measured air fitted | 2 | 1.18 | 16.3% | -3% / +2% / +10% | 0.0175 | 18.1% | +16% | 0.0199 |
| high (65-68 deg) | hillaire default | 2 | 0.94 | 34.0% | -26% / +6% / +38% | 0.0487 | 39.9% | +66% | 0.0455 |
| all | preetham default (T 2) | 7 | 2.86 | 16.8% | +2% / +2% / +4% | 0.0189 | 18.2% | +4% | 0.0164 |
| all | preetham fitted | 7 | 2.86 | 16.6% | +2% / +2% / +4% | 0.0184 | 17.0% | +0% | 0.0159 |
| all | bruneton default (T 2, albedo 0) | 7 | 1.20 | 23.6% | -6% / -3% / -4% | 0.0230 | 17.6% | -5% | 0.0231 |
| all | bruneton fitted | 7 | 1.09 | 16.9% | -13% / +1% / +9% | 0.0235 | 18.8% | +14% | 0.0240 |
| all | bruneton, measured air (mie 0.29) | 7 | 1.21 | 16.3% | -4% / +1% / +8% | 0.0182 | 19.1% | +13% | 0.0181 |
| all | bruneton, measured air fitted | 7 | 1.27 | 14.9% | -1% / +0% / +4% | 0.0142 | 15.9% | +6% | 0.0132 |
| all | hillaire default | 7 | 1.01 | 30.8% | -17% / +7% / +30% | 0.0366 | 36.6% | +44% | 0.0316 |

### Per capture (default skies and the measured air)

Each cell: lum RMS / xy RMS / horizon xy RMS / absolute.

| capture (EDT) | sun alt | preetham default | bruneton default | bruneton, measured air (mie 0.29) | hillaire default |
| --- | --- | --- | --- | --- | --- |
| 2013-09-24 07:50 | 9.2 | 10.9% / 0.037 / 0.049 / 4.07 | 18.1% / 0.032 / 0.042 / 1.48 | 8.2% / 0.014 / 0.019 / 1.21 | 16.6% / 0.019 / 0.015 / 1.01 |
| 2013-05-27 09:30 | 41.1 | 14.6% / 0.018 / 0.007 / 2.58 | 21.6% / 0.019 / 0.015 / 1.10 | 13.6% / 0.019 / 0.016 / 1.10 | 33.2% / 0.041 / 0.038 / 0.88 |
| 2013-09-24 13:40 | 45.8 | 16.8% / 0.013 / 0.015 / 3.33 | 29.7% / 0.021 / 0.017 / 1.46 | 18.8% / 0.012 / 0.009 / 1.49 | 31.2% / 0.026 / 0.018 / 1.21 |
| 2013-09-24 13:10 | 46.8 | 16.6% / 0.012 / 0.014 / 3.22 | 30.3% / 0.021 / 0.015 / 1.42 | 18.4% / 0.012 / 0.008 / 1.45 | 30.7% / 0.028 / 0.020 / 1.18 |
| 2013-05-27 10:30 | 51.8 | 19.3% / 0.019 / 0.007 / 2.41 | 19.7% / 0.021 / 0.017 / 1.03 | 17.8% / 0.021 / 0.019 / 1.08 | 35.7% / 0.045 / 0.039 / 0.90 |
| 2013-05-27 12:00 | 65.2 | 16.0% / 0.014 / 0.008 / 2.29 | 17.4% / 0.021 / 0.024 / 0.98 | 14.5% / 0.022 / 0.025 / 1.11 | 29.4% / 0.046 / 0.042 / 0.98 |
| 2013-05-27 13:30 | 68.2 | 23.4% / 0.018 / 0.015 / 2.09 | 28.8% / 0.026 / 0.031 / 0.95 | 22.5% / 0.027 / 0.032 / 1.04 | 38.5% / 0.051 / 0.049 / 0.90 |

Fitted values: Preetham's best turbidity is 2, the lowest Margo draws, at six captures and 2.5 at one (13:30), so the
measured skies are at least as clear as the fit can go. Bruneton's best turbidity is 1.5 at every capture (albedo 0.2
on 2013-09-24, 0 on 2013-05-27), an optical depth of 0.054 against the inverted 0.063; in the measured air the best
`mie` is 0.22 (07:50), 0.29 (2013-09-24 afternoon) and 0.44 (2013-05-27), optical depths of 0.048 to 0.095.

### What the numbers say

- **Preetham** has the best default shape and colour at mid and high sun, but its colour comes apart at low sun: red
  +24 % and blue -21 % over the whole sky at 07:50, +33 % and -27 % on the horizon, the warm-grey horizon of
  KB-SKY-PREETHAMHORIZON1. Its absolute brightness is 2 to 4 times the measured, as Bruneton (2016) found for the
  spectral model (about twice). Zotti, Wilkie and Purgathofer (2007) found the same family of faults against their
  measured skies and the CIE 2003 standard skies: a horizon too bright for a low sun even at turbidity 2.4, the
  antisolar sky 2 to 5 times too bright with a low sun, too weak a rise toward the sun, and a fit valid only for
  turbidity 2 to 6.
- **Bruneton (defaults)** at turbidity 2 now carries an optical depth of 0.108, a little more than these days had, and
  is nearly neutral in colour over all captures (-6 % red, -4 % blue; -5 % blue on the horizon). Before the haze fix
  its air held almost no aerosol and it was +31 % blue (+45 % on the horizon) with xy RMS 0.040; it is now 0.023. At
  low sun the haze leaves it short of blue (-24 %), which its fitted turbidity 1.5 halves.
- **Bruneton in the measured air** shows the model itself is sound: with one set of inverted parameters and no fit to
  this score it is ahead of Preetham on shape (16.3 % against 16.8 %) and level on colour overall, clearly better at
  low sun and close to the right brightness. A remaining blue excess at high sun (+18 %) matches the aerosol the fit
  wants there (`mie` 0.44, an optical depth of 0.095), so a fixed air does not suit every hour; the model's grey Mie
  (Angstrom alpha 0) and the coarse 8 x 16 x 32 x 8 table are the other suspects, not separated here.
- **HillaireSky** uses Earth's air of Hillaire 2020 (Mie scattering 3.996e-6 /m, also nearly aerosol-free) and so shows
  the same blue excess as Bruneton's defaults. Its absolute brightness is the closest to the measured (1.01).

## Cost on this GPU

Indicative only: the build phase defers wall-clock benchmarks (scripts/speed-phase.json), so these are not gates. RTX
A6000, Chromium WebGPU, 3840 x 2160 HDR scene, looking 20 degrees up; "throughput" is the least, over 7 rounds, of the
mean frame time of 120 frames queued back to back (the GPU kept busy), so the difference from the frame without a sky
is the sky's GPU time (`node tools/sky-compare/sky-compare.mjs --cost`).

| sky | ms per frame (throughput) | sky's share | single frame, GPU waited (median) |
| --- | --- | --- | --- |
| no sky | 1.60 | - | 3.9 |
| preetham | 1.96 | +0.37 | 3.7 |
| bruneton | 2.30 | +0.71 | 4.0 |
| bruneton, tables rebuilt every frame | 2.60 | +1.00 | 4.9 |
| bruneton, albedo 0.2, rebuilt every frame | 2.69 | +1.09 | 4.7 |
| HillaireSky | 1.78 | +0.18 | 3.8 |

Table build: a Bruneton table rebuild (on a change of turbidity, ground albedo or `atmosphere`) costs about 0.3 ms
(0.4 ms with the ground term) on top of the frame; the tables are built once and kept while those stay the same.
HillaireSky redraws its 192 x 108 sky-view table every frame, which is in its +0.18 ms.

GPU memory of each model's tables (rgba16float, 8 bytes a texel), from the allocations in the source:

| sky | tables | bytes |
| --- | --- | --- |
| every `Sky` | transmittance 128 x 32 | 32,768 |
| preetham | none more | 0 |
| bruneton | four 128 x 256 and one 128 x 768 (orders, density, the table read) | 1,835,008 (1.75 MiB) |
| bruneton, `groundAlbedo` above 0 | ground irradiance 64 x 1, a 16 B uniform | 528 |
| HillaireSky | transmittance 256 x 64, multiple scattering 32 x 32, sky-view 192 x 108 | 305,152 (298 KiB) |

## Hosek-Wilkie

Not compared here. Margo has no Hosek-Wilkie model: its fitted coefficients are published only in the authors' source
code, which the clean-room rule keeps out (docs/limits.md, Batch 168), and no paper prints its radiance at the 81
directions of these captures, so there is nothing to score sample by sample. What is published on this same data set:
Bruneton (2016, Table 2) gives the RMS spectral radiance error over the captures as Preetham 88.1, Hosek-Wilkie 41.5,
Bruneton 11.3, Haber 14.7 and Nishita96 18.3 mW/(m^2 sr nm), with turbidity 2.53 for Preetham and Hosek-Wilkie (their
best fits 2.33 and 2.62); Kider et al. (2014) compared six models on the same captures. Those errors are absolute
spectral errors, mostly the brightness Preetham overstates, not this page's shape and colour scores, so they are not
put in the tables above.

## Limits of this comparison

- One site, two days, seven captures, 81 directions each, of which 3 to 5 near the sun are left out; one low-sun sky.
- The shape scores scale each sky to the measured mean, so they judge distribution and colour, not exposure.
- Luminance and xy come from the CIE 1931 observer on the measured spectra and from the sRGB matrix on the models'
  RGB; a model drawn in RGB cannot hold the spectrum, so its xy is the closest a renderer shows.
- The Bruneton measured air comes from a libRadtran inversion (Bruneton 2016), not an instrument on the day; and Margo's
  Mie is wavelength-independent where the inversion's alpha 0.816 is not.
- Only the clear sky: no clouds, no twilight (sun under 9 degrees), no night.

## How to reproduce

From the repository root, packages built (`packages/core`, `packages/post`, `packages/sky`):

1. Download the captures (each about 1.4 MB) and the CIE table into a new empty folder outside the source tree, for
   example `.lane/skycmp/data`, and extract each archive there (`tar -xf` reads 7z on Windows):
   `https://raw.githubusercontent.com/spectralskylight/sky-measurements-2014/master/data/<date>/RADIANCE/<capture>.7z`
   for the seven captures above (`2013-09-24___07.50.00` and so on), and
   `https://files.cie.co.at/Publications-datasets/CIE_xyz_1931_2deg.csv`.
2. `node tools/sky-compare/kider-to-xyz.mjs --in <folder of extracted captures> --cmf <CIE_xyz_1931_2deg.csv> --out packages/sky/test/fixtures/kider2014/captures.json`
   (prints each capture's sun and how far its brightest sample lies from it).
3. `node scripts/run-with-timeout.mjs --max=5 -- node tools/sky-compare/sky-compare.mjs --out <radiance.json>`
   (about 20 s on the A6000: 47 skies x 81 directions per capture; `--captures a,b` and `--append` split it).
4. `node tools/sky-compare/analyse.mjs --radiance <radiance.json> --out <summary.json>` prints the tables above and the
   Preetham shader against its CPU twin.
5. `node scripts/run-with-timeout.mjs --max=5 -- node tools/sky-compare/sky-compare.mjs --cost <cost.json>` for the cost
   table (`--width`, `--height`; default 3840 x 2160).

## Sources

- J. T. Kider Jr., D. Knowlton, J. Newlin, Y. K. Li and D. P. Greenberg, "A Framework for the Experimental Comparison
  of Solar and Skydome Illumination", ACM Transactions on Graphics 33(6), 2014, https://doi.org/10.1145/2661229.2661259 ;
  supplement https://spectralskylight.github.io/Kider2014Supplement.pdf ; data
  https://github.com/spectralskylight/sky-measurements-2014 (Apache-2.0).
- E. Bruneton, "A Qualitative and Quantitative Evaluation of 8 Clear Sky Models", IEEE Transactions on Visualization
  and Computer Graphics 23(12), 2017, https://doi.org/10.1109/TVCG.2016.2622272 , https://arxiv.org/abs/1612.04336 .
- G. Zotti, A. Wilkie and W. Purgathofer, "A Critical Review of the Preetham Skylight Model", WSCG 2007 Short
  Communications Proceedings, 23-30,
  https://www.cg.tuwien.ac.at/research/publications/2007/zotti-2007-wscg/zotti-2007-wscg-paper.pdf .
- A. J. Preetham, P. Shirley and B. Smits, "A Practical Analytic Model for Daylight", SIGGRAPH 1999,
  https://doi.org/10.1145/311535.311545 .
- E. Bruneton and F. Neyret, "Precomputed Atmospheric Scattering", Computer Graphics Forum 27(4), 2008,
  https://doi.org/10.1111/j.1467-8659.2008.01245.x .
- S. Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique", Computer Graphics Forum 39(4),
  2020, https://doi.org/10.1111/cgf.14050 .
- L. Hosek and A. Wilkie, "An Analytic Model for Full Spectral Sky-Dome Radiance", ACM Transactions on Graphics 31(4),
  2012, https://doi.org/10.1145/2185520.2185591 (cited for the literature numbers only).
- CIE 018:2019 data set, "CIE 1931 colour-matching functions, 2 degree observer", https://doi.org/10.25039/CIE.DS.xvudnb9b
  (CC BY-SA 4.0).
- IEC 61966-2-1:1999, default RGB colour space sRGB (the XYZ and linear sRGB matrices).
- S. Darula, R. Kittler and C. A. Gueymard, "Reference luminous solar constant and solar luminance for illuminance
  calculations", Solar Energy 79(5), 2005, 559-565, https://doi.org/10.1016/j.solener.2005.01.004 (133.8 klx).
- J. Meeus, Astronomical Algorithms, 2nd ed., 1998, ch. 25 (the sun's position, through `@margoengine/sky/astro`).
