// The load step of the kit's imperfections: a kit vehicle's .glb carries its wear masks in COLOR_0 (r grime, g wear,
// b soot, a fade) and each material's substrate in its `extras`, but a glTF viewer only multiplies the base colour by
// COLOR_0, so the masks show as a tint. `installWear` reads each material's substrate, loads the CC0 scans the layers
// show (`WEAR_SCANS`: map, normal and height) and gives the material `layered({ layers: wearLayers(substrate, maps) })`
// through `installModelFeatures`, so the masks pick where each scan shows and stop tinting the paint.
// Each material wears as its own substrate: a wooden step on iron hangers shows peeling paint on the wood and rust on
// the iron. A material with no substrate fails the install (nothing is left tinted without saying so).
import { installModelFeatures } from '@margoengine/materials';
import { layered, type MaterialLayer } from '@margoengine/materials/layered';
import { loadTexture, type Texture } from '@margoengine/materials/texture';
import { MargoError } from '@margoengine/math/errors';
import { WEAR_SCANS, wearLayers, type WearScanMaps, type WearSubstrate } from './wear.js';

const HELP = 'See https://margoengine.com/errors#vehicle-wear';
const SUBSTRATES: readonly WearSubstrate[] = [
  'painted-wood',
  'painted-steel',
  'bare-iron',
  'canvas',
  'glass',
  'brass',
  'rubber',
];

/** Loads one scanned set (`polyhaven:<id>`, as `WEAR_SCANS` names them) as repeating textures. */
export type WearScanSource = (scan: string, signal?: AbortSignal) => Promise<WearScanMaps<Texture>>;
/** A loaded glTF PBR model (`@margoengine/gltf/pbr`), as `installModelFeatures` takes it. */
export type WearModel = Parameters<typeof installModelFeatures>[0];

/** Options of {@link installWear}. */
export interface InstallWearOptions {
  /** Loads the scans by id; {@link polyHavenScans} reads them from the asset library. Each id is asked for once. */
  readonly scans: WearScanSource;
  /** Repeats per metre of the kit's metre UVs. Default 0.5 (one repeat every 2 m). */
  readonly tiling?: number;
  readonly signal?: AbortSignal;
}
/** What {@link installWear} did; `dispose()` gives the materials back their own shading (the textures stay the caller's). */
export interface WearInstallation {
  /** The materials weathered, by substrate. */
  readonly materials: Readonly<Partial<Record<WearSubstrate | 'scanned', number>>>;
  dispose(): void;
  [Symbol.dispose](): void;
}

/** The scan ids one substrate's layers show: grime and soot share one scan, so a substrate needs at most three sets. */
export function wearScanIds(substrate: WearSubstrate): { grime: string; wear: string; soot: string; fade: string } {
  const wear =
    substrate === 'painted-wood'
      ? WEAR_SCANS['wear:wood']
      : substrate === 'canvas'
        ? WEAR_SCANS['wear:canvas']
        : WEAR_SCANS['wear:metal'];
  return { grime: WEAR_SCANS.grime, wear, soot: WEAR_SCANS.soot, fade: WEAR_SCANS.fade };
}

/**
 * Weathers a loaded kit vehicle: every material a primitive draws gets the scan layers of its `extras.substrate`.
 * Checks every material and loads every scan before changing anything.
 * @throws MargoError when a material has no substrate, or a scan does not load; AbortError on `signal`.
 */
