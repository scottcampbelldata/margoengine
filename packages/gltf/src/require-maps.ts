/**
 * `@margoengine/gltf/require-maps`: refuse a loaded model whose primitives lack the texture maps a use needs, such as
 * scattered rock or debris that reads as a flat-shaded slab at distance without its base colour and normal maps.
 * Light: it reads the loaded material's map slots and imports nothing.
 */

/**
 * A material map slot, named as the glTF 2.0 property without `Texture` (`baseColorTexture` is `'baseColor'`), in the
 * order a `PBRMaterial`'s `maps` lists them: the five core maps, the KHR physical maps, then the extended ones.
 */
export type GLTFMapSlot = (typeof GLTF_MAP_SLOTS)[number];

/** Every map slot in `PBRMaterial.maps` order: `maps[GLTF_MAP_SLOTS.indexOf('normal')]` is the normal map. */
export const GLTF_MAP_SLOTS = Object.freeze([
  'baseColor',
  'metallicRoughness',
  'normal',
  'occlusion',
  'emissive',
  'clearcoat',
  'clearcoatRoughness',
  'clearcoatNormal',
  'transmission',
  'sheenColor',
  'sheenRoughness',
  'specular',
  'specularColor',
  'iridescence',
  'iridescenceThickness',
  'anisotropy',
  'diffuseTransmission',
  'diffuseTransmissionColor',
  'bump',
  'multiscatterColor',
  'thickness',
  'diffuseRoughness',
] as const);

/** What {@link requireMaps} reads: a loaded `PBRModel` from `@margoengine/gltf/pbr`, or anything shaped like one. */
export interface MapsModel {
  readonly primitives: readonly { readonly material?: { readonly maps?: readonly unknown[] } | undefined }[];
}

/**
 * Throws unless the model has at least one primitive and every primitive's material binds each named map.
 * @param model A loaded model (`loadGLTF` of `@margoengine/gltf/pbr`).
 * @param maps The slots every primitive must have. Default `['baseColor', 'normal']`.
 * @param label What to call the model in the error, such as its file. Default `'model'`.
 * @throws TypeError naming the first primitive and the slots it lacks, or a model with no primitives; RangeError for
 *   an unknown slot name.
 * @example
 * import { loadGLTF } from '@margoengine/gltf/pbr';
 * import { requireMaps } from '@margoengine/gltf/require-maps';
 *
 * const rock = await loadGLTF(engine, '/models/rock.glb');
 * requireMaps(rock, ['baseColor', 'normal'], 'rock.glb');
 */
export function requireMaps(
  model: MapsModel,
  maps: readonly GLTFMapSlot[] = ['baseColor', 'normal'],
  label = 'model',
): void {
  const slots = maps.map((name) => {
    const slot = GLTF_MAP_SLOTS.indexOf(name);
    if (slot < 0)
      throw new RangeError(`requireMaps: unknown map ${String(name)}; pass slots of GLTF_MAP_SLOTS such as 'normal'.`);
    return slot;
  });
  const primitives = model.primitives;
  if (!primitives.length)
    throw new TypeError(`${label} has no primitives to hold maps; load a model with triangle meshes.`);
  primitives.forEach((primitive, i) => {
    const bound = primitive.material?.maps,
      missing = slots.filter((slot) => !bound?.[slot]).map((slot) => GLTF_MAP_SLOTS[slot]);
    if (missing.length)
      throw new TypeError(
        `${label} primitive ${i} has no ${missing.join(' or ')} map; give its material ${missing.length > 1 ? 'those maps' : 'that map'} or load a textured model.`,
      );
  });
}
