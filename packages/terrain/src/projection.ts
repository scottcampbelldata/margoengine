// UTM and the transverse Mercator projection (entry `@margoengine/terrain/projection`, vehicle-library item "a reusable
// geospatial package"): latitude and longitude to easting and northing and back, with the grid scale and convergence, so a
// projected DEM (a UTM GeoTIFF read by `readProjectedElevation`) and a place given by latitude and longitude meet at one
// site. With `@margoengine/decoders/geotiff` (the georeference), `./elevation` (grids, `localFrame` east-north-up) and this
// entry, GeoTIFF import and coordinate conversion are one set.
//
// Sources, each read on the page named (2026-12-06), our own code from their formulas:
// - Karney, C. F. F., "Transverse Mercator with an accuracy of a few nanometers", J. Geodesy 85(8), 475-485, 2011,
//   https://arxiv.org/abs/1002.1417 (HTML text, https://arxiv.org/html/1002.1417v3): the Kruger series in the third
//   flattening n = f / (2 - f), the rectifying radius A = a / (1 + n) (1 + n^2/4 + n^4/64), the coefficients alpha_j and beta_j
//   to n^4 (eqs 12 and 17), the forward map (eqs 7 to 13), the inverse (eqs 15 to 22, Newton on tau), the scale and the
//   convergence (eqs 23 to 25). Only the terms read there are used (order n^4, Kruger 1912's own truncation); the paper's
//   higher terms could not be read and are not used. The error of the n^4 series is far under a millimetre across a UTM zone.
// - UTM: Wikipedia, "Universal Transverse Mercator coordinate system",
//   https://en.wikipedia.org/wiki/Universal_Transverse_Mercator_coordinate_system: scale k0 0.9996 at the central meridian,
//   false easting 500 km, false northing 10,000 km in the southern hemisphere, 60 zones of 6 degrees from 180 W (zone 1
//   covers 180 to 174 W), central meridian 6 zone - 183 degrees, zones 32 extended 3 degrees west into Norway (31 shrunk),
//   zones 31, 33, 35 and 37 widened and 32, 34 and 36 unused over Svalbard, and the grid running from 84 N to 80 S.
// - Ellipsoids: `./elevation` (GRS 80, Moritz 1980; WGS 84, NIMA TR8350.2).
import { WGS84, type Ellipsoid } from './elevation.js';

const RAD = Math.PI / 180;
/** The scale at a UTM zone's central meridian. */
export const UTM_SCALE = 0.9996;
/** The easting of a UTM zone's central meridian, metres. */
export const UTM_FALSE_EASTING = 500000;
/** The northing of the equator in the southern hemisphere's grid, metres. */
export const UTM_FALSE_NORTHING_SOUTH = 10000000;

const bad = (message: string) => new RangeError(`${message}; see https://margoengine.com/errors#projection`);

/** A point on the grid: easting and northing in metres, the grid scale there and the convergence of the grid north from true north, degrees (clockwise positive). */
export interface GridPoint {
  readonly easting: number;
  readonly northing: number;
  readonly scale: number;
  readonly convergence: number;
}

/** A transverse Mercator projection. */
export interface TransverseMercator {
  readonly ellipsoid: Ellipsoid;
  readonly centralMeridian: number;
  readonly scale: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
  /** Easting, northing, scale and convergence of a latitude and longitude, degrees. @throws RangeError past 20 degrees of the central meridian or at a pole. */
  forward(lat: number, lon: number): GridPoint;
  /** Latitude and longitude, degrees, of an easting and northing (with the scale and convergence there). */
  inverse(easting: number, northing: number): { readonly lat: number; readonly lon: number; readonly scale: number; readonly convergence: number };
}

/** Options of {@link transverseMercator}. */
export interface TransverseMercatorOptions {
  /** Degrees of longitude of the central meridian. */
  readonly centralMeridian: number;
  /** Scale on the central meridian, above 0 to 1.1. Default 1. */
  readonly scale?: number;
  readonly falseEasting?: number;
  readonly falseNorthing?: number;
  /** Default WGS 84. */
  readonly ellipsoid?: Ellipsoid;
}

