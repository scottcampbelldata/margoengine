// The parts an Imposter bakes when its source is given as parts, and the glTF document it bakes them through.
import { Geometry, PbrMaterial } from "@margoengine/core";

/**
 * One part of an `ImposterSource` given as parts: a core Geometry with its material, its transform relative to
 * the baked root, and optionally a base colour map cut by its alpha (glTF alphaMode MASK), so leaf cards textured as a
 * scatter draws them bake their cut shapes rather than whole quads.
 */
export interface ImposterPart {
  readonly geometry: Geometry;
  /** Default core's PbrMaterial; its colour multiplies the base colour map, as glTF's baseColorFactor. */
  readonly material?: PbrMaterial;
  /** Column-major 4 x 4 transform relative to the baked root. Default identity. */
  readonly matrix?: ArrayLike<number>;
  /** Texture coordinates, two per vertex (glTF TEXCOORD_0: v down the image). Needed with `baseColor`. */
  readonly uvs?: ArrayLike<number>;
  /** RGBA8 sRGB texels, top row first, with straight alpha (a scatter `textures.baseColor` of pixels). */
  readonly baseColor?: {
    readonly width: number;
    readonly height: number;
    readonly data: ArrayLike<number>;
  };
  /** Texels with alpha below it are not drawn (glTF alphaCutoff), 0 to 1. Default 0.5 with `baseColor`. */
  readonly alphaCutoff?: number;
  /**
   * Thin leaves that pass sunlight through (scatter's `leafTransmission`): a `foliage` bake keeps, a texel, the share of
   * its covered subsamples on such parts and the mean of their faces toward the view, so a far ring can light them from
   * behind as their meshes are lit (`@margoengine/scatter/imposter`). Default false.
   */
  readonly leafTransmission?: boolean;
}
/** @internal One core part of a bake: geometry, material and its transform relative to the baked root (identity when absent), with its optional base colour map. */
export interface Part {
  geometry: Geometry;
  material: PbrMaterial;
  matrix?: Float32Array;
  uvs?: Float32Array;
  baseColor?: { width: number; height: number; data: Uint8Array };
  alphaCutoff?: number;
  leaf?: boolean;
}
/** Checks parts given as an `ImposterSource` and copies them into bake parts. */
export function imposterParts(parts: readonly ImposterPart[]): Part[] {
  if (!parts.length)
    throw new TypeError("Imposter parts need at least one part");
  return parts.map((p, i) => {
    if (!(p?.geometry instanceof Geometry))
      throw new TypeError(`Imposter part ${i} needs a core Geometry`);
    if (p.material !== undefined && !(p.material instanceof PbrMaterial))
      throw new TypeError(
        `Imposter part ${i} material must be a core PbrMaterial`,
      );
    const count = p.geometry.vertices.length / 6,
      matrix = p.matrix === undefined ? undefined : Float32Array.from(p.matrix);
    if (matrix && (matrix.length !== 16 || !matrix.every(Number.isFinite)))
      throw new RangeError(
        `Imposter part ${i} matrix must be 16 finite numbers`,
      );
    const uvs = p.uvs === undefined ? undefined : Float32Array.from(p.uvs);
    if (uvs && (uvs.length !== count * 2 || !uvs.every(Number.isFinite)))
      throw new RangeError(
        `Imposter part ${i} uvs must be two finite numbers a vertex (${count} vertices)`,
      );
    const b = p.baseColor;
    if (b !== undefined) {
      if (!uvs) throw new TypeError(`Imposter part ${i} baseColor needs uvs`);
      if (
        !Number.isSafeInteger(b.width) ||
        !Number.isSafeInteger(b.height) ||
        b.width < 1 ||
        b.height < 1 ||
        b.data?.length !== b.width * b.height * 4
      )
        throw new RangeError(
          `Imposter part ${i} baseColor must hold width x height RGBA8 texels`,
        );
    }
    if (p.leafTransmission !== undefined && typeof p.leafTransmission !== "boolean")
      throw new TypeError(`Imposter part ${i} leafTransmission must be true or false`);
    const cut = p.alphaCutoff ?? 0.5;
    if (!(cut >= 0 && cut <= 1))
      throw new RangeError(`Imposter part ${i} alphaCutoff must be 0 to 1`);
    return {
      geometry: p.geometry,
      material: p.material ?? new PbrMaterial(),
      ...(matrix ? { matrix } : {}),
      ...(uvs ? { uvs } : {}),
      ...(p.leafTransmission ? { leaf: true } : {}),
      ...(b
        ? {
            baseColor: {
              width: b.width,
              height: b.height,
              data: Uint8Array.from(b.data),
            },
            alphaCutoff: cut,
          }
        : {}),
    };
  });
}
/**
 * The glTF document of core parts (one primitive and one material a part) and its images: a part with a base colour
 * map samples it (trilinear, repeat) and is cut at its alpha (alphaMode MASK).
 */
export function coreDoc(parts: readonly Part[]): {
  doc: {
    asset: { version: string };
    nodes: { mesh: number }[];
    meshes: { primitives: { material: number }[] }[];
    materials: object[];
    textures?: { source: number; sampler: number }[];
    samplers?: object[];
    images?: object[];
  };
  images: { width: number; height: number; data: Uint8Array }[];
} {
  const images: { width: number; height: number; data: Uint8Array }[] = [];
  const materials = parts.map(({ material, baseColor, alphaCutoff }) => {
    const d = material.data,
      texture = baseColor ? images.push(baseColor) - 1 : -1;
    return {
      pbrMetallicRoughness: {
        baseColorFactor: [d[0], d[1], d[2], 1],
        roughnessFactor: d[4],
        metallicFactor: d[5],
        ...(texture >= 0 ? { baseColorTexture: { index: texture } } : {}),
      },
      ...(texture >= 0
        ? { alphaMode: "MASK", alphaCutoff: alphaCutoff ?? 0.5 }
        : {}),
      doubleSided: d[6] === 1,
    };
  });
  return {
    doc: {
      asset: { version: "2.0" },
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: parts.map((_, material) => ({ material })) }],
      materials,
      ...(images.length
        ? {
            textures: images.map((_, source) => ({ source, sampler: 0 })),
            // Linear, mipmapped (trilinear) and repeating, as scatter samples its maps.
            samplers: [
              { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 },
            ],
            images: images.map(() => ({ mimeType: "image/png" })),
          }
        : {}),
    },
    images,
  };
}
/** Writes two uvs a vertex into gltf/pbr's 80-byte vertices (20 floats: uv 0 at floats 12 and 13). */
export function setUvs(out: Float32Array, uvs: Float32Array): void {
  for (let i = 0, n = out.length / 20; i < n; i++) {
    out[i * 20 + 12] = uvs[i * 2];
    out[i * 20 + 13] = uvs[i * 2 + 1];
  }
}
