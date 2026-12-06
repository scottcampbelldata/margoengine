// The asset library as data: an index of the models, textures and skies a film loads by id from a folder or a URL the
// app serves (the files themselves are never in the repository; each library folder has a LABEL.md saying where every
// item came from). The index is `library.json` at the library root, written by `tools/library-index.mjs` from the
// folders (`<subject>/<kind>/<id>/<id>_2k.gltf`, `<subject>/hdri/<id>_2k.hdr`, and any asset folder holding an
// `asset.json` manifest: the one layout every lane exports to, an asset's parts and data in its own folder). This
// module reads and checks both, so a
// scene asks for an asset by id and the page loads the file with the package that owns the format (`@margoengine/gltf`
// for models, `@margoengine/environment` for skies). With no library a scene draws its procedural pieces and fetches nothing.

import { SHIP_KINDS } from './fleet.js';

/** What an asset is: a `model` (glTF), a `sky` (an HDR panorama) or a `texture`. */
export type AssetType = 'model' | 'sky' | 'texture';
/** One asset of the library. */
export interface LibraryAsset {
  /** Unique across the library, as the source names it (`ocean_buoy`). */
  readonly id: string;
  /** The film or subject folder it sits in (`japan-2011-coast`). */
  readonly subject: string;
  /** The folder kind (`boats`, `buildings`, `plants`, `hdri` ...). */
  readonly kind: string;
  readonly type: AssetType;
  /** Path of the file to load, relative to the library root, with forward slashes. */
  readonly file: string;
  /** Bytes of the file (0 when unknown). */
  readonly bytes: number;
  /**
   * Every file of an asset exported in parts (an `asset.json` manifest's `parts`, relative to the library root, `file`
   * first); absent for a one-file asset.
   */
  readonly parts?: readonly string[];
  /** A JSON the lane wrote beside the parts (placement, build order, motion), relative to the library root. */
  readonly data?: string;
}
/** The checked index. */
export interface Library {
  readonly root: string;
  readonly assets: readonly LibraryAsset[];
  readonly byId: ReadonlyMap<string, LibraryAsset>;
}
/** The asset types an index may hold. */
export const ASSET_TYPES: readonly AssetType[] = ['model', 'sky', 'texture'];

const SAFE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const joinRoot = (root: string, file: string) => (root.endsWith('/') || root === '' ? root : root + '/') + file;

/**
 * Checks an index (`{ version: 1, assets: [...] }`) and returns it with a lookup by id.
 * @throws TypeError when `data` is not an index object; RangeError for a missing or repeated id, an unknown type, or a
 * file path that is empty, absolute or climbs out of the root. The message names the asset.
 */
export function parseLibrary(data: unknown, root = ''): Library {
  const d = data as { version?: unknown; assets?: unknown };
  if (typeof d !== 'object' || d === null || d.version !== 1 || !Array.isArray(d.assets))
    throw new TypeError('A library index is { version: 1, assets: [...] }; build it with tools/library-index.mjs.');
  const byId = new Map<string, LibraryAsset>();
  for (const [i, a] of (d.assets as Record<string, unknown>[]).entries()) {
    const id = a?.id;
    if (typeof id !== 'string' || !id)
      throw new RangeError(`Library asset ${i} has no id; give each asset a unique id.`);
    if (byId.has(id)) throw new RangeError(`Library asset ${id} is listed twice; ids are unique across the library.`);
    if (!ASSET_TYPES.includes(a.type as AssetType))
      throw new RangeError(`Library asset ${id} has type ${String(a.type)}; use ${ASSET_TYPES.join(', ')}.`);
    const file = a.file;
    if (typeof file !== 'string' || !SAFE.test(file) || file.split('/').some((p) => p === '..' || p === '.'))
      throw new RangeError(
        `Library asset ${id} has file ${String(file)}; use a relative path of letters, digits, dot, dash and underscore inside the root.`,
      );
    const safe = (path: unknown, what: string) => {
      if (typeof path !== 'string' || !SAFE.test(path) || path.split('/').some((p) => p === '..' || p === '.'))
        throw new RangeError(
          `Library asset ${id} has ${what} ${String(path)}; use a relative path of letters, digits, dot, dash and underscore inside the root.`,
        );
      return path;
    };
    if (a.parts !== undefined && (!Array.isArray(a.parts) || !a.parts.length || a.parts[0] !== file))
      throw new RangeError(
        `Library asset ${id} has parts that do not start with its file; list every part, file first.`,
      );
    byId.set(id, {
      id,
      subject: String(a.subject ?? ''),
      kind: String(a.kind ?? ''),
      type: a.type as AssetType,
      file,
      bytes: typeof a.bytes === 'number' && a.bytes >= 0 ? a.bytes : 0,
      ...(a.parts === undefined ? {} : { parts: Object.freeze((a.parts as unknown[]).map((p) => safe(p, 'part'))) }),
      ...(a.data === undefined ? {} : { data: safe(a.data, 'data') }),
    });
  }
  return Object.freeze({ root, assets: Object.freeze([...byId.values()]), byId });
}

