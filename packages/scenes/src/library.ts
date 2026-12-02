// The asset library as data: an index of the models, textures and skies a film loads by id from a folder or a URL the
// app serves (the files themselves are never in the repository; each library folder has a LABEL.md saying where every
// item came from). The index is `library.json` at the library root, written by `tools/library-index.mjs` from the
// folders (`<subject>/<kind>/<id>/<id>_2k.gltf`, `<subject>/hdri/<id>_2k.hdr`, and any asset folder holding an
// `asset.json` manifest: the one layout every lane exports to, an asset's parts and data in its own folder). This
// module reads and checks both, so a
// scene asks for an asset by id and the page loads the file with the package that owns the format (`@margoengine/gltf`
// for models, `@margoengine/environment` for skies). With no library a scene draws its procedural pieces and fetches nothing.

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
      throw new RangeError(`Library asset ${id} has parts that do not start with its file; list every part, file first.`);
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
}

/**
 * Checks an asset manifest and joins its paths to `folder` (a URL or path of the asset's folder, with or without the
 * closing slash).
 * @throws TypeError when `data` is not a manifest; RangeError for a missing id or parts, or a part or data path that is
 * not a plain file name or relative path inside the folder. The message names the asset.
 */
export function parseAssetManifest(data: unknown, folder = ''): AssetManifest {
  const d = data as { format?: unknown; version?: unknown; id?: unknown; parts?: unknown; data?: unknown };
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
  readonly models: readonly M[];
  /** The lane's data JSON, or undefined when the manifest names none. */
  readonly data: unknown;
}

/**
 * Loads the asset in `folder` (a URL) by its manifest: every part through `load` (the format's own loader, picked by the
 * caller: a `.margo` through `@margoengine/blender` `loadMargo`, a glTF through `@margoengine/gltf/pbr` `loadGLTF`), all
 * together, and the data JSON the manifest names. The requests abort with `signal`.
 * @throws RangeError for a folder without a manifest or a data file that does not answer (naming the URL); a bad
 * manifest throws as {@link parseAssetManifest}; a part fails as its loader does.
 * @example
 * const hydro = await loadLibraryAsset('/asset-library/rail/machines/c14-hydro-chain/', (url, o) => loadMargo(engine, url, o));
 * console.log(hydro.models.length); // its three parts
 */
export async function loadLibraryAsset<M>(
  folder: string,
  load: (url: string, options: { signal?: AbortSignal }) => Promise<M>,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<LoadedLibraryAsset<M>> {
  if (typeof load !== 'function') throw new TypeError('loadLibraryAsset needs a loader of one part: (url, { signal }) => model');
  const get = options.fetch ?? fetch;
  const manifest = await fetchAssetManifest(folder, options);
  const [models, data] = await Promise.all([
    Promise.all(manifest.parts.map((url) => load(url, { signal: options.signal }))),
    manifest.data === undefined
      ? undefined
      : get(manifest.data, { signal: options.signal }).then((r) => {
          if (!r.ok)
            throw new RangeError(`Asset ${manifest.id}: its data ${manifest.data} answered ${r.status}; export it again.`);
          return r.json() as Promise<unknown>;
        }),
  ]);
  return Object.freeze({ id: manifest.id, models, data });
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
