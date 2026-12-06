// Real elevation and bathymetry grids as terrain (entry `@margoengine/terrain/elevation`, GAP-FILM-ELEVATION): a
// geographic (latitude and longitude) GeoTIFF band read by `@margoengine/decoders/tiff` and georeferenced by
// `@margoengine/decoders/geotiff`, cropped to a latitude and longitude window, its vertical datum named, and resampled
// onto a site's local tangent plane in metres (x east, y up, z south, as `@margoengine/sky` puts north at -z) as a
// height function that `Terrain`, `heightfield` and the physics `TerrainBed` read.
//
// Sources, our own code from their descriptions:
// - OGC GeoTIFF Standard 1.1, OGC 19-008r4 (2019), section 7: raster space, PixelIsArea and PixelIsPoint, the model
//   tiepoint and pixel scale. https://docs.ogc.org/is/19-008r4/19-008r4.html
// - H. Moritz, "Geodetic Reference System 1980", Bulletin Geodesique 54(3), 1980, 395-405 (GRS 80: a 6,378,137 m,
//   1/f 298.257222101), the ellipsoid of NAD 83. https://doi.org/10.1007/BF02521480
// - National Imagery and Mapping Agency, "Department of Defense World Geodetic System 1984", TR8350.2, 3rd ed., 2000,
//   section 3 (WGS 84: 1/f 298.257223563) and section 4 (geodetic to Earth-centred Earth-fixed coordinates).
//   https://earth-info.nga.mil/php/download.php?file=coord-wgs84
// - B. R. Bowring, "Transformation from spatial to geographical coordinates", Survey Review 23(181), 1976, 323-327
//   (Earth-centred to geodetic latitude through the parametric latitude). https://doi.org/10.1179/sre.1976.23.181.323
// - B. Hofmann-Wellenhof, H. Lichtenegger, E. Wasle, GNSS, Springer 2008, section 8.2.2 (the local level east, north,
//   up frame and its rotation from Earth-centred coordinates). https://doi.org/10.1007/978-3-211-73017-1
// - Projected grids (readProjectedElevation, projectedElevationField, mosaicElevation): OGC GeoTIFF 1.1 (above), annex B,
//   ProjLinearUnitsGeoKey 3076 (metre 9001, foot 9002, US survey foot 9003); EPSG:2056, "CH1903+ / LV95" (swisstopo;
//   metres, easting 2,600,000 and northing 1,200,000 at the old Bern observatory), https://epsg.io/2056.
// - Bilinear interpolation: W. Press et al., Numerical Recipes, 3rd ed., Cambridge University Press 2007, section 3.6.
import { gridHeightField, type GridFill, type GridHeightField } from './height-grid.js';

/** One decoded raster page: `openTIFF(bytes).read(0)` from `@margoengine/decoders/tiff` has this shape. */
export interface ElevationRaster {
  /** Samples across. */
  readonly width: number;
  /** Samples down. */
  readonly height: number;
  /** Interleaved samples, row 0 first (a Float32Array of a float GeoTIFF, an Int16Array of SRTM, any numbers). */
  readonly samples: ArrayLike<number>;
  /** Samples per pixel (bands, interleaved). Default 1. */
  readonly samplesPerPixel?: number;
}

/** Where the raster lies: `readGeoTIFF(page)` from `@margoengine/decoders/geotiff` has this shape. */
export interface ElevationGeoreference {
  /** Raster (i, j) to longitude and latitude: lon = a i + b j + c, lat = d i + e j + f. */
  readonly transform: readonly [number, number, number, number, number, number] | null;
  /** `'area'` (sample at the cell centre) or `'point'` (sample at the raster point). */
  readonly raster: 'area' | 'point';
  /** A sample value that means no data, or null. */
  readonly noData: number | null;
  /** The coordinate system: `'geographic'` (degrees) for {@link readElevation}, `'projected'` for {@link readProjectedElevation}. */
  readonly crs: { readonly model: string; readonly epsg: number | null; readonly citation: string | null };
  /** Unit of the samples, null when the file does not say (then metres are assumed). */
  readonly verticalUnits: 'metre' | 'foot' | 'us-foot' | null;
  /** Unit of a projected raster's easting and northing (ProjLinearUnits); null or absent when the file does not say (then metres). */
  readonly linearUnits?: 'metre' | 'foot' | 'us-foot' | null;
}

/** A latitude and longitude box, degrees (north positive, east positive). */
export interface GeoWindow {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
}