/**
 * Fetches and checks `library.json` under `root` (a URL, with or without the closing slash). The request aborts with
 * `signal`.
 * @throws RangeError when the request fails (the message names the URL and status); a bad index throws as {@link parseLibrary}.
 */
export async function fetchLibrary(
  root: string,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<Library> {
  const get = options.fetch ?? fetch;
  const url = joinRoot(root, 'library.json');
  const response = await get(url, { signal: options.signal });
  if (!response.ok)
    throw new RangeError(
      `Could not load the asset library index ${url} (status ${response.status}); serve the library folder and run tools/library-index.mjs.`,
    );
  return parseLibrary(await response.json(), root);
}

/**
 * The URL of an asset's file under the library root.
 * @throws RangeError for an id not in the library.
 */
export function assetUrl(library: Library, id: string): string {
  const a = library.byId.get(id);
  if (!a) throw new RangeError(`Unknown library asset ${id}; use an id from library.assets.`);
  return joinRoot(library.root, a.file);
}

/** The manifest's file name in an asset folder. */
export const ASSET_MANIFEST = 'asset.json';

/**
 * An asset's manifest (`asset.json` in its folder): the one layout every lane exports to. Each asset has a folder of its
 * own, `<lane>/<id>/`, holding its parts (one or several `.margo` or glTF files, loaded together as one asset), an
 * optional JSON of the lane's data (placement, build order, motion) and this file:
 * `{ "format": "margo-asset", "version": 1, "id": "c14-hydro-chain", "parts": ["c14-dam-penstock.margo", ...], "data": "c14.json" }`.
 */
export interface AssetManifest {
  readonly id: string;
  /** The parts' paths, each joined to the folder given to {@link parseAssetManifest}, in load order. */
  readonly parts: readonly string[];
  /** The data JSON's path joined to the folder, when the manifest names one. */
  readonly data?: string;
  /**
   * Declared exceptions to the library asset rule: findings this asset is known to hold until it is fixed, each naming
   * its finding `code`, the `node` holding it and/or the tag or path (`what`) it covers on every node, and the `gap` (a
   * known-bug or gap row) that tracks the fix.
   */
  readonly exceptions?: readonly AssetRuleException[];
  /** What the asset is, for search, the export gate and certification ({@link AssetMetadata}); absent on older assets. */
  readonly meta?: AssetMetadata;
  /**
   * Named variants of this asset: each a selection of the options and parameters the asset declares (its glTF scene's
   * `margo:variants`; `@margoengine/gltf/scene` `AssetVariants` applies them), optionally from one of its presets:
   * `{ "No. 4014 (1941)": { "preset": "1941", "tender": "coal" } }`. A named historical vehicle is a row here, not a
   * new build. The names and values are checked here for their shape; `AssetVariants` checks them against the asset.
   */
  readonly variants?: Readonly<Record<string, AssetVariantSelection>>;
}
/** One named variant of an asset manifest: slot choices (text), parameter values (metres) and an optional `preset`. */
export type AssetVariantSelection = Readonly<Record<string, string | number>>;

/**
 * The selection a manifest's named variant stands for, as `AssetVariants.select` takes it.
 * @throws RangeError for a name the manifest does not list, naming those it does.
 */
export function assetVariant(manifest: AssetManifest, name: string): AssetVariantSelection {
  const selection = manifest.variants?.[name];
  if (!selection)
    throw new RangeError(
      `Asset ${manifest.id} has no variant ${JSON.stringify(name)}; its manifest lists ${Object.keys(manifest.variants ?? {}).join(', ') || 'none'}.`,
    );
  return { ...selection };
}
/**
 * An asset's library metadata, the manifest's `meta` (written by the Margo Blender add-on's library export, the batch
 * import cleanup and the generators; checked by {@link parseAssetManifest} and by `tools/asset-gate.mjs` at export and
 * certification). Only `kind` is required; a rail vehicle (a kind in {@link RAIL_KINDS}) also needs `gauge`, `coupler`
 * and `spec`, its `margo-rail-spec` file (`@margoengine/physics/rail` `readRailSpec`).
 */
export interface AssetMetadata {
  /** What it is: `locomotive`, `coach`, `sleeper`, `dining`, `boxcar`, `hopper`, `caboose`, `tender`, `battleship`, `prop` ... (lower case). */
  readonly kind: string;
  /** The class or type designation (`Ge 4/4 I`, `Big Boy`, `Fletcher`). */
  readonly class?: string;
  /** Motive power: `steam-coal`, `steam-wood`, `diesel`, `electric`, `sail`, `none` ... */
  readonly power?: string;
  /** The years it represents: one year or `[from, to]`. */
  readonly era?: number | readonly [number, number];
  /** Where it ran or stood (`US`, `CH`, `Great Lakes`). */
  readonly region?: string;
  /** The original railway, navy or owner. */
  readonly owner?: string;
  /** A ship's hull number or pennant (`BB-61`, `D 23`), or a vehicle's running number: what tells one of a class from another. */
  readonly hull?: string;
  /** Rail vehicles: a named gauge (`standard`, `metre` ...) or metres between the wheel contact centres. */
  readonly gauge?: string | number;
  /** Rail vehicles: the coupler type (`knuckle`, `buffers-chain`, `link-pin` ...). */
  readonly coupler?: string;
  /** The skins (liveries, material variants) the asset carries, by name. */
  readonly skins?: readonly string[];
  /** Search words, lower case. */
  readonly tags?: readonly string[];
  /** The physical spec file in the asset's folder (a rail vehicle's `margo-rail-spec`, a ship's `margo-ship-spec`), joined to the folder. */
  readonly spec?: string;
  /** Where the asset came from and its licence; absent for an asset built for Margo. */
  readonly source?: AssetSource;
  /** The seeds and presets the imperfection pass reads (wear, grime, patched panels); never baked results. */
  readonly imperfection?: AssetImperfection;
  /** The last passing certification (`tools/asset-gate.mjs --certify`): the engine commit and date it passed on. */
  readonly certification?: { readonly result: 'pass'; readonly engine: string; readonly date: string };
}
/** An imported asset's origin. `licence` is an SPDX id the library accepts ({@link ASSET_LICENCES}). */
export interface AssetSource {
  readonly title: string;
  readonly author: string;
  readonly url: string;
  readonly licence: string;
}
/** The imperfection pass's inputs: a seed (so no two instances match) and the wear preset. */
export interface AssetImperfection {
  /** An unsigned 32-bit seed; the add-on defaults it to a hash of the asset id. */
  readonly seed: number;
  /** How it was kept ({@link MAINTENANCE_PRESETS}). */
  readonly maintenance: string;
  /** Years in service at the time shown. */
  readonly serviceYears?: number;
}
/** The kinds that are rail vehicles: they need `gauge`, `coupler` and a rail `spec`. */
export const RAIL_KINDS: readonly string[] = Object.freeze([
  'locomotive',
  'tender',
  'railcar',
  'tram',
  'coach',
  'sleeper',
  'dining',
  'baggage',
  'mail',
  'caboose',
  'boxcar',
  'hopper',
  'gondola',
  'flatcar',
  'tank-car',
  'stock-car',
]);
/** The maintenance presets an imperfection block may name, from neglected to museum-kept. */
export const MAINTENANCE_PRESETS: readonly string[] = Object.freeze(['derelict', 'poor', 'fair', 'good', 'museum']);
/**
 * The licences an imported asset may carry (SPDX ids): public domain dedications and attribution-only licences, the
 * terms the library can meet by a THIRD-PARTY-NOTICES entry. Share-alike and non-commercial terms are refused.
 */
export const ASSET_LICENCES: readonly string[] = Object.freeze(['CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0']);

/** One declared exception to the library asset rule (`@margoengine/gltf/asset` `assetRuleFindings`). */
export interface AssetRuleException {
  readonly code: string;
  readonly node?: string;
  readonly what?: string;
  readonly gap: string;
}

/**
 * Checks an asset manifest and joins its paths to `folder` (a URL or path of the asset's folder, with or without the
 * closing slash).
 * @throws TypeError when `data` is not a manifest; RangeError for a missing id or parts, or a part or data path that is
 * not a plain file name or relative path inside the folder. The message names the asset.
 */
export function parseAssetManifest(data: unknown, folder = ''): AssetManifest {
  const d = data as {
    format?: unknown;
    version?: unknown;
    id?: unknown;
    parts?: unknown;
    data?: unknown;
    exceptions?: unknown;
    meta?: unknown;
    variants?: unknown;
  };
  if (typeof d !== 'object' || d === null || d.format !== 'margo-asset' || d.version !== 1)
    throw new TypeError(
      `An asset manifest is { format: 'margo-asset', version: 1, id, parts, data? }; write ${ASSET_MANIFEST} in the asset's folder.`,
    );
  const id = d.id;
  if (typeof id !== 'string' || !id) throw new RangeError(`The asset manifest in ${folder || 'its folder'} has no id.`);
  if (!Array.isArray(d.parts) || !d.parts.length)
    throw new RangeError(`Asset ${id} lists no parts; name each file to load in parts.`);
  const inside = (path: unknown, what: string) => {
    if (typeof path !== 'string' || !SAFE.test(path) || path.split('/').some((p) => p === '..' || p === '.'))
      throw new RangeError(`Asset ${id} has ${what} ${String(path)}; use a path inside the asset's folder.`);
    return joinRoot(folder, path);
  };
  return Object.freeze({
    id,
    parts: Object.freeze(d.parts.map((p) => inside(p, 'part'))),
    ...(d.data === undefined ? {} : { data: inside(d.data, 'data') }),
    ...(d.exceptions === undefined ? {} : { exceptions: Object.freeze(exceptionsOf(id, d.exceptions)) }),
    ...(d.meta === undefined ? {} : { meta: metaOf(id, d.meta, (p) => inside(p, 'spec')) }),
    ...(d.variants === undefined ? {} : { variants: variantsOf(id, d.variants) }),
  });
}

function metaOf(id: string, data: unknown, inside: (path: unknown) => string): AssetMetadata {
  const m = data as Record<string, unknown>;
  const bad = (field: string, want: string): never => {
    throw new RangeError(`Asset ${id}: meta.${field} ${JSON.stringify(m?.[field])} is not ${want}.`);
  };
  if (typeof m !== 'object' || m === null || Array.isArray(m))
    throw new RangeError(`Asset ${id}: meta must be an object.`);
  const known = [
    'kind',
    'class',
    'power',
    'era',
    'region',
    'owner',
    'hull',
    'gauge',
    'coupler',
    'skins',
    'tags',
    'spec',
    'source',
    'imperfection',
    'certification',
  ];
  for (const key of Object.keys(m))
    if (!known.includes(key))
      throw new RangeError(`Asset ${id}: meta.${key} is not a metadata field (${known.join(', ')}).`);
  const text = (v: unknown) => typeof v === 'string' && v.trim() !== '' && v === v.trim();
  const year = (v: unknown) => Number.isInteger(v) && (v as number) >= 1000 && (v as number) <= 3000;
  if (!text(m.kind) || m.kind !== (m.kind as string).toLowerCase()) bad('kind', 'a lower-case word');
  for (const f of ['class', 'power', 'region', 'owner', 'hull', 'coupler'])
    if (m[f] !== undefined && !text(m[f])) bad(f, 'a non-empty string');
  const era = m.era;
  if (
    era !== undefined &&
    !year(era) &&
    !(Array.isArray(era) && era.length === 2 && era.every(year) && era[0] <= era[1])
  )
    bad('era', 'a year or [from, to] years');
  if (
    m.gauge !== undefined &&
    !text(m.gauge) &&
    !(typeof m.gauge === 'number' && m.gauge > 0 && Number.isFinite(m.gauge))
  )
    bad('gauge', 'a named gauge or metres above 0');
  for (const f of ['skins', 'tags']) {
    const list = m[f];
    if (list !== undefined && !(Array.isArray(list) && list.every(text) && new Set(list).size === list.length))
      bad(f, 'a list of distinct names');
  }
  if (Array.isArray(m.tags) && m.tags.some((t: string) => t !== t.toLowerCase())) bad('tags', 'lower case');
  const rail = RAIL_KINDS.includes(m.kind as string);
  if (rail)
    for (const f of ['gauge', 'coupler', 'spec'])
      if (m[f] === undefined) bad(f, `given: a rail vehicle (${m.kind as string}) needs its gauge, coupler and spec`);
  if (SHIP_KINDS.includes(m.kind as string) && m.spec === undefined)
    bad('spec', `given: a ship (${m.kind as string}) needs her margo-ship-spec`);
  const source = m.source as Record<string, unknown> | undefined;
  if (source !== undefined) {
    if (
      typeof source !== 'object' ||
      source === null ||
      !['title', 'author', 'url', 'licence'].every((f) => text(source[f]))
    )
      bad('source', 'a { title, author, url, licence }');
    if (!ASSET_LICENCES.includes(source.licence as string))
      bad('source', `under a licence the library accepts (${ASSET_LICENCES.join(', ')})`);
  }
  const imp = m.imperfection as Record<string, unknown> | undefined;
  if (imp !== undefined) {
    if (typeof imp !== 'object' || imp === null) bad('imperfection', 'an object');
    for (const key of Object.keys(imp))
      if (!['seed', 'maintenance', 'serviceYears'].includes(key))
        bad('imperfection', 'only { seed, maintenance, serviceYears }');
    if (!Number.isInteger(imp.seed) || (imp.seed as number) < 0 || (imp.seed as number) > 0xffffffff)
      bad('imperfection', 'given a 32-bit unsigned seed');
    if (!MAINTENANCE_PRESETS.includes(imp.maintenance as string))
      bad('imperfection', `given a maintenance preset (${MAINTENANCE_PRESETS.join(', ')})`);
    if (
      imp.serviceYears !== undefined &&
      !(typeof imp.serviceYears === 'number' && imp.serviceYears >= 0 && Number.isFinite(imp.serviceYears))
    )
      bad('imperfection', 'given serviceYears of 0 or more');
  }
  const cert = m.certification as Record<string, unknown> | undefined;
  if (
    cert !== undefined &&
    !(
      cert?.result === 'pass' &&
      typeof cert.engine === 'string' &&
      /^[0-9a-f]{7,40}$/.test(cert.engine) &&
      text(cert.date)
    )
  )
    bad(
      'certification',
      "a { result: 'pass', engine: <commit>, date } record (written by tools/asset-gate.mjs --certify)",
    );
  const freeze = (v: unknown) =>
    Array.isArray(v) ? Object.freeze([...v]) : v && typeof v === 'object' ? Object.freeze({ ...v }) : v;
  const out: Record<string, unknown> = {};
  for (const key of known) if (m[key] !== undefined) out[key] = key === 'spec' ? inside(m.spec) : freeze(m[key]);
  return Object.freeze(out) as unknown as AssetMetadata;
}

function variantsOf(id: string, data: unknown): Readonly<Record<string, AssetVariantSelection>> {
  const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!plain(data) || !Object.keys(data).length)
    throw new RangeError(`Asset ${id}: variants must be an object of named selections.`);
  const out: Record<string, AssetVariantSelection> = {};
  for (const [name, selection] of Object.entries(data)) {
    if (!name.trim() || name !== name.trim()) throw new RangeError(`Asset ${id}: variant name ${JSON.stringify(name)} must be trimmed text.`);
    if (!plain(selection) || !Object.keys(selection).length)
      throw new RangeError(`Asset ${id}: variants.${name} must be an object of slot choices and parameter values.`);
    for (const [key, value] of Object.entries(selection))
      if (key === 'preset' ? typeof value !== 'string' || !value.trim() : !(typeof value === 'string' ? value.trim() : Number.isFinite(value)))
        throw new RangeError(
          `Asset ${id}: variants.${name}.${key} ${JSON.stringify(value)} must be ${key === 'preset' ? 'a preset name' : 'a choice name or a finite number of metres'}.`,
        );
    out[name] = Object.freeze({ ...(selection as Record<string, string | number>) });
  }
  return Object.freeze(out);
}

