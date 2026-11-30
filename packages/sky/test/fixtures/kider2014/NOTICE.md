# Kider et al. 2014 clear-sky captures, as CIE XYZ

`captures.json` holds seven clear-sky captures of the sky radiance data set of

- J. T. Kider Jr., D. Knowlton, J. Newlin, Y. K. Li and D. P. Greenberg, "A Framework for the Experimental Comparison
  of Solar and Skydome Illumination", ACM Transactions on Graphics 33(6), 2014, https://doi.org/10.1145/2661229.2661259
- data: https://github.com/spectralskylight/sky-measurements-2014, licence Apache-2.0, retrieved 2026-11-30, files
  `data/<date>/RADIANCE/<capture>.7z`

Captures (local time EDT, Rhodes Hall, Cornell University, 42.443449 N, 76.481962 W): 2013-05-27 09:30, 10:30, 12:00
and 13:30; 2013-09-24 07:50, 13:10 and 13:40. Each holds the 81 sample directions of the scanner.

What was taken and how it was changed: each sample's spectral radiance (W m^-2 sr^-1 nm^-1, 1 nm steps) was weighted
from 360 to 830 nm by the CIE 1931 2 degree colour matching functions (CIE 018:2019 data set, "CIE 1931
colour-matching functions, 2 degree observer", https://doi.org/10.25039/CIE.DS.xvudnb9b, International Commission on
Illumination, licence CC BY-SA 4.0, https://files.cie.co.at/Publications-datasets/CIE_xyz_1931_2deg.csv, retrieved
2026-11-30) and multiplied by 683 lm/W, giving CIE XYZ with Y in cd/m^2 (six significant digits). The file's azimuths
were turned into compass azimuths (360 less the file's value; see tools/sky-compare/kider-to-xyz.mjs for why), and the
sun's place at each capture was computed with `@margoengine/sky/astro` `sunPosition`. The spectra themselves and the
colour matching function table are not copied into the repository.

Regenerate with `node tools/sky-compare/kider-to-xyz.mjs` (docs/sky-model-comparison.md, "How to reproduce").
Measured data only, used by tools/sky-compare; test data, never shipped in a package tarball.