/**
 * The transverse Mercator projection on an ellipsoid by the Kruger series (Karney 2011, order n^4).
 * @example
 * const tm = transverseMercator({ centralMeridian: 15, scale: 0.9996, falseEasting: 500000 });
 * tm.forward(0, 15).easting; // 500000
 * @throws RangeError for a non-finite central meridian, a scale outside 0 to 1.1, or a bad ellipsoid.
 */
export function transverseMercator(options: TransverseMercatorOptions): TransverseMercator {
  const { a, f } = options.ellipsoid ?? WGS84;
  const k0 = options.scale ?? 1, E0 = options.falseEasting ?? 0, N0 = options.falseNorthing ?? 0, lon0 = options.centralMeridian;
  if (!Number.isFinite(lon0)) throw bad('centralMeridian must be a finite number of degrees');
  if (!(k0 > 0 && k0 <= 1.1)) throw bad('scale must be above 0 and at most 1.1');
  if (!(a > 0) || !(f >= 0 && f < 1) || !Number.isFinite(E0) || !Number.isFinite(N0)) throw bad('the ellipsoid needs a > 0 and 0 <= f < 1, and the false origin must be finite');
  const n = f / (2 - f), e = Math.sqrt(f * (2 - f)), e2 = e * e;
  const n2 = n * n, n3 = n2 * n, n4 = n2 * n2;
  const A = (a / (1 + n)) * (1 + n2 / 4 + n4 / 64);
  // Karney 2011 eqs 12 and 17, to n^4.
  const alpha = [
    n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4,
    (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4,
    (61 / 240) * n3 - (103 / 140) * n4,
    (49561 / 161280) * n4,
  ];
  const beta = [
    n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4,
    (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4,
    (17 / 480) * n3 - (37 / 840) * n4,
    (4397 / 161280) * n4,
  ];
  const sigmaOf = (tau: number) => Math.sinh(e * Math.atanh((e * tau) / Math.sqrt(1 + tau * tau)));
  const self: TransverseMercator = {
    ellipsoid: options.ellipsoid ?? WGS84, centralMeridian: lon0, scale: k0, falseEasting: E0, falseNorthing: N0,
    forward(lat, lon) {
      if (!(Math.abs(lat) < 90) || !Number.isFinite(lon)) throw bad('forward needs a latitude inside -90 to 90 and a finite longitude');
      let dl = lon - lon0;
      dl = dl - 360 * Math.round(dl / 360);
      if (Math.abs(dl) > 20) throw bad(`longitude ${lon} is ${Math.abs(dl).toFixed(1)} degrees from the central meridian ${lon0}; the series is used within 20`);
      const phi = lat * RAD, lam = dl * RAD, tau = Math.tan(phi), sigma = sigmaOf(tau);
      const tauP = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
      const xiP = Math.atan2(tauP, Math.cos(lam)), etaP = Math.asinh(Math.sin(lam) / Math.hypot(tauP, Math.cos(lam)));
      let xi = xiP, eta = etaP, p = 1, q = 0;
      for (let j = 1; j <= 4; j++) {
        const s = Math.sin(2 * j * xiP), c = Math.cos(2 * j * xiP), sh = Math.sinh(2 * j * etaP), ch = Math.cosh(2 * j * etaP);
        xi += alpha[j - 1]! * s * ch; eta += alpha[j - 1]! * c * sh;
        p += 2 * j * alpha[j - 1]! * c * ch; q += 2 * j * alpha[j - 1]! * s * sh;
      }
      const kP = (Math.sqrt(1 - e2 * Math.sin(phi) ** 2) * Math.sqrt(1 + tau * tau)) / Math.hypot(tauP, Math.cos(lam));
      const gamma = Math.atan((tauP / Math.sqrt(1 + tauP * tauP)) * Math.tan(lam)) + Math.atan2(q, p);
      return { easting: E0 + k0 * A * eta, northing: N0 + k0 * A * xi, scale: k0 * kP * (A / a) * Math.hypot(p, q), convergence: gamma / RAD };
    },
    inverse(easting, northing) {
      if (!Number.isFinite(easting) || !Number.isFinite(northing)) throw bad('inverse needs a finite easting and northing');
      const xi = (northing - N0) / (k0 * A), eta = (easting - E0) / (k0 * A);
      let xiP = xi, etaP = eta, p = 1, q = 0;
      for (let j = 1; j <= 4; j++) {
        const s = Math.sin(2 * j * xi), c = Math.cos(2 * j * xi), sh = Math.sinh(2 * j * eta), ch = Math.cosh(2 * j * eta);
        xiP -= beta[j - 1]! * s * ch; etaP -= beta[j - 1]! * c * sh;
        p -= 2 * j * beta[j - 1]! * c * ch; q -= 2 * j * beta[j - 1]! * s * sh;
      }
      const tauP = Math.sin(xiP) / Math.hypot(Math.sinh(etaP), Math.cos(xiP)), lam = Math.atan2(Math.sinh(etaP), Math.cos(xiP));
      let tau = tauP;
      for (let i = 0; i < 6; i++) {
        const sigma = sigmaOf(tau), tauI = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
        const d = ((tauP - tauI) / Math.sqrt(1 + tauI * tauI)) * ((1 + (1 - e2) * tau * tau) / ((1 - e2) * Math.sqrt(1 + tau * tau)));
        tau += d;
        if (Math.abs(d) < 1e-15 * (1 + Math.abs(tau))) break;
      }
      const phi = Math.atan(tau);
      // The scale and convergence at the point, by the forward formulas on the recovered latitude and longitude.
      const g = self.forward(phi / RAD, lon0 + lam / RAD);
      return { lat: phi / RAD, lon: lon0 + lam / RAD, scale: g.scale, convergence: g.convergence };
    },
  };
  return self;
}

/** The UTM zone (1 to 60) of a longitude, with the exceptions over Norway (32V) and Svalbard (31X to 37X). Longitude wraps. @throws RangeError for a non-finite longitude or a latitude outside -80 to 84. */
export function utmZone(lon: number, lat = 0): number {
  if (!Number.isFinite(lon)) throw bad('utmZone needs a finite longitude in degrees');
  if (!(lat >= -80 && lat <= 84)) throw bad(`UTM covers latitudes -80 to 84; got ${String(lat)}`);
  const l = lon - 360 * Math.floor((lon + 180) / 360);
  let zone = Math.floor((l + 180) / 6) + 1;
  if (lat >= 56 && lat < 64 && l >= 3 && l < 12) zone = 32;
  if (lat >= 72) {
    if (l >= 0 && l < 9) zone = 31;
    else if (l >= 9 && l < 21) zone = 33;
    else if (l >= 21 && l < 33) zone = 35;
    else if (l >= 33 && l < 42) zone = 37;
  }
  return zone;
}

/** A UTM zone's projection. */
export interface UTM extends TransverseMercator {
  readonly zone: number;
  readonly hemisphere: 'north' | 'south';
}

/**
 * The projection of one UTM zone on WGS 84 (or `ellipsoid`): scale 0.9996, central meridian 6 zone - 183 degrees, easting
 * 500 km there and northing 0 at the equator (10,000 km in the south). Forward and inverse refuse points more than 20
 * degrees off the central meridian, and latitudes outside -80 to 84 are refused by `forward`.
 * @example
 * const grid = utm(33, 'north'); // central meridian 15 E
 * const p = grid.forward(52.5, 13.4); // Berlin: easting about 391 km, northing about 5.82 million m
 * @throws RangeError for a zone outside 1 to 60 or a hemisphere that is not 'north' or 'south'.
 */
export function utm(zone: number, hemisphere: 'north' | 'south', ellipsoid: Ellipsoid = WGS84): UTM {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) throw bad(`a UTM zone is a whole number from 1 to 60; got ${String(zone)}`);
  if (hemisphere !== 'north' && hemisphere !== 'south') throw bad(`hemisphere is 'north' or 'south'; got ${String(hemisphere)}`);
  const tm = transverseMercator({
    centralMeridian: zone * 6 - 183, scale: UTM_SCALE, falseEasting: UTM_FALSE_EASTING,
    falseNorthing: hemisphere === 'south' ? UTM_FALSE_NORTHING_SOUTH : 0, ellipsoid,
  });
  return Object.freeze({
    ...tm, zone, hemisphere,
    forward(lat: number, lon: number): GridPoint {
      if (!(lat >= -80 && lat <= 84)) throw bad(`UTM covers latitudes -80 to 84; got ${String(lat)}`);
      return tm.forward(lat, lon);
    },
    inverse: tm.inverse,
  });
}
