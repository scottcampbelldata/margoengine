// Scores the skies tools/sky-compare/sky-compare.mjs read back against the Kider et al. 2014 captures and prints the
// tables of docs/sky-model-comparison.md. Pure maths, no GPU:
//
//   node tools/sky-compare/analyse.mjs --radiance .lane/skycmp/radiance.json [--out .lane/skycmp/summary.json]
//
// Per capture and sky: samples within 15 degrees of the sun are left out (the sun's disc and the scanner's
// circumsolar stray light; no model here draws the forward peak, Bruneton 2016 sec. 14). Model linear sRGB goes to XYZ
// by the IEC 61966-2-1 matrix; measured XYZ to linear sRGB by its inverse.
//  - absolute: the model's mean luminance over the measured mean, its units turned to cd/m^2 (below);
//  - shape: the model scaled so its mean luminance equals the measured mean, then the RMS of the relative luminance
//    error, the mean signed relative error of each linear sRGB channel and the RMS of the xy chromaticity distance, over
//    all kept samples and over the horizon ring (altitude 12.1 degrees, the only ring under 15).
// Turbidity is fitted per capture by least squares on the shape's relative luminance error over the drawn grid.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { direction } from './kider-to-xyz.mjs';
import { preethamXyY } from '../../packages/sky/test/preetham-reference.js';

const option = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const RGB_TO_XYZ = [
  [0.4124, 0.3576, 0.1805],
  [0.2126, 0.7152, 0.0722],
  [0.0193, 0.1192, 0.9505],
];
const XYZ_TO_RGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
];
const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
/** Excluded cone round the sun, degrees. */
export const SUN_CONE = 15;
/** Horizon band: samples below this altitude, degrees. */
export const HORIZON = 15;
// Sky units to cd/m^2. Preetham's zenith luminance is in kcd/m^2 and Margo draws 0.05 of it (src/preetham.ts), so one
// unit is 20,000 cd/m^2. Bruneton and HillaireSky put the sun above the air at 20 units (src/bruneton.ts,
// HillaireSky `sunIlluminance`), so one unit of radiance is the luminous solar constant over 20: 133,800 lx (Darula,
// Kittler and Gueymard 2005) / 20 = 6,690 cd/m^2, times the inverse square of the Earth-Sun distance on the day.
const SOLAR_LUX = 133800;
export function unitsToCdm2(model, utc) {
  if (model === 'preetham') return 20000;
  const date = new Date(utc),
    day = (date - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
  return (SOLAR_LUX / 20) * (1 + 0.033 * Math.cos((2 * Math.PI * day) / 365));
}
const chroma = ([X, Y, Z]) => [X / (X + Y + Z), Y / (X + Y + Z)];

/** Scores one sky (rgb per sample) against one capture. */
export function score(capture, model, rgb) {
  const s = capture.sun.direction,
    keep = [];
  capture.samples.forEach((row, i) => {
    const d = direction(row[1], row[2]),
      away = (Math.acos(Math.min(1, d[0] * s[0] + d[1] * s[1] + d[2] * s[2])) * 180) / Math.PI;
    if (away >= SUN_CONE) keep.push(i);
  });
  const measured = keep.map((i) => capture.samples[i].slice(3)),
    modelXYZ = keep.map((i) => mul(RGB_TO_XYZ, rgb[i])),
    sumD = measured.reduce((a, v) => a + v[1], 0),
    sumM = modelXYZ.reduce((a, v) => a + v[1], 0),
    k = sumD / sumM,
    absolute = (sumM * unitsToCdm2(model, capture.utc)) / sumD,
    group = (filter) => {
      const idx = keep.map((i, j) => [i, j]).filter(([i]) => filter(capture.samples[i]));
      let lum = 0,
        xy = 0;
      const bias = [0, 0, 0];
      for (const [i, j] of idx) {
        const d = measured[j],
          m = modelXYZ[j].map((v) => v * k),
          rd = mul(XYZ_TO_RGB, d),
          rm = rgb[i].map((v) => v * k),
          cd = chroma(d),
          cm = chroma(m);
        lum += ((m[1] - d[1]) / d[1]) ** 2;
        xy += (cm[0] - cd[0]) ** 2 + (cm[1] - cd[1]) ** 2;
        for (let c = 0; c < 3; c++) bias[c] += rm[c] / rd[c] - 1;
      }
      const n = idx.length;
      return { n, lum: Math.sqrt(lum / n), xy: Math.sqrt(xy / n), bias: bias.map((b) => b / n) };
    };
  return { absolute, all: group(() => true), horizon: group((r) => r[2] < HORIZON) };
}

/**
 * The Preetham shader as read back against its CPU twin (test/preetham-reference.js) at every sample outside the sun
 * cone (inside it the shader adds the sun's disc and glow, which the twin has not): the worst relative gap of any linear
 * sRGB channel. This proves the reads land on the directions asked for and hold what the shader computes.
 */
export function twinGap(capture, turbidity, rgb) {
  const s = capture.sun.direction;
  let worst = 0;
  capture.samples.forEach((row, i) => {
    const w = direction(row[1], Math.min(row[2], 89.95));
    if ((Math.acos(Math.min(1, w[0] * s[0] + w[1] * s[1] + w[2] * s[2])) * 180) / Math.PI < SUN_CONE) return;
    const { x, y, Y } = preethamXyY(w, s, turbidity),
      cpu = mul(XYZ_TO_RGB, [(x * Y) / y, Y, ((1 - x - y) * Y) / y]).map((v) => Math.max(0, v));
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(rgb[i][c] / cpu[c] - 1));
  });
  return worst;
}

