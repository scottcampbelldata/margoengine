import { margoError } from '../../shared/errors.js';
import { MAX_IMAGE_PIXELS } from './image-limit.js';
import { supportedVersion } from './version.js';
import { parseJSON as parseSafeJSON } from '../../shared/json.js';
import { assetURL, checkRedirect } from '../../shared/asset-url.js';
import { readResponse } from '../../shared/loading.js';
import type { meshoptDecodeGltfBuffer } from '@margoengine/decoders/meshopt';
import type { DracoDecodeOptions, KTX2Decoder, TranscodedKTX2Result } from '@margoengine/decoders';
import { checkCount, countLimit } from '../../shared/limits.js';
import { partLimit, PART_VERTICES, PRIMITIVE_VERTICES } from './parts.js';
import type { PBRInstances } from './pbr-instancing.js';
import type { Engine } from '@margoengine/core/extension';
import type { Splats } from '@margoengine/splats';
import type { ExtendedPlan } from './shader.js';
import type {
  GLTFDocument,
  GLTFTexture,
  GLTFInstancing,
  GLTFExtensions,
  GLTFPrimitive,
  GLTFTextureInfo,
  GLTFMaterial,
} from '../../shared/gltf.js';
import { GLB_BIN, checkBinChunk, glbChunks, isGLB } from '../../shared/glb.js';
import { COMPONENT_BYTES, readComponent } from '../../shared/accessor.js';
export type { GLTFDocument } from '../../shared/gltf.js';
import { withMaterials } from './default-materials.js';
import { hasSplats } from './splat-state.js';
import { hasDraco } from './draco-state.js';
import { decodeWithoutBrowser } from './node-image-decode.js';
/** Retained mip bytes let compressed textures upload again after device restoration. */
export interface KTX2Image {
  readonly ktx2: TranscodedKTX2Result;
  readonly width: number;
  readonly height: number;
  close(): void;
}
/**
 * A texture that streams its mip levels (`textures` of @margoengine/gltf/progressive): its GPU texture replaces itself
 * as levels arrive and leave, so a model asks for the current view and rebinds through `users`.
 */
export interface GLTFStreamedImage {
  readonly streamed: true;
  readonly width: number;
  readonly height: number;
  /** The models drawing it; each is told when the texture is replaced. */
  readonly users: Set<{ rebindStreamed(image: GLTFStreamedImage): void }>;
  /** The current view on `device` in the colour space a map slot reads, or undefined while no texture lives there. */
  view(device: GPUDevice, srgb: boolean): GPUTextureView | undefined;
  /** Actual resident view size, when a stream rebases level zero while keeping its authored width/height. */
  viewSize?(): { width: number; height: number; levels: number } | undefined;
  close(): void;
}
/**
 * A decoded glTF image: a bitmap, retained RGBA8 pixels, a transcoded/compressed image or a streamed image.
 */
export type GLTFImage = ImageBitmap | GLTFPixelImage | KTX2Image | GLTFCompressedImage | GLTFStreamedImage | undefined;
/** Retained RGBA8 rows, top row first, with straight alpha and no embedded colour-space conversion. */
export interface GLTFPixelImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}
export interface GLTFImageOptions {
  signal?: AbortSignal;
  device?: GPUDevice;
  ktx2?: {
    transcode(
      data: Uint8Array,
      options?: { signal?: AbortSignal },
    ): Promise<GLTFCompressedImage | TranscodedKTX2Result>;
  };
}
/** A caller's Draco hook, with the metadata it may omit (vertex count, attribute widths, indices) filled in. */
export function adaptDraco(hook: NonNullable<GLTFDecoderHooks['draco']>): NonNullable<GLTFDecoderHooks['draco']> {
  return {
    decode: async (data: Uint8Array, options: GLTFDracoDecodeOptions) => {
      const result = await hook.decode(data, options),
        vertexCount = result.vertexCount ?? (result.positions?.length as number) / 3;
      const attributes =
        result.attributes &&
        Object.fromEntries(
          Object.entries(result.attributes).map(([name, value]) => {
            const attribute = value as { array: ArrayLike<number>; itemSize?: number; componentType?: number };
            return [
              name,
              {
                ...attribute,
                itemSize: attribute.itemSize ?? attribute.array.length / vertexCount,
                componentType: attribute.componentType ?? options.componentTypes[name],
              },
            ];
          }),
        );
      return {
        ...result,
        vertexCount,
        attributes,
        indices:
          result.indices ??
          (Number.isSafeInteger(vertexCount) && vertexCount >= 3 && vertexCount <= PRIMITIVE_VERTICES
            ? Uint32Array.from({ length: vertexCount }, (_, i) => i)
            : undefined),
      };
    },
  };
}
/** Async codecs stay on the owning thread; meshopt is synchronous and can be packed in a parser worker. */
export const asyncGeometry = (doc: GLTFDocument): boolean =>
  !!doc.meshes?.some((mesh) => mesh?.primitives?.some((p) => p?.extensions?.KHR_draco_mesh_compression)) ||
  hasSplats(doc);
export const asyncCompression = (doc: GLTFDocument): boolean =>
  asyncGeometry(doc) ||
  !!doc.textures?.some((texture) => texture?.extensions?.KHR_texture_basisu) ||
  !!doc.images?.some((image) => image?.mimeType === 'image/ktx2');
/**
 * Default `maxDownloadBytes`: 512 MiB, so a 10M-triangle scan (about 300 MB raw) loads with no options; decoded data may
 * use 4x (2 GiB), which a 40 MB Draco scan needs (about 800 MB decoded).
 */
export const assetLimit = 512 * 1024 * 1024;
/** A byte budget derived from `maxDownloadBytes` was exceeded: the error names the option to raise. */
export const overBudget = (message: string, bytes: number): RangeError =>
  new RangeError(`${message} (${bytes} bytes; raise the maxDownloadBytes option)`);
const LFS_POINTER = 'version https://git-lfs';
/**
 * Throws a coded error when `bytes` are a Git LFS pointer file (a small text stub committed in place of the asset when
 * the repository was cloned without LFS), which would otherwise fail later as invalid JSON or a truncated buffer.
 */
export function rejectLFSPointer(bytes: Uint8Array, name: string): void {
  if (bytes.length < LFS_POINTER.length) return;
  for (let i = 0; i < LFS_POINTER.length; i++) if (bytes[i] !== LFS_POINTER.charCodeAt(i)) return;
  throw margoError(
    'failed',
    `${name} is a Git LFS pointer file, not the asset; run git lfs pull and serve the real file; see https://margoengine.com/errors#git-lfs`,
  );
}
/** Validates a `maxDownloadBytes` option (default assetLimit). */
export function downloadLimit(bytes: number = assetLimit): number {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError('maxDownloadBytes must be a positive integer');
  return bytes;
}
/** A transcoded texture, such as a KTX2Decoder result: every mip level, in a format the device has enabled. */
export interface GLTFCompressedImage {
  width: number;
  height: number;
  format: GPUTextureFormat;
  mipmaps: readonly { data: Uint8Array; width: number; height: number }[];
  /** Optional format-specific uploader, retaining all mip bytes for restoration and other devices. */
  upload?(device: GPUDevice, srgb: boolean): GPUTexture;
  gpuFormat?(device: GPUDevice, srgb: boolean): GPUTextureFormat;
}
/** A decoded glTF image slot; undefined when a KTX2 image was skipped because no ktx2 decoder was passed. */