/** Options of {@link readElevation}. */
export interface ElevationOptions {
  /** Keeps only the samples whose cells meet this box (plus one ring, so a lookup reaches its edge). Default the whole raster. */
  readonly window?: GeoWindow;
  /** Which band of a multi-band raster. Default 0. */
  readonly band?: number;
  /**
   * The vertical datum the heights are measured from, as text. A GeoTIFF rarely says; name it from the data's own
   * description (for example `'Lake Superior Low Water Datum, 183.2 m IGLD 1985'` for the NOAA NCEI Great Lakes grids).
   * Default `'unknown'`.
   */
  readonly datum?: string;
  /**
   * Multiplies every sample to give metres up: -1 for a file of positive depths. Default 1, or 0.3048 for feet and
   * 1200 / 3937 for US survey feet when the file's VerticalUnits says so.
   */
  readonly scale?: number;
}

/** A cropped elevation grid in geographic coordinates. */
export interface Elevation {
  /** Samples across (west to east). */
  readonly width: number;
  /** Samples down (north to south). */
  readonly height: number;
  /** Heights in metres up from {@link Elevation.datum}, row 0 the north row; NaN where the data has none. */
  readonly heights: Float32Array;
  /** Longitude of the first column's samples and latitude of the first row's, degrees. */
  readonly west: number;
  readonly north: number;
  /** Degrees between neighbouring samples, along a row (east) and down a column (south), both positive. */
  readonly step: readonly [number, number];
  /** Longitude of the last column's samples and latitude of the last row's, degrees. */
  readonly east: number;
  readonly south: number;
  /** The vertical datum, as given. */
  readonly datum: string;
  /** The horizontal datum: the file's EPSG code and name. */
  readonly crs: { readonly epsg: number | null; readonly citation: string | null };
  /** Samples with no data. */
  readonly missing: number;
  /** Lowest and highest valid height, metres. */
  readonly min: number;
  readonly max: number;
  /** Bilinear height at a latitude and longitude, metres; NaN outside the samples or next to a missing one. */
  at(lat: number, lon: number): number;
}

const bad = (problem: string): RangeError => new RangeError(`Invalid elevation; ${problem}.`);
const FEET = { metre: 1, foot: 0.3048, 'us-foot': 1200 / 3937 } as const;

/**
 * Crops a georeferenced raster band to a latitude and longitude window and names its vertical datum.
 * @example
 * import { openTIFF } from '@margoengine/decoders/tiff';
 * import { readGeoTIFF } from '@margoengine/decoders/geotiff';
 * const page = openTIFF(bytes).read(0);
 * const lake = readElevation(page, readGeoTIFF(page), {
 *   window: { south: 46.9, west: -86.0, north: 47.5, east: -85.0 },
 *   datum: 'Lake Superior Low Water Datum, 183.2 m IGLD 1985',
 * });
 * lake.at(46.9983, -85.11); // metres below the datum are negative
 * @throws RangeError for a raster that is not georeferenced in latitude and longitude, is rotated, has the wrong
 * number of samples, or a window that misses it.
 */
export function readElevation(
  raster: ElevationRaster,
  georeference: ElevationGeoreference,
  options: ElevationOptions = {},
): Elevation {
  if (georeference.transform && georeference.crs.model !== 'geographic')
    throw bad(
      `the raster is ${georeference.crs.model}; pass a geographic (latitude and longitude) raster, or use readProjectedElevation`,
    );
  return readGrid(raster, georeference, options, 1);
}