const pct = (v) => `${(100 * v).toFixed(1)}%`;
const sgn = (v) => `${v >= 0 ? '+' : ''}${(100 * v).toFixed(0)}%`;
const row = (cells) => `| ${cells.join(' | ')} |`;

async function main() {
  const fixture = JSON.parse(
      await readFile(option('fixture', 'packages/sky/test/fixtures/kider2014/captures.json'), 'utf8'),
    ),
    { runs } = JSON.parse(await readFile(option('radiance'), 'utf8')),
    summary = { sunCone: SUN_CONE, horizon: HORIZON, captures: [] };
  const label = (r) =>
    r.model === 'preetham'
      ? `preetham T ${r.params.turbidity}`
      : r.model === 'bruneton'
        ? `bruneton T ${r.params.turbidity} albedo ${r.params.groundAlbedo}`
        : r.model === 'bruneton-air'
          ? `bruneton-air mie ${r.params.atmosphere.mie}`
          : 'hillaire';
  let twin = 0;
  for (const capture of [...fixture.captures].sort((a, b) => a.sun.altitude - b.sun.altitude)) {
    const mine = runs
      .filter((r) => r.capture === capture.id)
      .map((r) => ({ ...r, score: score(capture, r.model, r.rgb) }));
    for (const r of mine.filter((r) => r.model === 'preetham'))
      twin = Math.max(twin, twinGap(capture, r.params.turbidity, r.rgb));
    const best = (model) => mine.filter((r) => r.model === model).sort((a, b) => a.score.all.lum - b.score.all.lum)[0],
      pick = {
        'preetham default (T 2)': mine.find((r) => r.model === 'preetham' && r.params.turbidity === 2),
        'preetham fitted': best('preetham'),
        'bruneton default (T 2, albedo 0)': mine.find(
          (r) => r.model === 'bruneton' && r.params.turbidity === 2 && r.params.groundAlbedo === 0,
        ),
        'bruneton fitted': best('bruneton'),
        'bruneton, measured air (mie 0.29)': mine.find(
          (r) => r.model === 'bruneton-air' && r.params.atmosphere.mie === 0.29,
        ),
        'bruneton, measured air fitted': best('bruneton-air'),
        'hillaire default': mine.find((r) => r.model === 'hillaire'),
      };
    summary.captures.push({
      id: capture.id,
      sunAltitude: capture.sun.altitude,
      rows: Object.fromEntries(Object.entries(pick).map(([k, r]) => [k, { sky: label(r), ...r.score }])),
    });
  }
  summary.preethamTwinWorst = twin;
  console.log(
    `Preetham shader against its CPU twin, worst relative channel gap outside the sun cone: ${twin.toExponential(2)}\n`,
  );
  console.log(
    row([
      'capture (EDT)',
      'sun alt',
      'sky',
      'absolute',
      'lum RMS',
      'R / G / B bias',
      'xy RMS',
      'horizon lum RMS',
      'horizon R / G / B bias',
      'horizon xy RMS',
    ]),
  );
  console.log(row(Array(10).fill('---')));
  for (const c of summary.captures)
    for (const [name, r] of Object.entries(c.rows))
      console.log(
        row([
          c.id.replace('___', ' ').replace(/\.00$/, '').replace('.', ':'),
          c.sunAltitude.toFixed(1),
          name === r.sky ? name : `${name}: ${r.sky.replace(/^\w+ /, '')}`,
          r.absolute.toFixed(2),
          pct(r.all.lum),
          r.all.bias.map(sgn).join(' / '),
          r.all.xy.toFixed(4),
          pct(r.horizon.lum),
          r.horizon.bias.map(sgn).join(' / '),
          r.horizon.xy.toFixed(4),
        ]),
      );
  // Means per sun band and over all captures.
  const bands = { 'low (9 deg)': [0, 20], 'mid (41-52 deg)': [20, 60], 'high (65-68 deg)': [60, 90], all: [0, 90] };
  summary.bands = {};
  console.log(
    '\n' +
      row([
        'sun band',
        'sky',
        'captures',
        'absolute',
        'lum RMS',
        'R / G / B bias',
        'xy RMS',
        'horizon lum RMS',
        'horizon B bias',
        'horizon xy RMS',
      ]),
  );
  console.log(row(Array(10).fill('---')));
  for (const [band, [lo, hi]] of Object.entries(bands)) {
    const cs = summary.captures.filter((c) => c.sunAltitude >= lo && c.sunAltitude < hi);
    summary.bands[band] = {};
    for (const name of Object.keys(cs[0].rows)) {
      const rs = cs.map((c) => c.rows[name]),
        mean = (f) => rs.reduce((a, r) => a + f(r), 0) / rs.length,
        m = {
          absolute: mean((r) => r.absolute),
          lum: mean((r) => r.all.lum),
          bias: [0, 1, 2].map((i) => mean((r) => r.all.bias[i])),
          xy: mean((r) => r.all.xy),
          hlum: mean((r) => r.horizon.lum),
          hbias: [0, 1, 2].map((i) => mean((r) => r.horizon.bias[i])),
          hxy: mean((r) => r.horizon.xy),
        };
      summary.bands[band][name] = m;
      console.log(
        row([
          band,
          name,
          String(cs.length),
          m.absolute.toFixed(2),
          pct(m.lum),
          m.bias.map(sgn).join(' / '),
          m.xy.toFixed(4),
          pct(m.hlum),
          sgn(m.hbias[2]),
          m.hxy.toFixed(4),
        ]),
      );
    }
  }
  const out = option('out');
  if (out) await writeFile(out, JSON.stringify(summary, null, 1));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