/** Where a streamed KTX2 image is: a URL (with `offset` and `length` when it sits inside a larger file), or its bytes. */
export type GLTFStreamSource = { url: string; offset?: number; length?: number } | { bytes: Uint8Array };
/** Opens one KTX2 image as a stream, resolving once its smallest levels are on the GPU. */
export interface GLTFTextureOpener {
  open(source: GLTFStreamSource, index: number): Promise<GLTFStreamedImage>;
}
/** Optional decoders. Structurally matches @margoengine/decoders (DracoDecoder, MeshoptDecoder, KTX2Decoder) without importing it. */
export interface GLTFDecoderHooks {
  /** MSFT_texture_dds reader from @margoengine/gltf/dds. */
  dds?: { decode(data: Uint8Array, options?: { signal?: AbortSignal }): GLTFCompressedImage };
  draco?: {
    decode(data: Uint8Array, options: GLTFDracoDecodeOptions): Promise<GLTFDracoGeometry>;
  };
  meshopt?: {
    decodeGltfBuffer(
      target: Uint8Array,
      count: number,
      stride: number,
      source: Uint8Array,
      mode: string,
      filter?: string,
    ): void;
  };
  ktx2?: { transcode(data: Uint8Array, options?: { signal?: AbortSignal }): Promise<GLTFCompressedImage> };
  /**
   * Where the built-in Draco and KTX2 decoders come from when `draco` or `ktx2` is not given. `loadGLTF` and
   * `parseGLTFAsync` of the package root set `() => import('@margoengine/decoders')`; nothing else names that module,
   * so a bundler that only reads @margoengine/gltf/pbr-model copies no Wasm file.
   */
  decoderModule?: () => Promise<typeof import('@margoengine/decoders')>;
  /** Streams KTX2 images instead of decoding them whole; `loadGLTFProgressive` sets it from its `textures` option. */
  textureStream?: GLTFTextureOpener;
  /** EXT_mesh_gpu_instancing: `instancing` from @margoengine/gltf/pbr-instancing. */
  instancing?: { read(asset: GLTFAsset, extension: GLTFInstancing): PBRInstances | undefined };
  /**
   * The physical material shader (`extendedMaterials` from @margoengine/gltf/extended-materials): clearcoat, sheen,
   * transmission, volume, IOR, specular, dispersion, iridescence, anisotropy, diffuse transmission and diffuse roughness. `loadGLTF` and
   * `parseGLTFAsync` import it on their own when a file uses one of those extensions; `false` keeps the base shader
   * (the extensions are then ignored, as glTF allows). Synchronous `parseGLTF` uses it only when passed.
   */
  materials?: GLTFExtendedMaterials | false;
  /**
   * KHR_gaussian_splatting (`gaussianSplats` from @margoengine/gltf/splats): `loadGLTF` and `parseGLTFAsync` import it
   * on their own when a file holds splats, and the clouds go to @margoengine/splats as `model.splats`. `false` keeps the
   * point cloud fallback the extension defines. Synchronous `parseGLTF` draws the fallback.
   */
  splats?: GLTFSplatReader | false;
  /**
   * Wide points and lines (`wideStrokes`, an internal entry of gltf/pbr): `loadGLTF` and `parseGLTFAsync` import it on
   * their own when a POINTS or LINES primitive asks for a width (its `extras` `pointSize` or `lineWidth`, or a
   * `BENTLEY_materials_point_style` or `BENTLEY_materials_line_style` material), and draw those primitives with
   * @margoengine/points and @margoengine/lines. `false` draws every point and line 1 px wide. Synchronous `parseGLTF`
   * draws them 1 px wide.
   */
  strokes?: GLTFStrokeReader | false;
  /**
   * Screen-space transmission (`screenTransmission` from @margoengine/gltf/transmission): `loadGLTF` and
   * `parseGLTFAsync` import it on their own when a material declares KHR_materials_transmission, so glass refracts and
   * blurs the scene behind it; `false` keeps the tinted blend. Synchronous `parseGLTF` uses it only when passed.
   */
  transmission?: GLTFTransmissionPass | false;
}
/** What gltf/pbr needs to refract the scene through a model (`screenTransmission` from @margoengine/gltf/transmission implements it). */
export interface GLTFTransmissionPass {
  /** Draws `model`'s transmissive primitives from a scene copy in the scene whose frame graph is `graph`. Returns a remover. */
  attach(
    model: import('./model.js').PBRModel,
    engine: Engine,
    graph: import('@margoengine/core/extension').FrameGraph,
  ): () => void;
}
/** One POINTS or LINES primitive that asks for a width, as gltf/pbr hands it to `GLTFStrokeReader.attach`. */
export interface GLTFStrokeItem {
  readonly width: import('./stroke-width.js').StrokeWidth;
  /** gltf/pbr's packed vertices, 20 floats each: position at 0, linear RGBA colour at 16. */
  readonly vertices: Float32Array;
  /** Point indices, or index pairs for lines (strips and loops decoded to pairs). */
  readonly indices: Uint32Array;
  /** Per-vertex `_WIDTH` multipliers, when the primitive has them. */
  readonly widths?: Float32Array;
  /** The primitive's extras, which hold a line's style (join, cap, dashes, draw state). */
  readonly extras?: unknown;
  readonly material: { readonly base: readonly number[]; readonly alphaMode?: unknown; readonly extensions?: object };
  /** The node mesh the drawing follows: its world matrix and visibility. */
  readonly node: import('@margoengine/core').Mesh;
}
/** What gltf/pbr needs to draw wide points and lines (`wideStrokes`, gltf/pbr's internal strokes entry, implements it). */
export interface GLTFStrokeReader {
  /** Draws `items` in `engine`'s current scene until the returned handle's `dispose`. */
  attach(engine: Engine, items: readonly GLTFStrokeItem[], signal?: AbortSignal): Promise<{ dispose(): void }>;
}
/** One Gaussian cloud of a file, attached to the engine; `bounds` holds min xyz, max xyz of its centres in world space. */
export interface GLTFSplatCloud {
  readonly cloud: Splats;
  readonly bounds: Float32Array;
}
/** What gltf/pbr needs to read Gaussian splats (`gaussianSplats` from @margoengine/gltf/splats implements it). */
export interface GLTFSplatReader {
  /** Reads `primitives`, each placed by its column-major world `matrix`, and attaches their clouds to `engine`. */
  attach(
    engine: Engine,
    asset: GLTFAsset,
    primitives: readonly { primitive: GLTFPrimitive; matrix: Float32Array }[],
    signal?: AbortSignal,
  ): Promise<GLTFSplatCloud[]>;
}
/** Structural decoder boundary; supplied hooks may omit metadata derived from accessor declarations. */
export interface GLTFDracoDecodeOptions extends DracoDecodeOptions {
  attributeIds: Record<string, number>;
  componentTypes: Record<string, number>;
}
export interface GLTFDracoGeometry {
  vertexCount?: number;
  positions?: ArrayLike<number>;
  normals?: ArrayLike<number>;
  uvs?: ArrayLike<number>;
  colors?: ArrayLike<number>;
  indices?: ArrayLike<number>;
  attributes?: Record<string, { array: ArrayLike<number>; itemSize?: number; componentType?: number }>;
}
/** What gltf/pbr needs to shade extended materials (`extendedMaterials` from @margoengine/gltf/extended-materials implements it). */
export interface GLTFExtendedMaterials {
  /** Additional required extensions implemented by this optional material reader. Defaults to none. */
  readonly extensions?: readonly string[];
  /** Converts an authored material before packing its factors and maps. Defaults to the original material. */
  convert?(material: GLTFMaterial): GLTFMaterial;
  /**
   * A glTF material's `extensions` read for its thin film, anisotropy, diffuse transmission and bump, or undefined when
   * none is in use (every factor 0): the features, map slots 13-20 (texture infos, then slot 21 for a diffuse roughness
   * texture) and 24 uniform floats (rows iri, aniso, dtr, bump, scatter, extinction).
   */
  parse(
    extensions: GLTFExtensions,
  ): { features: Omit<ExtendedPlan, 'slots'>; maps: (GLTFTextureInfo | undefined)[]; rows: number[] } | undefined;
  /** The binding plan for a material's map slots (`extendedPlan`). */
  plan(maps: readonly ({ index: number } | undefined)[], features: Omit<ExtendedPlan, 'slots'>): ExtendedPlan;
  /** The extended physical shader for a plan (`extendedShader`). */
  shader(plan: ExtendedPlan): string;
}
const supported = new Set([
  'KHR_mesh_quantization',
  'KHR_texture_transform',
  'KHR_materials_emissive_strength',
  'KHR_materials_unlit',
  'KHR_lights_punctual',
  'KHR_node_visibility',
  'KHR_materials_clearcoat',
  'KHR_materials_transmission',
  'KHR_materials_ior',
  'KHR_materials_dispersion',
  'KHR_materials_volume',
  'KHR_materials_sheen',
  'KHR_materials_specular',
  'KHR_materials_variants',
  'KHR_node_visibility',
  'EXT_texture_webp',
  'EXT_texture_avif',
  'EXT_mesh_gpu_instancing',
  // Retained until @margoengine/rigging/mtoon installs its authored material rendering.
  'VRMC_materials_mtoon',
  // Retained for the optional rigging/vrm-constraints controller.
  'VRMC_node_constraint',
  // Data until @margoengine/gltf/lights applies them.
  'EXT_lights_ies',
  'EXT_lights_image_based',
  // Data until @margoengine/gltf/physics builds them.
  'KHR_physics_rigid_bodies',
  // Audio metadata until the optional audio entry attaches it to a caller-owned listener.
  'KHR_audio_emitter',
  'MSFT_audio_emitter',
  // Data until @margoengine/gltf/interactivity runs them.
  'KHR_interactivity',
  'KHR_node_selectability',
  'KHR_node_hoverability',
  'KHR_implicit_shapes',
  // Data until @margoengine/gltf/metadata reads it; it never changes what is drawn.
  'KHR_xmp_json_ld',
  // Played by @margoengine/animation (Animation); gltf/pbr loads the channels as data.
  'KHR_animation_pointer',
]);
const hookFor: Record<string, keyof GLTFDecoderHooks> = {
  KHR_draco_mesh_compression: 'draco',
  EXT_meshopt_compression: 'meshopt',
  KHR_meshopt_compression: 'meshopt',
  KHR_texture_basisu: 'ktx2',
  MSFT_texture_dds: 'dds',
  KHR_materials_iridescence: 'materials',
  KHR_materials_anisotropy: 'materials',
  KHR_materials_diffuse_transmission: 'materials',
  KHR_materials_diffuse_roughness: 'materials',
  EXT_materials_bump: 'materials',
  KHR_materials_volume_scatter: 'materials',
  KHR_gaussian_splatting: 'splats',
  KHR_gaussian_splatting_compression_spz_2: 'splats',
};
// The built-in meshopt decoder is a dynamic import so a build that never loads a glTF does not bundle it.
let meshoptSync: typeof meshoptDecodeGltfBuffer | undefined;
const meshoptNames = ['EXT_meshopt_compression', 'KHR_meshopt_compression'];
const meshopt = <T>(def: {
  extensions?: { EXT_meshopt_compression?: T; KHR_meshopt_compression?: T };
}): T | undefined => {
  const extensions = def?.extensions;
  if (extensions?.EXT_meshopt_compression !== undefined && extensions?.KHR_meshopt_compression !== undefined)
    throw new TypeError('Invalid glTF meshopt extensions; use only EXT or KHR on each buffer or bufferView');
  return extensions?.EXT_meshopt_compression ?? extensions?.KHR_meshopt_compression;
};
export function integer(value: unknown, label: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new TypeError('Invalid glTF ' + label + '; re-export the file and check it with the glTF Validator');
  return value;
}
export function entry<T>(array: readonly T[] | undefined, id: unknown, label: string): T {
  const value = array?.[integer(id, label)];
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Missing glTF ' + label + '; re-export the file and check it with the glTF Validator');
  return value;
}
/** UTF-8 bytes as text; malformed UTF-8 throws TypeError('Invalid glTF JSON: not UTF-8'). */
function utf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new TypeError(
      'Invalid glTF JSON: not UTF-8; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  }
}
/**
 * glTF JSON text (or UTF-8 bytes) as a document. Malformed JSON throws TypeError('Invalid glTF JSON: ...'), not
 * SyntaxError, and nesting deeper than 256 levels is refused before parsing: structured clone (worker replies) and
 * recursive readers would overflow the stack on a document nested thousands deep. No real glTF comes close.
 */