/** Crops and decodes a band; `unit` multiplies the transform into the units of the window and result (1 for degrees). */
function readGrid(
  raster: ElevationRaster,
  georeference: ElevationGeoreference,
  options: ElevationOptions,
  unit: number,
): Elevation {
  const { width, height, samples } = raster,
    bands = raster.samplesPerPixel ?? 1,
    band = options.band ?? 0,
    t = georeference.transform;
  if (!t) throw bad('the raster has no georeference (ModelPixelScale and ModelTiepoint, or ModelTransformation)');
  const [a, b, c, d, e, f] = t.map((v) => v * unit) as [number, number, number, number, number, number];
  if (b !== 0 || d !== 0 || !(a > 0) || !(e < 0)) throw bad('the raster must be north-up and not rotated');
  if (!Number.isInteger(band) || band < 0 || band >= bands) throw bad(`band ${band} is not in 0 to ${bands - 1}`);
  if (samples.length !== width * height * bands) throw bad(`${width * height * bands} samples are needed`);
  const units = georeference.verticalUnits,
    scale = options.scale ?? (units ? FEET[units] : 1);
  if (!Number.isFinite(scale) || scale === 0) throw bad('scale must be a finite number other than 0');
  // Sample (column, row) sits at raster point (column + shift, row + shift).
  const shift = georeference.raster === 'area' ? 0.5 : 0,
    lonAt = (i: number) => a * (i + shift) + c,
    latAt = (j: number) => e * (j + shift) + f;
  let i0 = 0,
    i1 = width - 1,
    j0 = 0,
    j1 = height - 1;
  const w = options.window;
  if (w) {
    if (![w.south, w.west, w.north, w.east].every(Number.isFinite) || !(w.north > w.south) || !(w.east > w.west))
      throw bad('the window needs finite south < north and west < east, degrees');
    i0 = Math.max(0, Math.floor((w.west - c) / a - shift));
    i1 = Math.min(width - 1, Math.ceil((w.east - c) / a - shift));
    j0 = Math.max(0, Math.floor((w.north - f) / e - shift));
    j1 = Math.min(height - 1, Math.ceil((w.south - f) / e - shift));
    if (i1 - i0 < 1 || j1 - j0 < 1) throw bad('the window holds fewer than 2 by 2 samples of the raster');
  }
  const cols = i1 - i0 + 1,
    rows = j1 - j0 + 1,
    heights = new Float32Array(cols * rows),
    hole = georeference.noData === null ? NaN : Math.fround(georeference.noData);
  let missing = 0,
    min = Infinity,
    max = -Infinity;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const v = Number(samples[((j + j0) * width + i + i0) * bands + band]);
      if (!Number.isFinite(v) || Math.fround(v) === hole) {
        heights[j * cols + i] = NaN;
        missing++;
        continue;
      }
      const h = v * scale;
      heights[j * cols + i] = h;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  const west = lonAt(i0),
    north = latAt(j0);
  const at = (lat: number, lon: number): number => {
    const u = (lon - west) / a,
      v = (lat - north) / e;
    if (!(u >= 0 && v >= 0 && u <= cols - 1 && v <= rows - 1)) return NaN;
    const i = Math.min(Math.floor(u), cols - 2),
      j = Math.min(Math.floor(v), rows - 2),
      fx = u - i,
      fz = v - j,
      k = j * cols + i;
    return (
      (heights[k] + (heights[k + 1] - heights[k]) * fx) * (1 - fz) +
      (heights[k + cols] + (heights[k + cols + 1] - heights[k + cols]) * fx) * fz
    );
  };
  return {
    width: cols,
    height: rows,
    heights,
    west,
    north,
    step: [a, -e],
    east: lonAt(i1),
    south: latAt(j1),
    datum: options.datum ?? 'unknown',
    crs: { epsg: georeference.crs.epsg, citation: georeference.crs.citation },
    missing,
    min,
    max,
    at,
  };
}

/** A cropped elevation grid in a projected coordinate system, its easting and northing converted to metres. */
export interface ProjectedElevation {
  /** Samples across (west to east). */
  readonly width: number;
  /** Samples down (north to south). */
  readonly height: number;
  /** Heights in metres up from {@link ProjectedElevation.datum}, row 0 the north row; NaN where the data has none. */
  readonly heights: Float32Array;
  /** Easting of the first column's samples and northing of the first row's, metres. */
  readonly west: number;
  readonly north: number;
  /** Easting of the last column's samples and northing of the last row's, metres. */
  readonly east: number;
  readonly south: number;
  /** Metres between neighbouring samples, along a row (east) and down a column (south), both positive. */
  readonly step: readonly [number, number];
  /** The vertical datum, as given. */
  readonly datum: string;
  /** The horizontal coordinate system: the file's EPSG code (2056 for Swiss LV95) and name. */
  readonly crs: { readonly epsg: number | null; readonly citation: string | null };
  /** Samples with no data. */
  readonly missing: number;
  /** Lowest and highest valid height, metres. */
  readonly min: number;
  readonly max: number;
  /** Bilinear height at an easting and northing, metres; NaN outside the samples or next to a missing one. */
  at(easting: number, northing: number): number;
}

const LINEAR = { metre: 1, foot: 0.3048, 'us-foot': 1200 / 3937 } as const;

/**
 * Crops a projected, north-up raster band (a national grid such as Swiss LV95, EPSG:2056, from swisstopo swissALTI3D) to
 * an easting and northing window. Sample spacing is the pixel scale in the file's linear unit (metre, foot or US survey
 * foot, from ProjLinearUnits), converted to metres, and so are the eastings and northings of the window and the result.
 * `GeoWindow`'s `south`, `west`, `north` and `east` are northings and eastings here.
 * @example
 * const page = openTIFF(bytes).read(0); // one 1 km swissALTI3D tile, 0.5 m cells
 * const tile = readProjectedElevation(page, readGeoTIFF(page), { datum: 'LN02 (Swiss levelling, orthometric)' });
 * tile.at(2_600_100, 1_200_100); // metres above the datum at LV95 (E 2,600,100, N 1,200,100)
 * @throws RangeError for a raster that is not projected, is rotated, is not georeferenced, has the wrong number of
 * samples, or a window that misses it.
 */