function exceptionsOf(id: string, list: unknown): AssetRuleException[] {
  const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  if (!Array.isArray(list))
    throw new RangeError(`Asset ${id} has exceptions that are not a list; give { code, node or what, gap } for each.`);
  return list.map((e: { code?: unknown; node?: unknown; what?: unknown; gap?: unknown }, i) => {
    const bad = (field: unknown) => field !== undefined && !text(field);
    if (!text(e?.code) || !text(e?.gap) || (!text(e?.node) && !text(e?.what)) || bad(e?.node) || bad(e?.what))
      throw new RangeError(
        `Asset ${id}: exception ${i} needs a code, a node or a what, and the gap row that tracks its fix.`,
      );
    return Object.freeze({
      code: e.code as string,
      ...(e.node === undefined ? {} : { node: e.node as string }),
      ...(e.what === undefined ? {} : { what: e.what as string }),
      gap: e.gap as string,
    });
  });
}

/**
 * Fetches and checks the manifest of the asset in `folder` (a URL): `<folder>/asset.json`. The request aborts with
 * `signal`.
 * @throws RangeError when the request fails (the message names the URL and status, so a film that names an asset the
 * library does not hold fails at once); a bad manifest throws as {@link parseAssetManifest}.
 */
export async function fetchAssetManifest(
  folder: string,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<AssetManifest> {
  const get = options.fetch ?? fetch;
  const url = joinRoot(folder, ASSET_MANIFEST);
  const response = await get(url, { signal: options.signal });
  if (!response.ok)
    throw new RangeError(
      `Could not load the asset manifest ${url} (status ${response.status}); export the asset to its own folder with an ${ASSET_MANIFEST}.`,
    );
  return parseAssetManifest(await response.json(), folder);
}

/** An asset {@link loadLibraryAsset} loaded: its parts' models in the manifest's order and its data JSON. */
export interface LoadedLibraryAsset<M> {
  readonly id: string;
  /** The manifest's library metadata, when it has some. */
  readonly meta?: AssetMetadata;
  readonly models: readonly M[];
  /** The lane's data JSON, or undefined when the manifest names none. */
  readonly data: unknown;
  /** The manifest's declared exceptions to the asset rule, each matched by a finding of a loaded part. */
  readonly exceptions: readonly AssetRuleException[];
}

/**
 * Loads the asset in `folder` (a URL, or its manifest as {@link parseAssetManifest} read it) by its manifest: every part through `load` (the format's own loader, picked by the
 * caller: a `.margo` through `@margoengine/blender` `loadMargo`, a glTF through `@margoengine/gltf/pbr` `loadGLTF`), all
 * together, and the data JSON the manifest names. The requests abort with `signal`. Each loaded part is then held to the
 * library asset rule (FORMAT.md of @margoengine/blender, "Library assets"; `@margoengine/gltf/asset`
 * `assetRuleFindings`) on its glTF document, `model.asset.doc` as `loadGLTF` and `loadMargo` return it.
 * @throws RangeError for a folder without a manifest or a data file that does not answer (naming the URL); a bad
 * manifest throws as {@link parseAssetManifest}; a part fails as its loader does. A part whose document cannot be read
 * throws a RangeError coded `asset-rule-unchecked`; findings no declared exception covers, or a declared exception no
 * finding matches, throw a RangeError coded `asset-rule` listing them.
 * @example
 * const hydro = await loadLibraryAsset('/asset-library/rail/machines/c14-hydro-chain/', (url, o) => loadMargo(engine, url, o));
 * console.log(hydro.models.length); // its three parts
 */
export async function loadLibraryAsset<M>(
  folder: string | AssetManifest,
  load: (url: string, options: { signal?: AbortSignal }) => Promise<M>,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<LoadedLibraryAsset<M>> {
  if (typeof load !== 'function')
    throw new TypeError('loadLibraryAsset needs a loader of one part: (url, { signal }) => model');
  const get = options.fetch ?? fetch;
  const manifest = typeof folder === 'string' ? await fetchAssetManifest(folder, options) : folder;
  const [models, data] = await Promise.all([
    Promise.all(manifest.parts.map((url) => load(url, { signal: options.signal }))),
    manifest.data === undefined
      ? undefined
      : get(manifest.data, { signal: options.signal }).then((r) => {
          if (!r.ok)
            throw new RangeError(
              `Asset ${manifest.id}: its data ${manifest.data} answered ${r.status}; export it again.`,
            );
          return r.json() as Promise<unknown>;
        }),
  ]);
  const { assetRuleFindings } = await import('@margoengine/gltf/asset');
  const declared = manifest.exceptions ?? [],
    used = new Set<AssetRuleException>(),
    problems: string[] = [];
  for (const [i, model] of models.entries()) {
    const doc = (model as { asset?: { doc?: unknown } } | null)?.asset?.doc;
    if (typeof doc !== 'object' || doc === null)
      throw Object.assign(
        new RangeError(
          `Asset ${manifest.id}: part ${manifest.parts[i]} has no glTF document (model.asset.doc) to check against the asset rule; load it with loadGLTF or loadMargo.`,
        ),
        { code: 'asset-rule-unchecked' },
      );
    for (const finding of assetRuleFindings(doc as Parameters<typeof assetRuleFindings>[0])) {
      const excused = declared.find(
        (e) =>
          e.code === finding.code &&
          (e.node ?? finding.node) === finding.node &&
          (e.what ?? finding.what) === finding.what,
      );
      if (excused) used.add(excused);
      else problems.push(`${manifest.parts[i]}: ${finding.message} (${finding.code})`);
    }
  }
  for (const e of declared)
    if (!used.has(e))
      problems.push(`the declared exception ${e.code} on ${e.node ?? e.what} (${e.gap}) matches nothing; remove it`);
  if (problems.length)
    throw Object.assign(
      new RangeError(
        `Asset ${manifest.id} breaks the library asset rule (FORMAT.md of @margoengine/blender, "Library assets"):\n${problems.join('\n')}`,
      ),
      { code: 'asset-rule' },
    );
  return Object.freeze({
    id: manifest.id,
    ...(manifest.meta ? { meta: manifest.meta } : {}),
    models,
    data,
    exceptions: Object.freeze([...declared]),
  });
}

/** The assets of a subject and/or kind and/or type, in index order. */
export function findAssets(
  library: Library,
  match: { subject?: string; kind?: string; type?: AssetType } = {},
): LibraryAsset[] {
  return library.assets.filter(
    (a) =>
      (match.subject === undefined || a.subject === match.subject) &&
      (match.kind === undefined || a.kind === match.kind) &&
      (match.type === undefined || a.type === match.type),
  );
}

export { libraryMesh, type LibraryMeshOptions, type LibraryMeshPart } from './library-mesh.js';
export {
  libraryParts,
  type LibraryGeometry,
  type LibraryPartsOptions,
  type LibraryTexturedPart,
} from './library-parts.js';
export {
  resolveFleet,
  SHIP_KINDS,
  type FleetEntry,
  type FleetQuery,
  type FleetShip,
  type ShipQuery,
} from './fleet.js';
export {
  loadFleet,
  loadShip,
  type LoadedFleet,
  type LoadedShip,
  type LoadFleetOptions,
  type LoadShipOptions,
  type ShipPartModel,
} from './ship.js';
