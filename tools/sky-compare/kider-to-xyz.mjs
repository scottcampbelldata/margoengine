// Kider et al. 2014 sky radiance captures to CIE 1931 XYZ, with the sun's place for each capture.
//
//   node tools/sky-compare/kider-to-xyz.mjs --in <folder of extracted captures> --cmf <CIE_xyz_1931_2deg.csv> \
//     --out packages/sky/test/fixtures/kider2014/captures.json
//
// Input: one folder per capture (`2013-05-27___12.00.00`), each holding the 81 `.asd.rad.txt` spectra the capture's
// RADIANCE .7z extracts to (github.com/spectralskylight/sky-measurements-2014, Apache-2.0). Each file is named
// `<capture>_-_<index>____<azimuth>___<altitude>.asd.rad.txt` and holds spectral radiance, W m^-2 sr^-1 nm^-1, 350 to
// 2500 nm in 1 nm steps. The CIE 1931 2 degree colour matching functions (CIE 018:2019 data set,
// doi:10.25039/CIE.DS.xvudnb9b, CC BY-SA 4.0, https://files.cie.co.at/Publications-datasets/CIE_xyz_1931_2deg.csv)
// weight 360 to 830 nm; X, Y, Z are 683 lm/W times the sums (1 nm steps), so Y is luminance in cd/m^2.
//
// Times in the folder names are local daylight time at Cornell (EDT, UTC-4): the authors' supplement labels its
// 12:15 capture "12:15 EDT". Azimuths in the file names run from north the other way round, through west (90) and
// south (180) to east (270), so the compass azimuth is 360 less the file's. Neither the README nor the supplement says
// so; the data do: read this way, the brightest sample of the low-sun capture (2013-09-24 07:50, sun 9 degrees up in
// the east) lies 3.4 degrees from the sun's computed place, and the 12:00 and 13:30 captures (sun south-east and
// south-west) put it beside the sun too, while a clockwise reading puts the morning peak in the west. The brightest
// sample's distance from the sun is printed and stored for every capture.
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sunPosition } from '../../packages/sky/dist/astro.js';
import { degrees } from '../../packages/sky/dist/sun.js';

/** Rhodes Hall, Cornell University (the data set's README). */
export const SITE = { latitude: 42.443449, longitude: -76.481962 };
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`pass --${name} <path>`);
  return process.argv[i + 1];
};

/** The CIE table as rows [nm, xbar, ybar, zbar]. */
function parseCmf(text) {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(',').map(Number))
    .filter((r) => r.length === 4 && r.every(Number.isFinite));
}

/** One spectrum file as a map nm -> radiance. */
function parseSpectrum(text) {
  const out = new Map();
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [nm, value] = line.trim().split(/\s+/).map(Number);
    if (Number.isFinite(nm) && Number.isFinite(value)) out.set(nm, value);
  }
  return out;
}

/** UTC Date of a capture folder name, its time read as EDT (UTC-4). */
export function captureDate(name) {
  const m = /^(\d{4})-(\d{2})-(\d{2})___(\d{2})\.(\d{2})\.(\d{2})$/.exec(name);
  if (!m) throw new Error(`not a capture folder name: ${name}`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 4, +m[5], +m[6]));
}

/** Unit vector of a compass azimuth (0 north, 90 east) and an altitude, degrees, on Margo's sky axes: east +X, up +Y, north -Z. */
export function direction(azimuth, altitude) {
  const a = (azimuth * Math.PI) / 180,
    h = (altitude * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(h), Math.sin(h), -Math.cos(a) * Math.cos(h)];
}

async function main() {
  const input = arg('in'),
    cmf = parseCmf(await readFile(arg('cmf'), 'utf8')),
    out = arg('out'),
    captures = [];
  for (const name of (await readdir(input)).sort()) {
    const files = (await readdir(join(input, name))).filter((f) => f.endsWith('.asd.rad.txt'));
    const samples = [];
    for (const file of files) {
      const m = /_-_(\d+)____([\d.]+)___([\d.]+)\.asd\.rad\.txt$/.exec(file);
      if (!m) throw new Error(`unexpected file name ${file}`);
      const spectrum = parseSpectrum(await readFile(join(input, name, file), 'utf8'));
      let x = 0,
        y = 0,
        z = 0;
      for (const [nm, xb, yb, zb] of cmf) {
        const v = spectrum.get(nm);
        if (v === undefined) throw new Error(`${file}: no value at ${nm} nm`);
        x += v * xb;
        y += v * yb;
        z += v * zb;
      }
      samples.push([+m[1], (360 - +m[2]) % 360, +m[3], 683 * x, 683 * y, 683 * z]);
    }
    if (samples.length !== 81) throw new Error(`${name}: ${samples.length} samples, expected 81`);
    samples.sort((a, b) => a[0] - b[0]);
    const date = captureDate(name),
      sun = sunPosition(date, { latitude: degrees(SITE.latitude), longitude: degrees(SITE.longitude) }),
      // Margo's azimuth is 0 south, 90 east; the compass azimuth (0 north, 90 east) is 180 less it.
      sunAzimuth = (((180 - sun.azimuth.degrees) % 360) + 360) % 360,
      sunAltitude = sun.elevation.degrees,
      s = Array.from(sun.direction),
      brightest = samples.reduce((a, b) => (b[4] > a[4] ? b : a)),
      d = direction(brightest[1], brightest[2]),
      away = (Math.acos(Math.min(1, s[0] * d[0] + s[1] * d[1] + s[2] * d[2])) * 180) / Math.PI;
    console.log(
      `${name}: sun azimuth ${sunAzimuth.toFixed(2)} altitude ${sunAltitude.toFixed(2)}; brightest sample ` +
        `#${brightest[0]} at ${brightest[1]}/${brightest[2]}, ${away.toFixed(1)} deg from the sun`,
    );
    captures.push({
      id: name,
      utc: date.toISOString(),
      sun: {
        azimuth: +sunAzimuth.toFixed(3),
        altitude: +sunAltitude.toFixed(3),
        direction: s.map((v) => +v.toFixed(6)),
      },
      brightestFromSun: +away.toFixed(2),
      samples: samples.map((r) => [r[0], r[1], r[2], ...r.slice(3).map((v) => +v.toPrecision(6))]),
    });
  }
  await mkdir(dirname(out), { recursive: true });
  const json = JSON.stringify({
    source:
      'Kider, Knowlton, Newlin, Li, Greenberg 2014, sky-measurements-2014 (Apache-2.0); CIE 1931 2 deg CMFs (CC BY-SA 4.0)',
    site: SITE,
    columns: ['index', 'compass azimuth (deg, 0 north, 90 east)', 'altitude (deg)', 'X', 'Y (cd/m2)', 'Z'],
    world: 'direction(azimuth, altitude) on Margo sky axes: east +X, up +Y, north -Z',
    captures,
  });
  await writeFile(out, json.replace(/\],\[/g, '],\n[') + '\n');
  console.log(`wrote ${captures.length} captures to ${out}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