export function readProjectedElevation(
  raster: ElevationRaster,
  georeference: ElevationGeoreference,
  options: ElevationOptions = {},
): ProjectedElevation {
  if (georeference.transform && georeference.crs.model !== 'projected')
    throw bad(`the raster is ${georeference.crs.model}; pass a projected raster, or use readElevation`);
  const units = georeference.linearUnits,
    g = readGrid(raster, georeference, options, units ? LINEAR[units] : 1),
    { at: inner, ...rest } = g;
  return { ...rest, at: (easting, northing) => inner(northing, easting) };
}

/**
 * The same grid with its heights stated against another vertical datum: every height gains `offset` metres, and the
 * result names `datum`. A GeoTIFF seldom carries its datum, so the offset is yours to state and cite: for the NOAA NCEI
 * Great Lakes grids the heights are metres from the lake's low water datum, and a land grid in NAVD 88 joins them once
 * the lake's low water datum is given in NAVD 88 at the place (a gauge's published value; the two differ along a coast).
 * @example
 * const lake = readElevation(page, georeference, { datum: 'Lake Superior LWD' });
 * const lakeNavd = rebaseElevation(lake, { datum: 'NAVD88', offset: 182.9 }); // LWD in NAVD 88, cited from the gauge
 * @throws RangeError for an offset that is not finite metres or a datum that is not named.
 */
export function rebaseElevation(
  elevation: Elevation,
  options: { readonly datum: string; readonly offset: number },
): Elevation {
  const { datum, offset } = options;
  if (typeof datum !== 'string' || !datum.trim())
    throw bad('rebaseElevation needs the datum the heights are now stated against');
  if (!Number.isFinite(offset))
    throw bad('rebaseElevation needs the offset in metres between the two datums, a finite number');
  const heights = new Float32Array(elevation.heights.length);
  for (let i = 0; i < heights.length; i++) heights[i] = elevation.heights[i]! + offset;
  return {
    ...elevation,
    heights,
    datum,
    min: elevation.min + offset,
    max: elevation.max + offset,
    at: (lat, lon) => elevation.at(lat, lon) + offset,
  };
}

/** Land and water grids read as one, from {@link joinElevations}. */
export interface JoinedElevation {
  /** The one vertical datum every part is stated against. */
  readonly datum: string;
  /** The grids, in the order they are tried. */
  readonly parts: readonly Elevation[];
  /** The height of the first part that holds a valid sample at the point, metres; NaN where none does. */
  at(lat: number, lon: number): number;
}

/**
 * Reads several geographic grids as one surface (a shore's land tile over a lake's bathymetry): a point takes the height
 * of the first grid that has a valid sample there. The grids must name the same vertical datum, because a height from
 * one datum next to a height from another is a step in the ground that is not there; state the offset with
 * {@link rebaseElevation} first. A land tile often holds the water's surface over a lake (3DEP does), so the first
 * valid grid is not always the one to show: `options.pick` gets each grid's height at the point (NaN where it has
 * none) and returns the index of the grid to read; it must return an index whose height is valid, or the point is NaN.
 * @example
 * const lakeNavd = rebaseElevation(lake, { datum: land.datum, offset }); // offset: stated and cited by the caller
 * const shore = joinElevations([land, lakeNavd], {
 *   // The lake bed only where the land tile sits at the water surface (183.6 m NAVD 88 here, read from the tile) and the
 *   // bed lies below it: a 90 m lake grid is too coarse to overrule the 10 m land tile on the shore itself.
 *   pick: ([ground, bed]) => (ground < 183.6 && bed < ground - 1 ? 1 : 0),
 * });
 * @throws RangeError for no grids, grids that name different datums, or a datum that is 'unknown'.
 */
export function joinElevations(
  parts: readonly Elevation[],
  options: { readonly pick?: (heights: readonly number[], lat: number, lon: number) => number } = {},
): JoinedElevation {
  if (!parts.length) throw bad('joinElevations needs at least one grid');
  const datum = parts[0]!.datum;
  if (datum === 'unknown')
    throw bad('joinElevations needs each grid to name its vertical datum, and this one is unknown');
  for (const part of parts)
    if (part.datum !== datum)
      throw bad(
        `joinElevations will not join heights from "${datum}" to heights from "${part.datum}"; state the offset between them with rebaseElevation first`,
      );
  return {
    datum,
    parts,
    at(lat, lon) {
      const heights = parts.map((part) => part.at(lat, lon));
      if (options.pick) {
        const h = heights[options.pick(heights, lat, lon)];
        return h === undefined ? Number.NaN : h;
      }
      for (const h of heights) if (!Number.isNaN(h)) return h;
      return Number.NaN;
    },
  };
}