export function parseJSON(source: string | Uint8Array): GLTFDocument {
  const text = typeof source === 'string' ? source : utf8(source);
  for (let i = 0, depth = 0, string = false; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (string) {
      if (c === 92)
        i++; // backslash: skip the escaped character
      else if (c === 34) string = false;
    } else if (c === 34) string = true;
    else if (c === 91 || c === 123) {
      if (++depth > 256)
        throw new TypeError(
          'Invalid glTF JSON: nested deeper than 256 levels; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
    } else if (c === 93 || c === 125) depth--;
  }
  try {
    return parseSafeJSON<GLTFDocument>(text);
  } catch (error) {
    throw error instanceof SyntaxError ? new TypeError('Invalid glTF JSON: ' + error.message) : error;
  }
}
const lists = ['buffers', 'bufferViews', 'accessors', 'meshes', 'nodes', 'scenes', 'materials', 'textures', 'images'];
lists.push('samplers', 'skins', 'animations', 'cameras');
const objects = (list: unknown): boolean =>
  list === undefined ||
  (Array.isArray(list) && list.every((v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v)));
/**
 * The trust-boundary check every load runs before reading a document: glTF 2.0, every top-level list an array of
 * objects (so later reads never meet null or a number), the nested lists loaders iterate (primitives and their morph
 * targets, animation samplers and channels) too, and the extension name lists arrays.
 */
export function checkDocument(doc: GLTFDocument): void {
  if (!doc || typeof doc !== 'object' || !supportedVersion(doc.asset)) throw new TypeError('Expected glTF 2.0');
  const record = doc as unknown as Record<string, unknown>;
  for (const key of lists)
    if (!objects(record[key]))
      throw new TypeError('Invalid glTF ' + key + '; re-export the file and check it with the glTF Validator');
  for (const mesh of doc.meshes ?? [])
    if (!objects(mesh.primitives) || !(mesh.primitives ?? []).every((p) => objects(p.targets)))
      throw new TypeError(
        'Invalid glTF primitives; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
  for (const animation of doc.animations ?? [])
    if (!objects(animation.samplers) || !objects(animation.channels))
      throw new TypeError(
        'Invalid glTF animation; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
  for (const key of ['extensionsRequired', 'extensionsUsed'])
    if (record[key] !== undefined && !Array.isArray(record[key]))
      throw new TypeError('Invalid glTF ' + key + '; re-export the file and check it with the glTF Validator');
}
export function container(
  input: string | object | ArrayBuffer | ArrayBufferView,
  limit = assetLimit,
): { doc: GLTFDocument; binary?: Uint8Array; sourceBytes: number } {
  if (typeof input === 'string') {
    // Every UTF-16 unit encodes to at least one byte: a long string fails before it is encoded.
    if (input.length > limit) throw overBudget('glTF JSON exceeds byte budget', limit);
    const sourceBytes = new TextEncoder().encode(input).byteLength;
    if (sourceBytes > limit) throw overBudget('glTF JSON exceeds byte budget', limit);
    return { doc: parseJSON(input), sourceBytes };
  }
  if (!(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input))
    return { doc: input as GLTFDocument, sourceBytes: 0 };
  const data =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  rejectLFSPointer(data, 'The glTF input');
  if (data.length >= 4 && !isGLB(data)) {
    // JSON bytes: the budget is checked before the text is decoded, so a huge input is not copied twice first.
    if (data.length > limit) throw overBudget('glTF JSON exceeds byte budget', limit);
    return { ...container(utf8(data), limit), sourceBytes: data.byteLength };
  }
  if (data.length > limit) throw overBudget('glTF exceeds download budget', limit);
  const chunks = glbChunks(data);
  return {
    doc: parseJSON(chunks[0].data),
    binary: chunks[1]?.type === GLB_BIN ? chunks[1].data : undefined,
    sourceBytes: data.byteLength,
  };
}
export function embedded(uri: string, limit = assetLimit): Uint8Array {
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/]*={0,2})$/.exec(uri);
  if (match && match[1].length > (limit * 4) / 3 + 4) throw overBudget('glTF exceeds download budget', limit);
  if (!match)
    throw new TypeError(
      'Invalid glTF data URI; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  let text: string;
  try {
    text = atob(match[1]); // throws on a bad length or misplaced padding the pattern lets through
  } catch {
    throw new TypeError(
      'Invalid glTF data URI; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  }
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}
export const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const meshoptExtension = 'EXT_meshopt_compression',
  dracoExtension = 'KHR_draco_mesh_compression',
  basisuExtension = 'KHR_texture_basisu';
/** Basis Universal replaces the ordinary PNG/JPEG source, including optional fallbacks. */
export function textureSource(def: GLTFTexture, dds = false): number {
  // The diagnostic names the extension that is malformed: a texture may carry KHR_texture_basisu or MSFT_texture_dds.
  const extensions = def.extensions,
    name =
      extensions?.[basisuExtension] !== undefined || !dds || extensions?.MSFT_texture_dds === undefined
        ? basisuExtension
        : 'MSFT_texture_dds',
    extension = extensions?.[name];
  if (extension !== undefined && (!extension || typeof extension !== 'object' || Array.isArray(extension)))
    throw new TypeError(
      `Invalid glTF ${name}; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator`,
    );
  return integer(extension === undefined ? def.source : extension.source, 'image source');
}
function accessorLayout(doc: GLTFDocument, id: unknown, type?: string) {
  const index = integer(id, 'accessor'),
    def = entry(doc.accessors, index, 'accessor');
  if (type && def.type !== type)
    throw new TypeError(
      'Invalid glTF accessor type; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  const size = typeof def.componentType === 'number' ? COMPONENT_BYTES[def.componentType] : undefined,
    width = typeof def.type === 'string' && Object.hasOwn(components, def.type) ? components[def.type] : undefined,
    count = integer(def.count, 'accessor count', 1);
  if (
    !size ||
    !width ||
    (def.normalized !== undefined && typeof def.normalized !== 'boolean') ||
    (def.normalized && [5125, 5126].includes(def.componentType))
  )
    throw new TypeError(
      `Unsupported glTF accessor ${index} (componentType ${def.componentType}, type ${def.type}${def.normalized ? ', normalized' : ''}); re-export the model without it, or convert the texture format`,
    );
  return { index, def, size, width, count };
}
const normalizers: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };
/**
 * A parsed glTF or GLB: its JSON document and binary buffers, with decoded accessor data cached under a byte budget.
 */
/** True when a node or scene carries a flat `margo:` custom property that {@link GLTFAsset.decode} resolves. */
function hasFlatMargoTags(doc: GLTFDocument): boolean {
  const flat = (extras: unknown) =>
    !!extras && typeof extras === 'object' && Object.keys(extras).some((key) => key.startsWith('margo:'));
  return [doc, ...(doc.nodes ?? []), ...(doc.scenes ?? [])].some((item) => flat(item?.extras));
}
export class GLTFAsset {
  readonly buffers: Uint8Array[];
  private readonly cache = new Map<number, Float32Array>();
  private readonly viewCache = new Map<number, Uint8Array>();
  /** Where `loadGLTF` read the file from, for files named relative to it; unset for a parsed document. */
  baseURL?: string;
  private decoded = 0;
  /** @internal Remaining retained decode budget, checked before decoder output allocation. */
  get remainingDecodedBytes(): number {
    return this.maxBytes * 4 - this.decoded;
  }
  /** @internal The triangle order of the `optimize` option, for primitives packed from here on. */
  reorder?: (indices: Uint32Array, positions: ArrayLike<number>, count: number) => Uint32Array;
  /** @internal Most vertices a packed part holds (the `maxPartVertices` option); larger primitives split into parts. */
  partVertices = PART_VERTICES;
  /** @internal Account for retained decoded data, including topology without an accessor. */
  reserveDecodedBytes(byteLength: number): void {
    integer(byteLength, 'decoded byte length');
    if (this.decoded + byteLength > this.maxBytes * 4)
      throw new RangeError('Decoded glTF exceeds byte budget; load a smaller model, or reduce its textures and meshes');
    this.decoded += byteLength;
  }
  constructor(
    readonly doc: GLTFDocument,
    buffers: Array<ArrayBuffer | ArrayBufferView>,
    binary?: Uint8Array,
    readonly hooks: GLTFDecoderHooks = {},
    readonly maxBytes: number = assetLimit,
    readonly maxNodes: number = 100_000,
  ) {
    downloadLimit(maxBytes);
    countLimit('maxNodes', maxNodes);
    checkDocument(doc);
    const missing = (doc.extensionsRequired ?? []).filter(
      (name: string) =>
        !supported.has(name) &&
        ![dracoExtension, meshoptExtension, 'KHR_meshopt_compression', basisuExtension].includes(name) &&
        !hooks[hookFor[name]] &&
        !(hooks.materials && hooks.materials.extensions?.includes(name)),
    );
    if (missing.length)
      throw margoError(
        'unsupported',
        'Required glTF extensions are unsupported: ' +
          missing
            .map((name: string) => (hookFor[name] ? name + ' (pass a ' + hookFor[name] + ' decoder)' : name))
            .join(', ') +
          '; pass the listed decoders or re-export the model without them',
      );
    checkCount('Too many glTF nodes', doc.nodes?.length ?? 0, maxNodes, 'maxNodes');
    let total = 0;
    this.buffers = (doc.buffers ?? []).map((def, i) => {
      if (!def || typeof def !== 'object' || Array.isArray(def))
        throw new TypeError(
          'Invalid glTF buffer; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      const length = integer(def.byteLength, 'buffer length', 1);
      const fallback = meshopt(def)?.fallback;
      if (fallback !== undefined && typeof fallback !== 'boolean')
        throw new TypeError(
          'Invalid glTF meshopt fallback; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      const input = buffers[i],
        placeholder = (!input || input.byteLength === 0) && !def.uri && (i !== 0 || !binary);
      if (fallback === true || (placeholder && meshoptNames.some((name) => doc.extensionsRequired?.includes(name)))) {
        const name = meshoptNames.find((name) => def.extensions?.[name] !== undefined);
        const views = (doc.bufferViews ?? []).filter((view) => view?.buffer === i);
        if (
          !views.length ||
          views.some((view) => !meshopt(view) || (name !== undefined && !view.extensions?.[name])) ||
          doc.bufferViews?.some((view) => meshopt(view)?.buffer === i)
        )
          throw new TypeError(
            'Invalid glTF meshopt fallback references; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
          );
        return new Uint8Array();
      }
      const data = input
        ? input instanceof ArrayBuffer
          ? new Uint8Array(input)
          : new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : def.uri
          ? embedded(def.uri, maxBytes)
          : i === 0
            ? binary
            : undefined;
      if (!data || length > data.length)
        throw new RangeError('Truncated glTF buffer; download the file again, it is incomplete');
      // loadAsset passes the BIN chunk in as buffer 0's input as well as `binary`.
      if (i === 0 && binary && (input === binary || data === binary)) checkBinChunk(binary.length, length);
      total += data.byteLength;
      if (total > maxBytes) throw overBudget('glTF buffers exceed byte budget', maxBytes);
      return data.subarray(0, length);
    });
  }
  view(id: unknown): Uint8Array {
    const index = integer(id, 'bufferView'),
      def = entry(this.doc.bufferViews, index, 'bufferView'),
      bufferId = integer(def.buffer, 'buffer reference'),
      buffer = this.buffers[bufferId];
    const offset = integer(def.byteOffset ?? 0, 'view offset'),
      length = integer(def.byteLength, 'view length', 1);
    const declaredLength = integer(entry(this.doc.buffers, bufferId, 'buffer').byteLength, 'buffer length', 1);
    if (length > declaredLength || offset > declaredLength - length)
      throw new RangeError(
        'Invalid glTF bufferView bounds; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    const extension = meshopt(def);
    if (extension !== undefined) {
      const cached = this.viewCache.get(index);
      if (cached) return cached;
      if (!extension || typeof extension !== 'object' || Array.isArray(extension))
        throw new TypeError(
          'Invalid glTF meshopt extension; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      const source = this.buffers[integer(extension.buffer, 'meshopt buffer reference')],
        sourceOffset = integer(extension.byteOffset ?? 0, 'meshopt offset'),
        sourceLength = integer(extension.byteLength, 'meshopt length', 1);
      const count = integer(extension.count, 'meshopt count', 1),
        stride = integer(extension.byteStride, 'meshopt stride', 1),
        mode = extension.mode,
        filter = extension.filter ?? 'NONE';
      if (!source || sourceLength > source.length || sourceOffset > source.length - sourceLength)
        throw new RangeError(
          'Invalid glTF meshopt source bounds; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      if (
        !Number.isSafeInteger(count * stride) ||
        count * stride !== length ||
        (def.byteStride !== undefined && def.byteStride !== stride)
      )
        throw new RangeError(
          'Invalid glTF meshopt decoded layout; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      if (
        mode === 'ATTRIBUTES'
          ? stride > 256 || stride % 4 !== 0
          : !['TRIANGLES', 'INDICES'].includes(mode) ||
            ![2, 4].includes(stride) ||
            (mode === 'TRIANGLES' && count % 3 !== 0)
      )
        throw new TypeError(
          'Invalid glTF meshopt mode/stride/count; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      if (
        !['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL', 'COLOR'].includes(filter) ||
        (filter !== 'NONE' && mode !== 'ATTRIBUTES') ||
        (['OCTAHEDRAL', 'COLOR'].includes(filter) && ![4, 8].includes(stride)) ||
        (filter === 'QUATERNION' && stride !== 8) ||
        (filter === 'EXPONENTIAL' && stride % 4 !== 0)
      )
        throw new TypeError(
          'Invalid glTF meshopt filter; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      if (this.decoded + length > this.maxBytes * 4)
        throw new RangeError(
          'Decoded glTF exceeds byte budget; load a smaller model, or reduce its textures and meshes',
        );
      const sourceBytes = source.subarray(sourceOffset, sourceOffset + sourceLength);
      let bytes: Uint8Array;
      if (this.hooks.meshopt) {
        bytes = new Uint8Array(length);
        this.hooks.meshopt.decodeGltfBuffer(bytes, count, stride, sourceBytes, mode, filter);
      } else {
        if (!meshoptSync)
          throw margoError(
            'state',
            'Meshopt geometry requires parseGLTFAsync or loadGLTF, or a meshopt decoder passed in decoders (or asset.decode() first)',
          );
        bytes = meshoptSync(sourceBytes, count, stride, mode, filter);
      }
      this.reserveDecodedBytes(bytes.byteLength);
      this.viewCache.set(index, bytes);
      return bytes;
    }
    if (!buffer || offset + length > buffer.length)
      throw new RangeError(
        'Invalid glTF bufferView bounds; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    return buffer.subarray(offset, offset + length);
  }
  /** Supply already normalized Draco data before constructing a PBR model. */
  setDecodedAccessor(id: unknown, values: Float32Array): void {
    const { index, width, count } = accessorLayout(this.doc, id);
    if (!(values instanceof Float32Array) || values.length !== count * width)
      throw new RangeError(
        'Mismatched decoded glTF accessor; the file holds invalid numbers, re-export it and check it with the glTF Validator',
      );
    if (values.some((value) => !Number.isFinite(value)))
      throw new RangeError(
        'Non-finite decoded glTF accessor; the file holds invalid numbers, re-export it and check it with the glTF Validator',
      );
    const cached = this.cache.get(index);
    if (cached) {
      if (cached !== values && cached.some((value, i) => value !== values[i]))
        throw new TypeError(
          'Conflicting decoded glTF accessor; the file holds invalid numbers, re-export it and check it with the glTF Validator',
        );
      return;
    }
    this.reserveDecodedBytes(values.byteLength);
    this.cache.set(index, values);
  }
  /** Loads the built-in meshopt decoder, only when a buffer view declares a meshopt extension and no `meshopt` hook is set. */
  async prepareMeshopt(): Promise<void> {
    if (meshoptSync || this.hooks.meshopt) return;
    if (
      this.doc.bufferViews?.some(
        (v) => v?.extensions?.EXT_meshopt_compression || v?.extensions?.KHR_meshopt_compression,
      )
    )
      meshoptSync = (await import('@margoengine/decoders/meshopt')).meshoptDecodeGltfBuffer;
  }
  async decode(signal?: AbortSignal): Promise<void> {
    await this.prepareMeshopt();
    // The Draco module (and its decoder) loads only for files that use KHR_draco_mesh_compression.
    if (hasDraco(this)) {
      const { decompressPrimitives } = await import('./compression.js');
      await decompressPrimitives(this, { signal, draco: this.hooks.draco && adaptDraco(this.hooks.draco) });
    }
    signal?.throwIfAborted();
    // Blender's glTF exporter writes an object's `margo:` custom properties as flat extras: they become colliders,
    // bodies and contact declarations on the decoded positions, before any model is built (film-contact-coverage.md).
    if (hasFlatMargoTags(this.doc)) {
      const { resolveMargoTags } = await import('./margo-tags.js');
      resolveMargoTags(
        this.doc,
        (mesh) =>
          this.doc.meshes?.[mesh]?.primitives.map((p) => ({
            vertices: this.accessor(p.attributes?.POSITION, 'VEC3'),
            stride: 3,
          })),
        signal,
      );
    }
  }
  /**
   * The accessor's values as floats (normalized integers scaled, sparse values applied), cached. A NaN or infinity
   * throws, unless `finite` is false: then the values come back as they are and are not cached, for a checker that
   * reports them (gltf/report).
   */
  accessor(id: unknown, type?: string, finite = true): Float32Array {
    const { index, def, size, width, count } = accessorLayout(this.doc, id, type);
    const cached = this.cache.get(index);
    if (cached) return cached;
    this.reserveDecodedBytes(count * width * 4);
    const output = new Float32Array(count * width);
    if (def.bufferView !== undefined) {
      const v = entry(this.doc.bufferViews, def.bufferView, 'bufferView'),
        stride = integer(v.byteStride ?? size * width, 'stride', size * width);
      if (stride > 252 || integer(v.byteOffset ?? 0, 'view offset') % size)
        throw new RangeError(
          'Invalid glTF stride/alignment; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      readElements(
        def,
        size,
        width,
        output,
        this.view(def.bufferView),
        integer(def.byteOffset ?? 0, 'accessor offset'),
        stride,
        count,
        finite,
      );
    } else {
      // glTF 2.0 section 3.6.2.1: an accessor without a bufferView starts as zeros, which sparse values may override.
      // A Draco-owned accessor is filled by the Draco decoder instead, and byteOffset needs a bufferView.
      if (this.dracoOwned(index)) throw margoError('state', 'Draco geometry requires parseGLTFAsync or loadGLTF');
      if (def.byteOffset)
        throw new TypeError(
          'Accessor has no data or invalid offset; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
    }
    if (def.sparse) {
      const ids = this.sparseIds(def, count),
        values = def.sparse.values;
      readElements(
        def,
        size,
        width,
        output,
        this.view(values.bufferView),
        integer(values.byteOffset ?? 0, 'sparse values offset'),
        size * width,
        ids.length,
        finite,
        ids,
      );
    }
    if (finite) this.cache.set(index, output);
    return output;
  }
  /**
   * The accessor's elements that are not all zero, as row numbers (ascending) and their values (`width` floats each,
   * normalized integers scaled). A sparse accessor without a bufferView (glTF 2.0 section 3.6.2.3, how morph targets
   * are usually written) is read as stored, so a morph target of a 395-target face never becomes a dense array; its
   * sparse values are kept even where they are zero. Any other accessor is read with {@link GLTFAsset.accessor} and its
   * all-zero rows dropped. Not cached; a NaN or infinity throws.
   */
  sparseAccessor(id: unknown, type?: string): SparseValues {
    const { index, def, size, width, count } = accessorLayout(this.doc, id, type);
    // No bufferView and no sparse values: all zeros (section 3.6.2.1), as an exporter writes a morph target that moves
    // nothing of a primitive. The CC old man has 16,278 of them, 2.3 GiB had they been read dense.
    if (
      !def.sparse &&
      def.bufferView === undefined &&
      !def.byteOffset &&
      !this.cache.has(index) &&
      !this.dracoOwned(index)
    )
      return { count, width, rows: new Uint32Array(), values: new Float32Array() };
    if (def.bufferView === undefined && def.sparse && !def.byteOffset && !this.cache.has(index)) {
      const rows = Uint32Array.from(this.sparseIds(def, count)),
        values = new Float32Array(rows.length * width),
        sparse = def.sparse.values;
      readElements(
        def,
        size,
        width,
        values,
        this.view(sparse.bufferView),
        integer(sparse.byteOffset ?? 0, 'sparse values offset'),
        size * width,
        rows.length,
        true,
      );
      return { count, width, rows, values };
    }
    const dense = this.accessor(id, type),
      kept: number[] = [];
    for (let i = 0; i < count; i++)
      for (let c = 0; c < width; c++)
        if (dense[i * width + c] !== 0) {
          kept.push(i);
          break;
        }
    const rows = Uint32Array.from(kept),
      values = new Float32Array(rows.length * width);
    rows.forEach((row, i) => values.set(dense.subarray(row * width, row * width + width), i * width));
    return { count, width, rows, values };
  }
  /** True when a KHR_draco_mesh_compression primitive owns the accessor: the Draco decoder fills it. */
  private dracoOwned(index: number): boolean {
    return !!this.doc.meshes?.some((mesh) =>
      mesh?.primitives?.some(
        (primitive) =>
          primitive?.extensions?.[dracoExtension] &&
          (primitive.indices === index ||
            Object.keys(primitive.extensions[dracoExtension].attributes ?? {}).some(
              (semantic) => primitive.attributes?.[semantic] === index,
            )),
      ),
    );
  }
  /** A sparse accessor's indices, checked: strictly increasing, below `count`, tightly packed and in bounds. */
  private sparseIds(def: GLTFAccessorDef, count: number): number[] {
    const sparse = def.sparse!,
      n = integer(sparse.count, 'sparse count', 1),
      indices = sparse.indices,
      values = sparse.values,
      indexSize = COMPONENT_BYTES[indices?.componentType];
    if (n > count || ![5121, 5123, 5125].includes(indices?.componentType))
      throw new TypeError(
        'Invalid glTF sparse indices; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    const bytes = this.view(indices.bufferView),
      at = integer(indices.byteOffset ?? 0, 'sparse offset');
    if (
      at % indexSize ||
      at + n * indexSize > bytes.length ||
      entry(this.doc.bufferViews, indices.bufferView, 'sparse indices').byteStride !== undefined ||
      entry(this.doc.bufferViews, values?.bufferView, 'sparse values').byteStride !== undefined
    )
      throw new RangeError(
        'Invalid sparse bounds/stride; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      ids: number[] = [];
    let previous = -1;
    for (let i = 0; i < n; i++) {
      const p = at + i * indexSize,
        id = indexSize === 1 ? v.getUint8(p) : indexSize === 2 ? v.getUint16(p, true) : v.getUint32(p, true);
      if (id <= previous || id >= count)
        throw new RangeError(
          'Invalid sparse index order/bounds; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
        );
      ids.push(id);
      previous = id;
    }
    return ids;
  }
}
/** An accessor's non-zero elements, from {@link GLTFAsset.sparseAccessor}. */
export interface SparseValues {
  /** Elements of the accessor, zeros included. */
  count: number;
  /** Floats per element (3 for VEC3). */
  width: number;
  /** Row numbers of the kept elements, ascending. */
  rows: Uint32Array;
  /** `width` floats per kept element, in the order of `rows`. */
  values: Float32Array;
}
type GLTFAccessorDef = ReturnType<typeof accessorLayout>['def'];
/** Reads `n` elements of an accessor into `output`: element i lands at row i, or at row ids[i] for sparse values. */
function readElements(
  def: GLTFAccessorDef,
  size: number,
  width: number,
  output: Float32Array,
  bytes: Uint8Array,
  offset: number,
  stride: number,
  n: number,
  finite: boolean,
  ids?: readonly number[],
): void {
  if (offset % size || stride % size || offset + (n - 1) * stride + width * size > bytes.length)
    throw new RangeError(
      'Invalid glTF accessor bounds/alignment; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    type: number = def.componentType,
    divisor = def.normalized ? (normalizers[type] ?? 1) : 0;
  for (let i = 0; i < n; i++) {
    const row = (ids ? ids[i] : i) * width;
    for (let c = 0, at = offset + i * stride; c < width; c++, at += size) {
      let value = readComponent(view, at, type);
      if (divisor) value = Math.max(-1, value / divisor);
      if (finite && !Number.isFinite(Math.fround(value)))
        throw new RangeError(
          'Non-finite glTF accessor; the file holds invalid numbers, re-export it and check it with the glTF Validator',
        );
      output[row + c] = value;
    }
  }
}
function ktxSources(doc: GLTFDocument): Set<number> {
  const sources = new Set<number>();
  for (const texture of doc.textures ?? [])
    if (texture?.extensions?.[basisuExtension] !== undefined) {
      const source = textureSource(texture),
        def = entry(doc.images, source, 'KTX2 image');
      if (
        (def.mimeType !== undefined && def.mimeType !== 'image/ktx2') ||
        (def.bufferView !== undefined && def.mimeType !== 'image/ktx2')
      )
        throw new TypeError('KHR_texture_basisu requires image/ktx2');
      sources.add(source);
    }
  for (let i = 0; i < (doc.images?.length ?? 0); i++) if (doc.images![i]?.mimeType === 'image/ktx2') sources.add(i);
  return sources;
}
export function unusedBasisuFallbacks(doc: GLTFDocument, dds = false): Set<number> {
  const fallbacks = new Set<number>(),
    selected = new Set<number>();
  for (const texture of doc.textures ?? []) {
    if (
      texture?.extensions?.[basisuExtension] !== undefined ||
      (dds && texture?.extensions?.MSFT_texture_dds !== undefined)
    ) {
      selected.add(textureSource(texture, dds));
      if (Number.isSafeInteger(texture.source) && texture.source! >= 0) fallbacks.add(texture.source!);
    } else {
      if (Number.isSafeInteger(texture?.source) && texture.source! >= 0) selected.add(texture.source!);
      if (!dds && texture?.extensions?.MSFT_texture_dds)
        fallbacks.add(integer(texture.extensions.MSFT_texture_dds.source, 'DDS image'));
    }
  }
  for (const source of selected) fallbacks.delete(source);
  return fallbacks;
}
function ktxHeader(
  data: Uint8Array,
  asset: GLTFAsset,
  device?: GPUDevice,
): { width: number; height: number; levels: number } {
  const magic = [171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10];
  if (data.length < 80 || magic.some((v, i) => data[i] !== v))
    throw new TypeError(
      'Invalid glTF KTX2 header; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength),
    width = view.getUint32(20, true),
    height = view.getUint32(24, true),
    levels = view.getUint32(40, true);
  if (
    !width ||
    !height ||
    width % 4 ||
    height % 4 ||
    width * height > MAX_IMAGE_PIXELS ||
    width > (device?.limits.maxTextureDimension2D ?? 16384) ||
    height > (device?.limits.maxTextureDimension2D ?? 16384) ||
    view.getUint32(28, true) ||
    view.getUint32(32, true) ||
    view.getUint32(36, true) !== 1 ||
    !levels ||
    levels > Math.floor(Math.log2(Math.max(width, height))) + 1
  )
    throw new RangeError(
      'Invalid glTF KTX2 dimensions or mip levels; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  let worstBytes = 0;
  for (let level = 0; level < levels; level++)
    worstBytes += Math.max(1, width >> level) * Math.max(1, height >> level) * 4;
  if (worstBytes > asset.remainingDecodedBytes)
    throw new RangeError(
      'glTF KTX2 exceeds decoded byte budget; load a smaller model, or reduce its textures and meshes',
    );
  return { width, height, levels };
}
function validateKTX2(result: TranscodedKTX2Result, header: ReturnType<typeof ktxHeader>, asset: GLTFAsset): KTX2Image {
  const formats = {
    rgba8: ['rgba8unorm', 1, 4],
    bc7: ['bc7-rgba-unorm', 4, 16],
    'astc-4x4': ['astc-4x4-unorm', 4, 16],
    etc2: ['etc2-rgba8unorm', 4, 16],
  } as const;
  const format = result && Object.hasOwn(formats, result.target) ? formats[result.target] : undefined,
    base = typeof result?.format === 'string' ? result.format.replace(/-srgb$/, '') : undefined;
  if (
    !format ||
    base !== format[0] ||
    result.width !== header.width ||
    result.height !== header.height ||
    !Array.isArray(result.mipmaps) ||
    result.mipmaps.length !== header.levels ||
    typeof result.srgb !== 'boolean' ||
    typeof result.hasAlpha !== 'boolean'
  )
    throw new TypeError(
      'Invalid transcoded glTF KTX2 image; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
    );
  let total = 0;
  for (let level = 0; level < result.mipmaps.length; level++) {
    const mip = result.mipmaps[level];
    const width = Math.max(1, header.width >> level),
      height = Math.max(1, header.height >> level),
      length = Math.ceil(width / format[1]) * Math.ceil(height / format[1]) * format[2];
    if (
      !mip ||
      mip.width !== width ||
      mip.height !== height ||
      !(mip.data instanceof Uint8Array) ||
      mip.data.byteLength !== length ||
      mip.byteLength !== length
    )
      throw new RangeError(
        'Invalid transcoded glTF KTX2 mip; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    total += length;
  }
  asset.reserveDecodedBytes(total);
  return { ktx2: result, width: result.width, height: result.height, close() {} };
}
/** The module holding the built-in decoders; a file that needs one without a way to reach it is refused by name. */
export function decoderSource(asset: GLTFAsset, format: string): NonNullable<GLTFDecoderHooks['decoderModule']> {
  const source = asset.hooks.decoderModule;
  if (!source)
    throw margoError(
      'unsupported',
      format === 'Draco'
        ? 'This file needs the Draco decoder; load it with loadGLTF from @margoengine/gltf/pbr, or pass decoders.decoderModule'
        : 'This file needs the KTX2 decoder; load it with loadGLTF from @margoengine/gltf/pbr, or pass decoders.decoderModule',
    );
  return source;
}
function ktxDecoder(asset: GLTFAsset, options: GLTFImageOptions) {
  let decoder = options.ktx2,
    owned: KTX2Decoder | undefined;
  return {
    async decode(data: Uint8Array): Promise<KTX2Image> {
      options.signal?.throwIfAborted();
      const header = ktxHeader(data, asset, options.device);
      if (!decoder) {
        const { KTX2Decoder } = await decoderSource(asset, 'KTX2')();
        options.signal?.throwIfAborted();
        decoder = owned = new KTX2Decoder({ device: options.device });
      }
      const result = (await decoder.transcode(data, { signal: options.signal })) as TranscodedKTX2Result;
      options.signal?.throwIfAborted();
      return validateKTX2(result, header, asset);
    },
    close() {
      owned?.dispose();
    },
  };
}
/** Async only for requested KTX2 images; caller-supplied ordinary bitmaps retain their synchronous path. */
export async function decodeKTX2Images(
  asset: GLTFAsset,
  images: readonly GLTFImage[] = [],
  options: GLTFImageOptions = {},
): Promise<GLTFImage[]> {
  options.signal?.throwIfAborted();
  const sources = ktxSources(asset.doc);
  const ddsSources = new Set<number>();
  if (asset.hooks.dds)
    for (const t of asset.doc.textures ?? [])
      if (!t.extensions?.KHR_texture_basisu && t.extensions?.MSFT_texture_dds !== undefined)
        ddsSources.add(textureSource(t, true));
  if (!sources.size && !ddsSources.size) return images as GLTFImage[];
  const decoded = images.slice(),
    decoder = ktxDecoder(asset, options);
  try {
    for (const source of ddsSources) {
      options.signal?.throwIfAborted();
      if (decoded[source]) continue;
      const def = entry(asset.doc.images, source, 'DDS image');
      if (
        (def.mimeType !== undefined && def.mimeType !== 'image/vnd-ms.dds') ||
        (def.bufferView !== undefined && def.mimeType !== 'image/vnd-ms.dds')
      )
        throw new TypeError('MSFT_texture_dds requires image/vnd-ms.dds');
      const data =
        def.bufferView !== undefined
          ? asset.view(def.bufferView)
          : typeof def.uri === 'string' && def.uri.startsWith('data:')
            ? embedded(def.uri, asset.maxBytes)
            : undefined;
      if (!data) throw margoError('state', 'External DDS images require loadGLTF');
      decoded[source] = asset.hooks.dds!.decode(data, options);
    }
    for (const source of sources) {
      if (decoded[source]) {
        if (!('ktx2' in decoded[source])) throw new TypeError('KHR_texture_basisu requires decoded KTX2 images');
        continue;
      }
      const def = entry(asset.doc.images, source, 'KTX2 image');
      const data =
        def.bufferView !== undefined
          ? asset.view(def.bufferView)
          : typeof def.uri === 'string' && def.uri.startsWith('data:')
            ? embedded(def.uri, asset.maxBytes)
            : undefined;
      if (!data) throw margoError('state', 'External KTX2 images require loadGLTF');
      decoded[source] = await decoder.decode(data);
    }
    return decoded;
  } catch (error) {
    // The images this call decoded close with the failure; the caller's stay the caller's (KB-GLTFA A9).
    closeImages(decoded.filter((image, i) => image && image !== images[i]));
    throw error;
  } finally {
    decoder.close();
  }
}
/** Requested sampler quality follows the retained asset across device restoration and model copies. */
export const assetAnisotropy = new WeakMap<GLTFAsset, number>();

/** Normalize the PBR sampler option before loading its resources. */
export function checkMaxAnisotropy(value = 1): number {
  if (!Number.isInteger(value) || value < 1 || value > 16)
    throw margoError('unsupported', 'Invalid glTF maxAnisotropy; pass an integer from 1 to 16, or omit it for 1');
  return value;
}

export interface AssetOptions {
  signal?: AbortSignal;
  decoders?: GLTFDecoderHooks;
  buffers?: Array<ArrayBuffer | ArrayBufferView>;
  /** Fetch for the file and its external buffers and images, for example `@margoengine/cache`'s `cache.fetch`. Default `globalThis.fetch`. */
  fetch?: typeof fetch;
  /**
   * URL prefixes (for example `https://cdn.example.com/models/`) that buffer and image URIs may point to besides the
   * file's own directory, matched on a path-segment boundary. Default none: absolute, cross-origin and `../`-escaping
   * URIs throw a TypeError, and so does a redirect that ends outside these places.
   */
  allowedURLs?: readonly string[];
  /**
   * The URL external buffer and image URIs are resolved against when the file is parsed from memory
   * (`parseGLTFAsync`), for example `https://cdn.example.com/models/car.gltf`. A file in memory has no location of its
   * own, so without this option a URI that is not a `data:` URI is refused with a coded error (KB-GLTFA B7); `loadGLTF`
   * and the other loaders that fetch the file know its location and ignore this option.
   */
  baseURL?: string | URL;
  /**
   * Most bytes the file, its buffers and embedded or external images may total (default 512 MiB, `assetLimit`). Decoded accessors,
   * packed geometry and decoded images may each use 4x this. Exceeding it throws a RangeError naming this option.
   */
  maxDownloadBytes?: number;
  /** Most glTF nodes the file may have, each one a core mesh (default 100,000; up to core's 8,388,608 entities). */
  maxNodes?: number;
  /** Maximum anisotropy for PBR textures with trilinear sampling and multiple mips. An integer from 1 to 16, default 1. */
  maxAnisotropy?: number;
  /**
   * Reorders each opaque primitive's triangles for the GPU's vertex cache and for early depth rejection, as
   * `@margoengine/geometry/optimize` does (needs that package). Same triangles, same picture, more time spent loading.
   * `BLEND` primitives keep the file's order, which decides how they layer. Default false: most exporters already
   * order their meshes, and `margo-convert` does it once, offline.
   */
  optimize?: boolean;
  /**
   * Most vertices one GPU part holds (default 262,144, from 1,024 to 1,048,576). A primitive with more vertices loads as
   * several parts of its node, each drawn, culled and picked on its own (`PBRPrimitive.part`); shared vertices stay
   * shared inside a part. Up to 16,777,216 vertices per primitive; skinned and morphed primitives must fit one part.
   */
  maxPartVertices?: number;
}
/** @internal The triangle order `optimize` asks for, loaded only then. */
export async function triangleOrder(): Promise<NonNullable<GLTFAsset['reorder']>> {
  const { optimizeOverdraw, optimizeVertexCache } = await import('@margoengine/geometry/optimize');
  return (indices, positions, count) => optimizeOverdraw(optimizeVertexCache(indices, count), positions);
}
/** Fetch (url) or parse (input) a glTF, decode compressed geometry and images. External URIs resolve against url, else `baseURL` (none: refused). */
export async function loadAsset(
  url: string | URL | undefined,
  options: AssetOptions | AbortSignal = {},
  inputOrPrepare?: string | object | ArrayBuffer | ArrayBufferView | ((asset: GLTFAsset) => Promise<void>),
  imageOptions: GLTFImageOptions = {},
  deferCompression = false,
  downloadedBytes = 0,
): Promise<{ asset: GLTFAsset; images: GLTFImage[]; deferred?: boolean; baseURL?: string; downloadedBytes?: number }> {
  const config: AssetOptions = 'aborted' in options ? { signal: options as AbortSignal } : (options as AssetOptions);
  const {
    signal,
    decoders: givenDecoders = {},
    buffers: provided = [],
    fetch: get = globalThis.fetch,
    maxDownloadBytes,
    maxNodes,
    optimize,
    allowedURLs,
    maxPartVertices,
  } = config;
  const prepare = typeof inputOrPrepare === 'function' ? inputOrPrepare : undefined;
  const input = typeof inputOrPrepare === 'function' ? undefined : inputOrPrepare;
  const limit = downloadLimit(maxDownloadBytes),
    partVertices = partLimit(maxPartVertices),
    maxAnisotropy = checkMaxAnisotropy(config.maxAnisotropy);
  signal?.throwIfAborted();
  let base =
      url !== undefined
        ? new URL(url, globalThis.location?.href)
        : config.baseURL !== undefined
          ? new URL(config.baseURL, globalThis.location?.href)
          : undefined,
    total = downloadedBytes;
  const fetchBytes = async (target: URL, root = false) => {
    if (!['http:', 'https:'].includes(target.protocol))
      throw new TypeError(
        'glTF URL must use HTTP(S); for a blob: or file: source, read its bytes (await file.arrayBuffer()) and pass them to parseGLTFAsync',
      );
    const response = await get(target, { signal });
    if (root && response.url) base = new URL(response.url);
    else if (!root) checkRedirect(response, base ?? globalThis.location?.href, allowedURLs, 'glTF resource');
    const bytes = await readResponse(response, { maxBytes: limit - total, signal, label: 'glTF download' }).catch(
      (error) => {
        throw error instanceof RangeError ? overBudget(error.message, limit) : error;
      },
    );
    rejectLFSPointer(bytes, target.href);
    total += bytes.length;
    return bytes;
  };
  const resolve = (uri: string) => {
    if (base === undefined && url === undefined)
      throw margoError(
        'state',
        `glTF URI ${uri} needs the file location, which a file in memory does not have; pass the baseURL option to parseGLTFAsync or load the file with loadGLTF`,
      );
    return assetURL(uri, base ?? globalThis.location?.href, allowedURLs, 'glTF resource');
  };
  const { doc, binary, sourceBytes } = container(input ?? (await fetchBytes(base!, true)), limit),
    buffers: Uint8Array[] = [],
    images: GLTFImage[] = [];
  // Fetched roots already count toward total; parsed worker continuations have no encoded root charge.
  if (input != null) {
    if (sourceBytes > limit - total) throw overBudget('glTF exceeds download budget', limit);
    total += sourceBytes;
  }
  checkDocument(doc);
  for (let i = 0; i < (doc.buffers?.length ?? 0); i++) {
    const def = entry(doc.buffers, i, 'buffer');
    if (provided[i]) {
      const given = provided[i];
      buffers[i] =
        given instanceof ArrayBuffer
          ? new Uint8Array(given)
          : new Uint8Array(given.buffer, given.byteOffset, given.byteLength);
      continue;
    }
    if (meshopt(def)?.fallback === true) continue;
    if (!def.uri) {
      if (i === 0 && binary) buffers[i] = binary;
    } else if (typeof def.uri !== 'string')
      throw new TypeError(
        'Invalid glTF buffer uri; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    else if (def.uri.startsWith('data:')) {
      const b = embedded(def.uri, limit);
      total += b.length;
      if (total > limit) throw overBudget('glTF exceeds download budget', limit);
      buffers[i] = b;
    } else buffers[i] = await fetchBytes(resolve(def.uri));
  }
  const asset = new GLTFAsset(doc, buffers, binary, await withMaterials(doc, givenDecoders), limit, maxNodes);
  assetAnisotropy.set(asset, maxAnisotropy);
  const decoders = asset.hooks;
  asset.baseURL = base?.href;
  asset.partVertices = partVertices;
  if (optimize) asset.reorder = await triangleOrder();
  if (deferCompression && asyncCompression(doc))
    return { asset, images, deferred: true, baseURL: base?.href, downloadedBytes: total };
  const sources = ktxSources(doc),
    fallbacks = unusedBasisuFallbacks(doc, !!decoders.dds),
    decoder = ktxDecoder(asset, { ...imageOptions, ktx2: imageOptions.ktx2 ?? decoders.ktx2, signal });
  let decodedImages = 0;
  await asset.decode(signal);
  try {
    signal?.throwIfAborted();
    await prepare?.(asset);
    signal?.throwIfAborted();
    // Browser images decode off the main thread, so up to IMAGE_DECODES of them run at once (one after another, a
    // model's decodes added up). Results are taken in image order, so the size limits stop at the same image as
    // before; at most IMAGE_DECODES - 1 later decodes are then still running, and they are closed when they finish.
    const running: [number, Promise<NonNullable<GLTFImage>>][] = [];
    const settle = async () => {
      const [index, decoding] = running.shift()!,
        bitmap = await decoding;
      images[index] = bitmap;
      decodedImages += bitmap.width * bitmap.height * 4;
      if (bitmap.width * bitmap.height > MAX_IMAGE_PIXELS)
        throw new RangeError(
          'glTF images exceed decoded size limit; load a smaller model, or reduce its textures and meshes',
        );
      // All images together: the budget follows maxDownloadBytes, so the message names it (a film's set of 4K maps).
      if (decodedImages > limit * 4) throw overBudget('glTF images exceed decoded size limit', limit * 4);
      signal?.throwIfAborted();
    };
    try {
      for (let index = 0; index < (doc.images?.length ?? 0); index++) {
        if (fallbacks.has(index)) continue;
        const def = entry(doc.images, index, 'image');
        if (sources.has(index) && decoders.textureStream) {
          images[index] = await decoders.textureStream.open(
            def.bufferView !== undefined
              ? { bytes: asset.view(def.bufferView) }
              : typeof def.uri === 'string' && def.uri.startsWith('data:')
                ? { bytes: embedded(def.uri, limit) }
                : { url: resolve(def.uri!).href },
            index,
          );
          continue;
        }
        let data: Uint8Array;
        if (def.bufferView !== undefined) data = asset.view(def.bufferView);
        else if (typeof def.uri === 'string' && def.uri.startsWith('data:')) {
          data = embedded(def.uri, limit);
          total += data.length;
          if (total > limit) throw overBudget('glTF exceeds download budget', limit);
        } else if (typeof def.uri === 'string') data = await fetchBytes(resolve(def.uri));
        else
          throw new TypeError(
            'Invalid glTF image; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
          );
        const ddsImage =
          decoders.dds &&
          doc.textures?.some(
            (t) => !t.extensions?.KHR_texture_basisu && t.extensions?.MSFT_texture_dds?.source === index,
          );
        if (ddsImage) {
          if (
            (def.mimeType !== undefined && def.mimeType !== 'image/vnd-ms.dds') ||
            (def.bufferView !== undefined && def.mimeType !== 'image/vnd-ms.dds')
          )
            throw new TypeError('MSFT_texture_dds requires image/vnd-ms.dds');
          while (running.length) await settle();
          running.push([index, Promise.resolve(decoders.dds!.decode(data, { signal }))]);
          await settle();
        } else if (sources.has(index)) {
          // The KTX2 decoder transcodes one image at a time.
          while (running.length) await settle();
          running.push([index, decoder.decode(data)]);
          await settle();
        } else {
          const decoding = decodeImage(data, def.mimeType, index, signal);
          // Its failure is reported when its turn comes in settle(); until then it is not an unhandled rejection.
          decoding.catch(() => {});
          running.push([index, decoding]);
          if (running.length >= IMAGE_DECODES) await settle();
        }
      }
      while (running.length) await settle();
    } finally {
      // After a failure: close what the decodes still running produce (images[] is closed by the catch below).
      for (const [, decoding] of running.splice(0))
        decoding.then(
          (bitmap) => closeImages([bitmap]),
          () => {},
        );
    }
    return { asset, images };
  } catch (error) {
    closeImages(images);
    throw error;
  } finally {
    decoder.close();
  }
}
/** Browser image decodes a load keeps running at once (createImageBitmap decodes off the main thread). */
const IMAGE_DECODES = 8;
/** Image bytes as a bitmap, or retained pixels without browser decoding; invalid bytes name their image index. */
export async function decodeImage(
  data: Uint8Array,
  type: string | undefined,
  index: number,
  signal?: AbortSignal,
): Promise<ImageBitmap | GLTFPixelImage> {
  signal?.throwIfAborted();
  try {
    if (typeof createImageBitmap !== 'function') return await decodeWithoutBrowser(data, signal);
    // The Blob copies the bytes; a copy before it is needed only for a SharedArrayBuffer, which a Blob refuses.
    const part = data.buffer instanceof ArrayBuffer ? (data as Uint8Array<ArrayBuffer>) : new Uint8Array(data);
    return await createImageBitmap(new Blob([part], { type }), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    });
  } catch (error) {
    signal?.throwIfAborted();
    // The browser rejects with a DOMException (InvalidStateError); report it as the loader's own error.
    throw new TypeError(
      `glTF image ${index} could not be decoded (${error instanceof Error ? error.message : error}); check the file`,
    );
  }
}
/** Models beyond the first that hold each decoded image (`retainImages`). */
const imageHolders = new WeakMap<object, number>();
/** Counts one more model in on `images`: each closes only when its last holder calls `closeImages`. */
export function retainImages(images: readonly GLTFImage[]): void {
  for (const image of images) if (image) imageHolders.set(image, (imageHolders.get(image) ?? 0) + 1);
}
/** Lets go of `images` for one holder: each closes unless `retainImages` or `PBRModel.shareImages` counted another. */
export function closeImages(images: readonly GLTFImage[]): void {
  for (const image of images) {
    if (!image) continue;
    const others = imageHolders.get(image);
    if (others) imageHolders.set(image, others - 1);
    else if ('close' in image) image.close?.();
  }
}