export async function installWear(model: WearModel, options: InstallWearOptions): Promise<WearInstallation> {
  if (!model || !Array.isArray(model.primitives))
    throw new TypeError('installWear needs a loaded glTF PBR model; pass the model gltf/pbr loaded');
  if (!options || typeof options.scans !== 'function')
    throw new TypeError(
      'installWear needs scans: (id) => Promise<{ map, normalMap, heightMap }>; pass polyHavenScans(...)',
    );
  const { signal } = options,
    tiling = options.tiling ?? 0.5;
  if (!(tiling > 0 && Number.isFinite(tiling)))
    throw new RangeError('installWear tiling must be above 0; pass repeats per metre such as 0.5');
  signal?.throwIfAborted();
  const records = [...new Set(model.primitives.map((p) => p.material))];
  // A material with a scanned base (`extras.scan`, as the track generator writes for ballast, sleepers and rails) and no
  // substrate shows that scan everywhere, with untextured grime, polish, soot and fade over it from the same masks.
  const scanOf = (record: (typeof records)[number]) => {
    const e = record.extras as { substrate?: unknown; scan?: unknown } | undefined;
    return e?.substrate === undefined && typeof e?.scan === 'string' ? e.scan : undefined;
  };
  const substrates = records.map((record) => {
    const s = (record.extras as { substrate?: unknown } | undefined)?.substrate;
    if (scanOf(record)) return undefined;
    if (!SUBSTRATES.includes(s as WearSubstrate))
      throw new MargoError(
        'unsupported',
        `Material ${record.name === undefined ? '(unnamed)' : `"${record.name}"`} has no wear substrate or base scan in its extras, so its COLOR_0 masks would show as a tint; build it with @margoengine/vehicles/kit. ${HELP}`,
      );
    return s as WearSubstrate;
  });
  // Each scan once, whatever number of materials shows it.
  const loading = new Map<string, Promise<WearScanMaps<Texture>>>(),
    load = (id: string) => {
      let p = loading.get(id);
      if (!p) loading.set(id, (p = options.scans(id, signal)));
      return p;
    };
  const ids = substrates.map((s) => (s ? wearScanIds(s) : undefined));
  for (const set of ids) if (set) for (const id of Object.values(set)) load(id);
  for (const record of records) {
    const base = scanOf(record);
    if (base) load(base);
  }
  const loaded = new Map<string, WearScanMaps<Texture>>(),
    settled = await Promise.allSettled(loading.values());
  [...loading.keys()].forEach((id, k) => {
    const r = settled[k];
    if (r.status === 'rejected') {
      if ((r.reason as Error)?.name === 'AbortError') throw r.reason;
      throw new MargoError(
        'unsupported',
        `Wear scan ${id} did not load: ${(r.reason as Error)?.message ?? r.reason}. ${HELP}`,
      );
    }
    if (!r.value?.map)
      throw new MargoError(
        'unsupported',
        `Wear scan ${id} has no colour map; the layers need its map, normalMap and heightMap. ${HELP}`,
      );
    loaded.set(id, r.value);
  });
  signal?.throwIfAborted();
  const count: Partial<Record<WearSubstrate | 'scanned', number>> = {};
  // Only map, normal and height: grime and soot share their scan, so four layers read 8 textures, within layered()'s 9.
  const pick = (m: WearScanMaps<Texture>): WearScanMaps<Texture> => ({
    map: m.map,
    normalMap: m.normalMap,
    heightMap: m.heightMap,
  });
  const entries = records.map((record, i) => {
    const s = substrates[i],
      set = ids[i];
    if (!s || !set) {
      count.scanned = (count.scanned ?? 0) + 1;
      return [record, [layered({ layers: scannedLayers(loaded.get(scanOf(record)!)!, tiling) })]] as const;
    }
    count[s] = (count[s] ?? 0) + 1;
    const layers = wearLayers(
      s,
      {
        grime: pick(loaded.get(set.grime)!),
        wear: pick(loaded.get(set.wear)!),
        soot: pick(loaded.get(set.soot)!),
        fade: pick(loaded.get(set.fade)!),
      },
      { tiling },
    );
    return [record, [layered({ layers })]] as const;
  });
  const installed = installModelFeatures(model, entries);
  return { materials: count, dispose: installed.dispose, [Symbol.dispose]: installed.dispose };
}

/**
 * The layers of a material with a scanned base: the scan's colour and normal over the whole surface, then the COLOR_0
 * masks as untextured layers (fade a, grime r, polish g as the scan lightened and smoothed, soot b), 2 textures in all.
 */
function scannedLayers(scan: WearScanMaps<Texture>, tile: number): MaterialLayer[] {
  const tiling: [number, number] = [tile, tile];
  const mask = (vertexChannel: 'r' | 'g' | 'b' | 'a', rest: MaterialLayer): MaterialLayer => ({
    vertexChannel,
    roughness: 0.95,
    ...rest,
  });
  return [
    { map: scan.map, normalMap: scan.normalMap, tiling, roughness: 1 },
    mask('a', { color: [0.62, 0.6, 0.56], opacity: 0.45 }),
    mask('r', { color: [0.12, 0.1, 0.08] }),
    mask('g', { map: scan.map, tiling, color: [1.5, 1.45, 1.4], roughness: 0.45, metalness: 0.2 }),
    mask('b', { color: [0.035, 0.032, 0.03] }),
  ];
}

/** Options of {@link polyHavenScans}. */
export interface PolyHavenScanOptions {
  /** The resolution in the file names. Default '2k'. */
  readonly size?: '1k' | '2k' | '4k';
  /** Default `globalThis.fetch`. */
  readonly fetch?: typeof fetch;
}
/**
 * Loads Poly Haven scans as the asset library stores them: `<folder>/<id>_diff_<size>.jpg` (sRGB colour),
 * `<id>_nor_gl_<size>.jpg` (OpenGL tangent normals) and `<id>_disp_<size>.jpg` (height), all repeating. `folder(id)`
 * gives each scan's folder URL (the library keeps them under its subjects' `textures/<id>/`).
 */
export function polyHavenScans(
  folder: (id: string) => string | URL,
  options: PolyHavenScanOptions = {},
): WearScanSource {
  if (typeof folder !== 'function')
    throw new TypeError("polyHavenScans needs folder: (id) => the scan's folder URL; pass one");
  const size = options.size ?? '2k';
  return async (scan, signal) => {
    const id = /^polyhaven:([a-z0-9_]+)$/.exec(scan)?.[1];
    if (!id) throw new MargoError('unsupported', `Wear scan ${scan} is not a Poly Haven id (polyhaven:<id>). ${HELP}`);
    const base = String(folder(id)).replace(/\/?$/, '/'),
      get = (kind: string, colorSpace: 'srgb' | 'linear') =>
        loadTexture(`${base}${id}_${kind}_${size}.jpg`, {
          signal,
          colorSpace,
          wrapS: 'repeat',
          wrapT: 'repeat',
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
    const [map, normalMap, heightMap] = await Promise.all([
      get('diff', 'srgb'),
      get('nor_gl', 'linear'),
      get('disp', 'linear'),
    ]);
    return { map, normalMap, heightMap };
  };
}