/**
 * Joins projected tiles that share one sample lattice (the same step, offsets a whole number of steps apart, as the 1 km
 * tiles of swissALTI3D) into one grid; where tiles overlap the later tile's valid sample wins, and where none reaches
 * the sample is missing.
 * @example
 * const valley = mosaicElevation(pages.map((p) => readProjectedElevation(p, readGeoTIFF(p), { datum: 'LN02' })));
 * @throws RangeError for no tiles, tiles with different steps, datums or coordinate systems, or a lattice that does not line up.
 */
export function mosaicElevation(tiles: readonly ProjectedElevation[]): ProjectedElevation {
  if (!tiles.length) throw bad('mosaicElevation needs at least one tile');
  const [first] = tiles,
    [sx, sy] = first.step;
  for (const t of tiles) {
    if (Math.abs(t.step[0] - sx) > 1e-6 * sx || Math.abs(t.step[1] - sy) > 1e-6 * sy)
      throw bad('tiles must share one step');
    if (t.datum !== first.datum || t.crs.epsg !== first.crs.epsg)
      throw bad('tiles must share one datum and coordinate system');
  }
  const west = Math.min(...tiles.map((t) => t.west)),
    north = Math.max(...tiles.map((t) => t.north)),
    east = Math.max(...tiles.map((t) => t.east)),
    south = Math.min(...tiles.map((t) => t.south)),
    width = Math.round((east - west) / sx) + 1,
    height = Math.round((north - south) / sy) + 1;
  if (width * height > MAX_TEXELS) throw bad(`${width} by ${height} samples is over ${MAX_TEXELS}`);
  const heights = new Float32Array(width * height).fill(NaN);
  for (const t of tiles) {
    const i0 = (t.west - west) / sx,
      j0 = (north - t.north) / sy;
    if (Math.abs(i0 - Math.round(i0)) > 1e-3 || Math.abs(j0 - Math.round(j0)) > 1e-3)
      throw bad('tiles do not lie on one sample lattice');
    for (let j = 0; j < t.height; j++)
      for (let i = 0; i < t.width; i++) {
        const v = t.heights[j * t.width + i];
        if (!Number.isNaN(v)) heights[(j + Math.round(j0)) * width + i + Math.round(i0)] = v;
      }
  }
  let missing = 0,
    min = Infinity,
    max = -Infinity;
  for (const v of heights)
    if (Number.isNaN(v)) missing++;
    else {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  const at = (easting: number, northing: number): number => {
    const u = (easting - west) / sx,
      v = (north - northing) / sy;
    if (!(u >= 0 && v >= 0 && u <= width - 1 && v <= height - 1)) return NaN;
    const i = Math.min(Math.floor(u), width - 2),
      j = Math.min(Math.floor(v), height - 2),
      fx = u - i,
      fz = v - j,
      k = j * width + i;
    return (
      (heights[k] + (heights[k + 1] - heights[k]) * fx) * (1 - fz) +
      (heights[k + width] + (heights[k + width + 1] - heights[k + width]) * fx) * fz
    );
  };
  return {
    width,
    height,
    heights,
    west,
    north,
    east,
    south,
    step: first.step,
    datum: first.datum,
    crs: first.crs,
    missing,
    min,
    max,
    at,
  };
}

/** An ellipsoid: semi-major axis `a`, metres, and flattening `f`. */
export interface Ellipsoid {
  readonly a: number;
  readonly f: number;
}

/** GRS 80 (Moritz 1980), the ellipsoid of NAD 83 (EPSG:4269). */
export const GRS80: Ellipsoid = Object.freeze({ a: 6378137, f: 1 / 298.257222101 });
/** WGS 84 (NIMA TR8350.2), the ellipsoid of GPS (EPSG:4326). Within 0.1 mm of GRS 80. */
export const WGS84: Ellipsoid = Object.freeze({ a: 6378137, f: 1 / 298.257223563 });

/** A site on the earth: latitude and longitude, degrees, and height above the ellipsoid, metres. */
export interface Site {
  readonly lat: number;
  readonly lon: number;
  readonly height?: number;
}

/** A local tangent plane at a site, in metres: x east, y up, z south (north is -z), the site at the origin. */
export interface LocalFrame {
  readonly site: Required<Site>;
  readonly ellipsoid: Ellipsoid;
  /** World [x, y, z] metres of a latitude, longitude and ellipsoid height. */
  toLocal(lat: number, lon: number, height?: number): [number, number, number];
  /** [lat, lon, height] of world (x, y, z) metres; `y` defaults to 0 (a point on the plane). */
  toGeographic(x: number, z: number, y?: number): [number, number, number];
}

const RAD = Math.PI / 180;

/**
 * The local east, north, up frame at a site (Hofmann-Wellenhof et al. 2008, section 8.2.2), turned to the engine's axes:
 * x east, y up, z south. Exact on the ellipsoid in both directions (Bowring's 1976 inverse, iterated to below 0.1 mm).
 * @example
 * const frame = localFrame({ lat: 46.9983, lon: -85.11 });
 * frame.toLocal(47.0073, -85.11); // about [0, -0.08, -1000]: 1 km north, 8 cm below the plane by the curve
 * @throws RangeError for a latitude outside -90 to 90, a non-finite longitude or height, or a bad ellipsoid.
 */
export function localFrame(site: Site, ellipsoid: Ellipsoid = GRS80): LocalFrame {
  const { a, f } = ellipsoid,
    lat0 = site.lat,
    lon0 = site.lon,
    h0 = site.height ?? 0;
  if (!(a > 0) || !(f >= 0 && f < 1)) throw bad('the ellipsoid needs a > 0 and 0 <= f < 1');
  if (!(Math.abs(lat0) <= 90) || !Number.isFinite(lon0) || !Number.isFinite(h0))
    throw bad('the site needs a latitude from -90 to 90, a finite longitude and a finite height');
  const e2 = f * (2 - f),
    b = a * (1 - f),
    ep2 = e2 / (1 - e2);
  const ecef = (lat: number, lon: number, h: number): [number, number, number] => {
    const p = lat * RAD,
      l = lon * RAD,
      s = Math.sin(p),
      n = a / Math.sqrt(1 - e2 * s * s),
      r = (n + h) * Math.cos(p);
    return [r * Math.cos(l), r * Math.sin(l), (n * (1 - e2) + h) * s];
  };
  const sp = Math.sin(lat0 * RAD),
    cp = Math.cos(lat0 * RAD),
    sl = Math.sin(lon0 * RAD),
    cl = Math.cos(lon0 * RAD),
    [X0, Y0, Z0] = ecef(lat0, lon0, h0);
  return {
    site: { lat: lat0, lon: lon0, height: h0 },
    ellipsoid,
    toLocal(lat, lon, height = 0) {
      const [X, Y, Z] = ecef(lat, lon, height),
        dx = X - X0,
        dy = Y - Y0,
        dz = Z - Z0,
        east = -sl * dx + cl * dy,
        north = -sp * cl * dx - sp * sl * dy + cp * dz,
        up = cp * cl * dx + cp * sl * dy + sp * dz;
      return [east, up, -north];
    },
    toGeographic(x, z, y = 0) {
      const east = x,
        north = -z,
        up = y,
        X = X0 - sl * east - sp * cl * north + cp * cl * up,
        Y = Y0 + cl * east - sp * sl * north + cp * sl * up,
        Z = Z0 + cp * north + sp * up,
        p = Math.hypot(X, Y);
      // Bowring: iterate the parametric latitude; three rounds reach well below 0.1 mm on the earth.
      let beta = Math.atan2(Z, (1 - f) * p),
        phi = 0;
      for (let k = 0; k < 3; k++) {
        const sb = Math.sin(beta),
          cb = Math.cos(beta);
        phi = Math.atan2(Z + ep2 * b * sb * sb * sb, p - e2 * a * cb * cb * cb);
        beta = Math.atan2((1 - f) * Math.sin(phi), Math.cos(phi));
      }
      const s = Math.sin(phi),
        h = p * Math.cos(phi) + Z * s - a * Math.sqrt(1 - e2 * s * s);
      return [phi / RAD, Math.atan2(Y, X) / RAD, h];
    },
  };
}

/** Options of {@link elevationField}. */
export interface ElevationFieldOptions {
  /** The site at the world origin, or a frame from {@link localFrame}. */
  readonly site: Site | LocalFrame;
  /**
   * World [x, z] extent of the grid, metres. Default the largest box the elevation covers whose centre is the site's
   * (so the world origin is the site), a whole number of `spacing` each side, so the site is a texel.
   */
  readonly size?: readonly [number, number];
  /** World x and z of the grid's minimum corner. Default `-size / 2` (the site at the centre). */
  readonly origin?: readonly [number, number];
  /** Metres between texels of the resampled grid. Default the source's own spacing north to south at the site. */
  readonly spacing?: number;
  /** How a missing sample is filled, as `gridHeightField`'s `fill`. Default `'nearest'`. */
  readonly fill?: GridFill;
  /**
   * `false` (default): y is the height above the datum, so a level water surface at the datum stays flat at y = 0 across
   * the whole window. `true`: y is the tangent plane's up, so the ground falls away by about d^2 / 2R (70 m at 30 km).
   */
  readonly curvature?: boolean;
  /**
   * Relief finer than the source cells, metres added to each resampled texel at its world (x, z): the engine's own
   * procedural detail, never surveyed data. The result's `detailed` is true when it is given. Default none.
   */
  readonly detail?: (x: number, z: number) => number;
}

/** A height function in local metres resampled from an {@link Elevation}. */
export interface ElevationField extends GridHeightField {
  /** The frame its world coordinates are in. */
  readonly frame: LocalFrame;
  /** The vertical datum heights are measured from (`'tangent plane'` when `curvature` is true). */
  readonly datum: string;
  /** Metres between the source samples (east, south) at the site: the finest surveyed relief the field holds. */
  readonly surveyed: readonly [number, number];
  /** Metres between the resampled texels. */
  readonly spacing: number;
  /** Whether procedural `detail` was added (relief below `surveyed` is then not survey data). */
  readonly detailed: boolean;
}

const MAX_TEXELS = 2 ** 26;

/**
 * Resamples an elevation onto a site's local tangent plane: a height function `(x, z) => y` in metres for `Terrain`,
 * `heightfield`, `TerrainQuery` or the physics `TerrainBed` (its `elevations`), x east and z south of the site.
 * @example
 * const bed = elevationField(lake, { site: { lat: 46.9983, lon: -85.11 }, spacing: 90 });
 * bed(0, 0); // the depth at the site, metres below the datum
 * @throws RangeError for a size or origin the elevation does not cover sensibly, a spacing that is not positive, or more
 * than 67,108,864 texels.
 */
export function elevationField(elevation: Elevation, options: ElevationFieldOptions): ElevationField {
  const frame = 'toLocal' in options.site ? options.site : localFrame(options.site),
    { lat, lon } = frame.site;
  // Metres between source samples at the site.
  const [ex] = frame.toLocal(lat, lon + elevation.step[0]),
    [, , sz] = frame.toLocal(lat - elevation.step[1], lon),
    surveyed = [Math.abs(ex), Math.abs(sz)] as const;
  const spacing = options.spacing ?? surveyed[1];
  if (!(spacing > 0) || !Number.isFinite(spacing)) throw bad('spacing must be a positive number of metres');
  let size = options.size;
  if (!size) {
    // The four corners of the samples in local metres; the box centred on the site inside all of them.
    const corners = [
      frame.toLocal(elevation.north, elevation.west),
      frame.toLocal(elevation.north, elevation.east),
      frame.toLocal(elevation.south, elevation.west),
      frame.toLocal(elevation.south, elevation.east),
    ];
    const halfX = Math.min(-Math.min(corners[0][0], corners[2][0]), Math.min(corners[1][0], corners[3][0])),
      halfZ = Math.min(-Math.min(corners[0][2], corners[1][2]), Math.min(corners[2][2], corners[3][2]));
    // Whole texels each side, so the site is a texel and keeps its own height (a shoal top is not averaged away).
    const nx = Math.floor(halfX / spacing),
      nz = Math.floor(halfZ / spacing);
    if (!(nx >= 1 && nz >= 1))
      throw bad('the site is outside the elevation (or within a spacing of its edge); pass size and origin');
    size = [2 * nx * spacing, 2 * nz * spacing];
  }
  const origin = options.origin ?? ([-size[0] / 2, -size[1] / 2] as const),
    width = Math.max(2, Math.round(size[0] / spacing) + 1),
    height = Math.max(2, Math.round(size[1] / spacing) + 1);
  if (width * height > MAX_TEXELS) throw bad(`${width} by ${height} texels is over ${MAX_TEXELS}; raise spacing`);
  const curvature = options.curvature ?? false,
    detail = options.detail,
    heights = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    const z = origin[1] + (size[1] * r) / (height - 1);
    for (let c = 0; c < width; c++) {
      const x = origin[0] + (size[0] * c) / (width - 1),
        [la, lo] = frame.toGeographic(x, z);
      let y = elevation.at(la, lo);
      if (curvature && !Number.isNaN(y)) y = frame.toLocal(la, lo, y)[1];
      if (detail && !Number.isNaN(y)) y += detail(x, z);
      heights[r * width + c] = y;
    }
  }
  const field = gridHeightField({ width, height, heights, size, origin, fill: options.fill ?? 'nearest' });
  return Object.assign(field, {
    frame,
    datum: curvature ? 'tangent plane' : elevation.datum,
    surveyed,
    spacing,
    detailed: !!detail,
  });
}

/** Options of {@link projectedElevationField}. */
export interface ProjectedFieldOptions {
  /**
   * The easting and northing, metres, that become the world origin (x = 0, z = 0): the documented origin of the local
   * metric frame. Default the centre of the grid, snapped to a sample.
   */
  readonly site?: { readonly easting: number; readonly northing: number };
  /** World [x, z] extent, metres. Default the largest box centred on the site inside the grid, a whole number of `spacing` each side. */
  readonly size?: readonly [number, number];
  /** World x and z of the grid's minimum corner. Default `-size / 2`. */
  readonly origin?: readonly [number, number];
  /** Metres between resampled texels. Default the source's own north-south step. */
  readonly spacing?: number;
  /** How a missing sample is filled, as `gridHeightField`'s `fill`. Default `'nearest'`. */
  readonly fill?: GridFill;
}

/** A height function in local metres resampled from a {@link ProjectedElevation}. */
export interface ProjectedElevationField extends GridHeightField {
  /** The easting and northing, metres, at the world origin. */
  readonly site: { readonly easting: number; readonly northing: number };
  /** The vertical datum heights are measured from. */
  readonly datum: string;
  /** Metres between the source samples (east, south). */
  readonly surveyed: readonly [number, number];
  /** Metres between the resampled texels. */
  readonly spacing: number;
  /** World [x, z] of an easting and northing: x = easting - site.easting, z = site.northing - northing (north is -z). */
  toWorld(easting: number, northing: number): [number, number];
  /** Easting and northing of world (x, z). */
  toProjected(x: number, z: number): [number, number];
}

/**
 * Resamples a projected elevation onto a local metric frame: x east and z south of `site` (north is -z, as in
 * `@margoengine/sky`), y the height above the datum. The frame is the grid plane itself, so distances are grid distances
 * (LV95's scale factor differs from 1 by under 100 ppm over Switzerland); there is no earth curvature.
 * @example
 * const ground = projectedElevationField(valley, { site: { easting: 2_600_500, northing: 1_200_500 }, spacing: 2 });
 * ground(0, 0); // metres above the datum at the site
 * @throws RangeError for a spacing that is not positive, a site outside the grid, or more than 67,108,864 texels.
 */
export function projectedElevationField(
  elevation: ProjectedElevation,
  options: ProjectedFieldOptions = {},
): ProjectedElevationField {
  const [sx, sy] = elevation.step,
    spacing = options.spacing ?? sy;
  if (!(spacing > 0) || !Number.isFinite(spacing)) throw bad('spacing must be a positive number of metres');
  const site = options.site ?? {
    easting: elevation.west + Math.floor((elevation.width - 1) / 2) * sx,
    northing: elevation.north - Math.floor((elevation.height - 1) / 2) * sy,
  };
  if (!Number.isFinite(site.easting) || !Number.isFinite(site.northing))
    throw bad('the site needs a finite easting and northing');
  let size = options.size;
  if (!size) {
    const nx = Math.floor(Math.min(site.easting - elevation.west, elevation.east - site.easting) / spacing),
      nz = Math.floor(Math.min(site.northing - elevation.south, elevation.north - site.northing) / spacing);
    if (!(nx >= 1 && nz >= 1))
      throw bad('the site is outside the elevation (or within a spacing of its edge); pass size and origin');
    size = [2 * nx * spacing, 2 * nz * spacing];
  }
  const origin = options.origin ?? ([-size[0] / 2, -size[1] / 2] as const),
    width = Math.max(2, Math.round(size[0] / spacing) + 1),
    height = Math.max(2, Math.round(size[1] / spacing) + 1);
  if (width * height > MAX_TEXELS) throw bad(`${width} by ${height} texels is over ${MAX_TEXELS}; raise spacing`);
  const heights = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    const z = origin[1] + (size[1] * r) / (height - 1);
    for (let c = 0; c < width; c++) {
      const x = origin[0] + (size[0] * c) / (width - 1);
      heights[r * width + c] = elevation.at(site.easting + x, site.northing - z);
    }
  }
  const field = gridHeightField({ width, height, heights, size, origin, fill: options.fill ?? 'nearest' });
  return Object.assign(field, {
    site: { easting: site.easting, northing: site.northing },
    datum: elevation.datum,
    surveyed: elevation.step,
    spacing,
    toWorld: (easting: number, northing: number): [number, number] => [
      easting - site.easting,
      site.northing - northing,
    ],
    toProjected: (x: number, z: number): [number, number] => [site.easting + x, site.northing - z],
  });
}
