// @margoengine/lightmap/apply: draws a baked lightmap at draw time on materials meshes, loaded glTF PBR models and
// core meshes. The light it adds is the one `Material.lightMap` adds (packages/materials features.ts): the diffuse
// reflectance base * (1 - metalness), times occlusion, times the baked value, as indirect light. For physical
// irradiance E the Lambertian BRDF rho / pi turns it into outgoing radiance rho * E / pi (Pharr, Jakob and Humphreys,
// "Physically Based Rendering", 4th ed., 2023, section 9.2 "Diffuse Reflection"); the diffuse reflectance of a
// metallic-roughness surface is base * (1 - metalness) (Khronos glTF 2.0 specification, Appendix B, 2021).
import type { EngineKernel, Mesh as CoreMesh } from '@margoengine/core';
import type {
  MaterialExtension,
  MaterialExtensionTexture,
  PBRMaterial,
  PBRModel,
  PBRPrimitive,
} from '@margoengine/gltf/pbr-model';
import {
  type MaterialMesh,
  Material,
  PbrMaterial,
  Texture,
  createMesh,
  installModelFeatures,
} from '@margoengine/materials';
import { type InstanceAttributes, instanceAttributes } from '@margoengine/materials/instance-attributes';
import { type MaterialPlugin, materialPlugin } from '@margoengine/materials/plugins';
import { MargoError } from '@margoengine/math/errors';
import { meshWorldMatrix } from '@margoengine/math/mesh';
import { layoutInstances } from './atlas.js';
import type { InstanceAtlasOptions, LightmapMesh } from './mesh.js';

const black = { colorSpace: 'linear', mipmaps: false } as const;

/** A CPU bake: `bakeLightmap`'s atlas (`textures.lightmap`) or `bakeMeshLightmap`'s record (`lightmap`). */
export interface BakedLightmap {
  width: number;
  height: number;
  /** RGBA8 baked light divided by `lightmapScale` (a `bakeMeshLightmap` result). */
  lightmap?: Uint8Array;
  /** The atlas textures (a `bakeLightmap` or `bakeGlobalLightmap` result); `lightmap` is read. */
  textures?: { lightmap: Uint8Array };
  /** Multiply the RGB (0 to 1) by this to get the baked light. */
  lightmapScale: number;
  /** 'physical' irradiance is drawn with the Lambertian response (divided by pi). */
  radiometry?: 'physical';
  /** A `bakeDirectionalLightmap` result's RGBA8 main light direction per texel (`direction * 0.5 + 0.5`). */
  directionMap?: Uint8Array;
  /** A `bakeDirectionalLightmap` result's RGBA8 directional colour per texel, divided by `directionalScale`. */
  directionalMap?: Uint8Array;
  /** Multiply the directional map's RGB by this to get the directional colour. */
  directionalScale?: number;
  /**
   * RGBA8 grey sky visibility per texel (a `bakeMeshLightmap` or `GPULightmapBaker.read` result's `ao`: the share of
   * cosine-weighted rays that leave within the bake's `aoDistance`), which `ambient: 'occlude'` multiplies the live
   * ambient light by.
   */
  ao?: Uint8Array;
  /**
   * The geometry the bake was laid on: {@link lightmapFingerprint} of the model's primitives (or of the baked mesh).
   * {@link encodeLightmap} needs it and keeps it; {@link applyLightmap} checks a glTF PBR model's chosen primitives
   * against it and refuses a bake made from other geometry, so a stale file never lights a changed mesh wrongly.
   */
  fingerprint?: string;
}

/** A live GPU bake: a `GPULightmapBaker` (`@margoengine/lightmap/gpu`), drawn as it improves. */
export interface LiveLightmap {
  readonly device: GPUDevice;
  /** The running mean, rgba16float, unscaled. */
  readonly texture: GPUTexture;
  readonly radiometry?: 'physical';
}

/** Options of {@link applyLightmap}. */
export interface ApplyLightmapOptions {
  /** Multiplies the bake's own scale, 0 or more. Default 1. */
  intensity?: number;
  /**
   * 'lambertian' divides by pi (physical irradiance); 'multiply' uses the value as it is. Default 'lambertian' for a
   * bake with `radiometry: 'physical'`, else 'multiply'.
   */
  response?: 'multiply' | 'lambertian';
  /** A core mesh's lightmap UV per vertex (2 floats each, origin top-left); core geometry holds none. Core meshes only. */
  uv1?: ArrayLike<number>;
  /** A glTF PBR model's primitives to light, as indices into `model.primitives` or the primitives. Default all. */
  primitives?: readonly (number | PBRPrimitive)[];
  /**
   * Draw a `bakeDirectionalLightmap` bake so normal maps answer its light: `irradiance + directional * (max(0, n . d) -
   * max(0, n0 . d))` per pixel, with `n` the mapped normal and `n0` the vertex normal (`directionalIrradiance`, on the
   * GPU). glTF PBR models only; true on any other target throws. Default true for a directional bake on a glTF PBR
   * model, else false (the flat lightmap: the same light at the vertex normal).
   */
  directional?: boolean;
  /**
   * glTF PBR models: how the bake meets the live ambient light (image-based lighting, or the hemisphere ambient). 'add'
   * (default) adds the bake to it. 'occlude' multiplies the live ambient by the bake's sky visibility (`ao`) and adds
   * the bake: bake the bounce light only (`GPULightmapBaker`'s `direct: false`) with a long `aoDistance`, and the sky
   * reaches each texel once, through the openings it sees, with its view-dependent reflection kept (the classic
   * pairing of baked indirect light and occluded image lighting; Unity's and Unreal's baked-indirect modes).
   */
  ambient?: 'add' | 'occlude';
}

/** What {@link applyLightmap} returns: the lightmap as it is drawn, live until `dispose()` takes it off again. */
export interface LightmapApplication {
  /** The texture drawn: a linear `Texture` of the bake (or of the GPU baker's live texture). */
  readonly texture: Texture;
  /** The scale applied to the texture's RGB, response included (pi divided out for 'lambertian'). */
  readonly scale: number;
  /** Whether the bake is drawn directionally (normal maps answer it); see `ApplyLightmapOptions.directional`. */
  readonly directional: boolean;
  /** A core mesh's stand-in: the materials mesh that draws it with the lightmap (core meshes only). */
  readonly mesh?: MaterialMesh;
  /**
   * Live: multiplies the bake's light, 0 or more (the `intensity` it was applied with). Lower it where what the bake
   * saw is gone, as a railway carriage's baked sky inside a tunnel.
   */
  intensity: number;
  /**
   * Live, glTF PBR models: multiplies the live ambient light on the lit primitives, 0 or more (default 1). A carriage
   * in a tunnel sees no sky: 0 there. Other targets refuse values other than 1.
   */
  ambient: number;
  /** Takes the lightmap off: materials get their previous lightMap back, a core mesh its own geometry. Repeatable. */
  dispose(): void;
  [Symbol.dispose](): void;
}

type Target = Material | MaterialMesh<Material | readonly Material[]> | PBRModel | CoreMesh;

const bad = (message: string): never => {
  throw new TypeError(message);
};

/**
 * A linear `Texture` of a bake, ready for `Material.lightMap`, with the `lightMapIntensity` that decodes it: RGBA8
 * for a CPU bake (`bakeLightmap`, `bakeGlobalLightmap`, `bakeMeshLightmap`), the live rgba16float texture of a
 * `GPULightmapBaker`. No mipmaps, so a minified chart never averages in its neighbours.
 */
export function lightmapTexture(baked: BakedLightmap | LiveLightmap): { texture: Texture; intensity: number } {
  if (isLive(baked)) return { texture: new Texture(baked.texture, { mipmaps: false }), intensity: 1 };
  const { width, height, data, scale } = cpuBake(baked);
  return { texture: new Texture({ width, height, data }, { colorSpace: 'linear', mipmaps: false }), intensity: scale };
}

/**
 * Draws a baked lightmap on `target` from the next frame on, read on the mesh's second UV set (UV1, glTF TEXCOORD_1):
 *
 * - a materials `Material` (or every material of a `createMesh` mesh): sets its `lightMap`, `lightMapIntensity` and
 *   `lightMapResponse`;
 * - a loaded glTF PBR `PBRModel`: each chosen primitive draws a copy of its material record that adds the light, as
 *   `Material.lightMap` does; the copy shares the record's colours, factors and maps, so live edits still show;
 * - a core `Mesh` (no UV1 or lightmap in core's shader): a materials mesh with the core mesh's geometry and material
 *   values, `options.uv1` and the lightmap, parented to the core mesh, draws in its place; the core mesh keeps its
 *   transform, children and name and draws nothing until `dispose()`.
 *
 * The light is added to the live lighting (diffuse reflectance times occlusion times the bake), so turn off live
 * terms that the bake already holds. `dispose()` restores what was there.
 */
export function applyLightmap(
  target: Target,
  baked: BakedLightmap | LiveLightmap,
  options: ApplyLightmapOptions = {},
): LightmapApplication {
  const {
    intensity = 1,
    response = baked?.radiometry === 'physical' ? 'lambertian' : 'multiply',
    directional,
  } = options ?? {};
  if (directional !== undefined && typeof directional !== 'boolean')
    throw new TypeError('applyLightmap directional must be true or false; pass a boolean or leave it out');
  if (typeof intensity !== 'number' || !(intensity >= 0) || !Number.isFinite(intensity))
    throw new RangeError('applyLightmap intensity must be a finite number 0 or more; pass a nonnegative scale');
  if (response !== 'multiply' && response !== 'lambertian')
    throw new TypeError("applyLightmap response must be 'multiply' or 'lambertian'; pass one of those");
  if (!target || typeof target !== 'object')
    bad('applyLightmap needs a Material, a materials or glTF PBR mesh or a core Mesh; pass one of those');
  const model = isModel(target);
  if (directional && (!model || isLive(baked) || !directionalBake(baked)))
    bad(
      model
        ? 'applyLightmap directional needs a bakeDirectionalLightmap result; bake one, or leave directional out'
        : 'applyLightmap directional draws on glTF PBR models only; leave it out for this target (the flat lightmap)',
    );
  if (target instanceof Material) return onMaterials([target], baked, intensity, response);
  if (isMaterialMesh(target)) {
    const m = target.material;
    return onMaterials(
      Array.isArray(m) ? [...new Set(m as readonly Material[])] : [m as Material],
      baked,
      intensity,
      response,
    );
  }
  if (model)
    return onModel(
      target as PBRModel,
      baked,
      intensity,
      response,
      options.primitives,
      directional ?? (!isLive(baked) && directionalBake(baked)),
      options.ambient ?? 'add',
    );
  if (isCore(target)) return onCore(target, baked, intensity, response, options.uv1);
  return bad('applyLightmap needs a Material, a materials or glTF PBR mesh or a core Mesh; pass one of those');
}

/** Whether a CPU bake carries well-formed `bakeDirectionalLightmap` maps (checked against its size). */
function directionalBake(b: BakedLightmap): boolean {
  const { directionMap: d, directionalMap: c, directionalScale: k, width, height } = b ?? ({} as BakedLightmap);
  if (d === undefined && c === undefined && k === undefined) return false;
  if (
    !(d instanceof Uint8Array) ||
    !(c instanceof Uint8Array) ||
    d.length !== width * height * 4 ||
    c.length !== d.length ||
    !(typeof k === 'number' && k > 0 && Number.isFinite(k))
  )
    bad('applyLightmap got a malformed directional bake; pass a bakeDirectionalLightmap result as it is');
  return true;
}

const isLive = (b: unknown): b is LiveLightmap =>
  !!b && typeof b === 'object' && 'texture' in b && 'device' in b && !('textures' in b);

function cpuBake(b: BakedLightmap): { width: number; height: number; data: Uint8Array; scale: number } {
  const data = b?.textures?.lightmap ?? b?.lightmap,
    { width, height, lightmapScale } = b ?? ({} as BakedLightmap);
  if (
    !(data instanceof Uint8Array) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    data.length !== width * height * 4 ||
    !(lightmapScale > 0) ||
    !Number.isFinite(lightmapScale)
  )
    bad(
      'applyLightmap needs a bake: the result of bakeLightmap, bakeGlobalLightmap, bakeMeshLightmap or a GPULightmapBaker',
    );
  return { width, height, data: data as Uint8Array, scale: lightmapScale };
}

const isMaterialMesh = (t: object): t is MaterialMesh<Material | readonly Material[]> =>
  'primitives' in t && 'material' in t && (t.material instanceof Material || Array.isArray(t.material));
const isModel = (t: object): t is PBRModel => 'primitives' in t && Array.isArray(t.primitives) && 'root' in t;
// A core mesh as `engine.createMesh()` makes it: the public Mesh type does not name its engine, the object holds it.
type CoreMeshOf = CoreMesh & { readonly engine: EngineKernel };
const isCore = (t: object): t is CoreMeshOf =>
  'setGeometry' in t && 'engine' in t && (t as unknown as CoreMesh).material?.data instanceof Float32Array;

function application(
  texture: Texture,
  scale: number,
  off: () => void,
  mesh?: MaterialMesh,
  directional = false,
  live: { intensity: number; set(intensity: number): void; ambient?(value: number): void } = {
    intensity: 1,
    set() {},
  },
): LightmapApplication {
  let done = false,
    intensity = live.intensity,
    ambient = 1;
  const dispose = () => {
    if (done) return;
    done = true;
    off();
    // The texture is this application's own: free its GPU copy (a GPU baker's borrowed texture stays the baker's).
    texture.dispose();
  };
  const level = (value: number, name: string) => {
    if (typeof value !== 'number' || !(value >= 0) || !Number.isFinite(value))
      throw new RangeError(`applyLightmap ${name} must be a finite number 0 or more; pass a nonnegative scale`);
    return value;
  };
  return {
    texture,
    scale,
    directional,
    ...(mesh ? { mesh } : {}),
    get intensity() {
      return intensity;
    },
    set intensity(value: number) {
      live.set((intensity = level(value, 'intensity')));
    },
    get ambient() {
      return ambient;
    },
    set ambient(value: number) {
      level(value, 'ambient');
      if (!live.ambient && value !== 1)
        bad('applyLightmap ambient scales a glTF PBR model only; leave it at 1 for this target');
      live.ambient?.((ambient = value));
    },
    dispose,
    [Symbol.dispose]: dispose,
  };
}

/** One application's lightmap on one material, and what the material held before it. */
interface Layer {
  readonly texture: Texture;
  before: readonly [Material['lightMap'], number, Material['lightMapResponse']];
}
/** Live applications per material, oldest first, so they can be disposed in any order. */
const layers = new WeakMap<Material, Layer[]>();

function onMaterials(
  materials: readonly Material[],
  baked: BakedLightmap | LiveLightmap,
  intensity: number,
  response: 'multiply' | 'lambertian',
): LightmapApplication {
  // Check every material first (the response setter refuses unlit shading), so a refusal leaves all unchanged.
  for (const m of materials)
    if (response === 'lambertian' && !['standard', 'lambert', 'phong'].includes(m.shading))
      bad(
        `applyLightmap 'lambertian' needs lit shading, not '${m.shading}'; use standard, lambert or phong, or 'multiply'`,
      );
  const { texture, intensity: own } = lightmapTexture(baked),
    value = own * intensity,
    mine = materials.map(
      (m): Layer => ({ texture, before: [m.lightMap, m.lightMapIntensity, m.lightMapResponse] as const }),
    );
  materials.forEach((m, i) => {
    m.lightMapResponse = 'multiply';
    m.lightMapIntensity = value;
    m.lightMapResponse = response;
    m.lightMap = texture;
    let stack = layers.get(m);
    if (!stack) layers.set(m, (stack = []));
    stack.push(mine[i]);
  });
  const live = {
    intensity,
    set(next: number) {
      for (const m of materials) if (m.lightMap === texture) m.lightMapIntensity = own * next;
    },
  };
  return application(
    texture,
    response === 'lambertian' ? value / Math.PI : value,
    () =>
      materials.forEach((m, i) => {
        const stack = layers.get(m)!,
          layer = mine[i],
          at = stack.indexOf(layer);
        if (at < 0) return;
        stack.splice(at, 1);
        // A later application is still on: it restores what this one found, so this one's lightmap never returns.
        if (at < stack.length) {
          stack[at].before = layer.before;
          return;
        }
        if (m.lightMap !== texture) return;
        const [map, previous, kind] = layer.before;
        m.lightMap = map;
        m.lightMapResponse = 'multiply';
        m.lightMapIntensity = previous;
        m.lightMapResponse = kind;
      }),
    undefined,
    false,
    live,
  );
}

// The light Material.lightMap adds (features.ts), here from the extension's texture 0 on UV1 (i.uv.zw in both glTF PBR
// shaders) and its factor row 0 (x: the scale).
// The bake is read with textureLoad and filtered here, bilinear and clamped at the atlas edge, so it binds no sampler:
// a glTF PBR material under image lighting, clustered lights and shadows already uses all 16 samplers a stage a
// device may offer (WebGPU's guaranteed and most adapters' only limit), and a 17th failed the draw (Last Train).
const fetchWGSL =
  'fn lmFetch(t:texture_2d<f32>,uv:vec2f)->vec4f{let n=vec2i(textureDimensions(t));let p=uv*vec2f(n)-0.5;' +
  'let b=vec2i(floor(p));let f=p-floor(p);let h=n-1;' +
  'let a=textureLoad(t,clamp(b,vec2i(0),h),0);let c=textureLoad(t,clamp(b+vec2i(1,0),vec2i(0),h),0);' +
  'let d=textureLoad(t,clamp(b+vec2i(0,1),vec2i(0),h),0);let e=textureLoad(t,clamp(b+vec2i(1,1),vec2i(0),h),0);' +
  'return mix(mix(a,c,f.x),mix(d,e,f.x),f.y);}';
const lightWGSL =
  's.emissive+=s.base.rgb*(1-s.metal)*s.occlusion*lmFetch(materialTexture0,i.uv.zw).rgb*materialFactors[0].x;';
// A directional bake (bakeDirectionalLightmap): directionalIrradiance on the GPU. Texture 1 is the main light direction
// (xyz * 0.5 + 0.5), texture 2 the directional colour (times factor y). `n` is the mapped normal and `n0` the vertex
// normal, both on the vertex normal's side (surface() turns them to face the viewer on a back face; the bake lit the
// front). A filtered direction is renormalised; under 1e-3 long (no direct light there) it adds nothing.
const directionalWGSL =
  '{let lmUV=i.uv.zw; let lmE=lmFetch(materialTexture0,lmUV).rgb*materialFactors[0].x;' +
  'let lmD0=lmFetch(materialTexture1,lmUV).xyz*2.0-1.0; let lmL=length(lmD0);' +
  'let lmD=select(vec3f(0),lmD0/max(lmL,0.001),lmL>0.001);' +
  'let lmC=lmFetch(materialTexture2,lmUV).rgb*materialFactors[0].y;' +
  'let lmN0=normalize(i.normal); let lmN=s.n*select(-1.0,1.0,dot(s.n,lmN0)>=0.0);' +
  'let lmLight=max(vec3f(0),lmE+lmC*(max(0.0,dot(lmN,lmD))-max(0.0,dot(lmN0,lmD))));' +
  's.emissive+=s.base.rgb*(1-s.metal)*s.occlusion*lmLight;}';

function onModel(
  model: PBRModel,
  baked: BakedLightmap | LiveLightmap,
  intensity: number,
  response: 'multiply' | 'lambertian',
  which?: readonly (number | PBRPrimitive)[],
  directional = false,
  ambient: 'add' | 'occlude' = 'add',
): LightmapApplication {
  if (ambient !== 'add' && ambient !== 'occlude')
    bad("applyLightmap ambient must be 'add' or 'occlude'; pass one of those or leave it out");
  const occlude = ambient === 'occlude';
  if (occlude) {
    const ao = (baked as BakedLightmap).ao;
    if (isLive(baked) || !(ao instanceof Uint8Array) || ao.length !== baked.width * baked.height * 4)
      bad("applyLightmap ambient 'occlude' needs the bake's sky visibility: a CPU or read GPU bake with its ao");
  }
  if (model.disposed) throw new MargoError('disposed', 'applyLightmap got a disposed model; pass a live PBRModel');
  const device = model.root.engine.gpu;
  if (!device)
    throw new MargoError('unsupported', 'applyLightmap on a glTF PBR model needs WebGPU; use a WebGPU engine');
  const chosen = (which ?? model.primitives).map((p) => {
    const primitive = typeof p === 'number' ? model.primitives[p] : p;
    if (!primitive || !model.primitives.includes(primitive))
      throw new RangeError(
        `applyLightmap primitive ${String(p)} is not one of the model's; pass indices into model.primitives`,
      );
    if (primitive.material.extension)
      bad(
        'applyLightmap cannot add to a glTF PBR material that already has a material extension (clearcoat, a custom one); light that model with Material.lightMap on a createMesh mesh',
      );
    return primitive;
  });
  const recorded = isLive(baked) ? undefined : baked.fingerprint;
  if (recorded !== undefined) {
    const now = lightmapFingerprint(
      model,
      chosen.map((p) => model.primitives.indexOf(p)),
    );
    if (now !== recorded) {
      const nodes = (model as { asset?: { doc?: { nodes?: readonly { name?: string }[] } } }).asset?.doc?.nodes;
      const names = [...new Set(chosen.map((p) => nodes?.[p.nodeIndex]?.name || `node ${p.nodeIndex}`))].join(', ');
      throw new MargoError(
        'state',
        `applyLightmap: the bake was made from other geometry than ${names} has now (bake ${recorded}, model ${now}); bake it again from the model as it is`,
      );
    }
  }
  if (isLive(baked)) sameDevice(baked, device);
  const { texture, intensity: own } = lightmapTexture(baked),
    toLight = intensity / (response === 'lambertian' ? Math.PI : 1),
    scale = own * toLight,
    engine = model.root.engine,
    cpu = baked as BakedLightmap,
    // The direction and directional colour maps of a directional bake, linear RGBA8 like the lightmap.
    maps = [...(directional ? [cpu.directionMap!, cpu.directionalMap!] : []), ...(occlude ? [cpu.ao!] : [])].map(
      (data) => new Texture({ width: cpu.width, height: cpu.height, data }, black),
    );
  // A chart's light ends at the atlas edge: clamp there, as for the imported bake.
  for (const t of [texture, ...maps]) t.wrapS = t.wrapT = 'clamp';
  // WebGPU objects are valid only with the device that made them, and a lost device makes all of them unusable (W3C
  // WebGPU, "valid to use with", section 3.2.1, and "lose the device", section 3.5.2). A device restore brings a new
  // device and the model derives its draws again, reading `textures`: it gets a view and sampler made on the device
  // drawing now. A CPU bake uploads again from its pixels (`Texture` keeps one copy per device). A live bake's texture
  // is its baker's device's and went with it: on a restored device the model draws no baked light (a 1 x 1 black
  // texture) until a new baker, made on `engine.gpu`, is applied.
  let dark: Texture | undefined,
    bound: { device: GPUDevice; textures: readonly MaterialExtensionTexture[] } | undefined;
  const bind = (gpu: GPUDevice): readonly MaterialExtensionTexture[] => {
    const source =
      isLive(baked) && baked.device !== gpu
        ? (dark ??= new Texture({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }, black))
        : texture;
    return [source, ...maps].map((t) => {
      const [view] = t.bind(gpu, false) ?? bad('applyLightmap could not bind its lightmap; apply it on a live engine');
      return { view };
    });
  };
  const factors = new Float32Array([scale, directional ? cpu.directionalScale! * toLight : 0, 1, 0]);
  const extension: MaterialExtension = {
    wgsl: directional ? directionalWGSL : lightWGSL,
    declarations: fetchWGSL,
    // The live ambient on these primitives: times the bake's sky visibility for 'occlude', times factor z (live).
    ambient: occlude
      ? `materialAmbient*=lmFetch(materialTexture${directional ? 3 : 1},i.uv.zw).r*materialFactors[0].z;`
      : 'materialAmbient*=materialFactors[0].z;',
    factors,
    get textures() {
      const gpu = engine.gpu ?? device;
      if (bound?.device !== gpu) bound = { device: gpu, textures: bind(gpu) };
      return bound.textures;
    },
  };
  const copies = new Map<PBRMaterial, PBRMaterial>(),
    restore = new Map<PBRPrimitive, [PBRMaterial, PBRMaterial]>();
  for (const primitive of new Set(chosen)) {
    const original = primitive.material;
    let copy = copies.get(original);
    if (!copy) copies.set(original, (copy = { ...original, extension }));
    restore.set(primitive, [original, copy]);
    primitive.material = copy;
  }
  let unsubscribe: (() => void) | undefined;
  const off = () => {
    unsubscribe?.();
    for (const [primitive, [original, copy]] of restore) if (primitive.material === copy) primitive.material = original;
    restore.clear();
    bound = undefined;
    dark?.dispose();
    for (const t of maps) t.dispose();
  };
  const app = application(texture, scale, off, undefined, directional, {
    intensity,
    set(next) {
      factors[0] = own * (next / (response === 'lambertian' ? Math.PI : 1));
      if (directional) factors[1] = cpu.directionalScale! * (next / (response === 'lambertian' ? Math.PI : 1));
    },
    ambient(value) {
      factors[2] = value;
    },
  });
  unsubscribe = model.onDispose(() => app.dispose());
  return app;
}

function sameDevice(live: LiveLightmap, device: GPUDevice): LiveLightmap {
  if (live.device !== device)
    throw new MargoError(
      'unsupported',
      "applyLightmap got a GPULightmapBaker on another GPUDevice; create the baker with the engine's device (engine.gpu)",
    );
  return live;
}

function onCore(
  mesh: CoreMeshOf,
  baked: BakedLightmap | LiveLightmap,
  intensity: number,
  response: 'multiply' | 'lambertian',
  uv1?: ArrayLike<number>,
): LightmapApplication {
  mesh.check();
  const geometry = mesh.geometry;
  if (!geometry || !geometry.indices.length)
    bad('applyLightmap needs a core mesh with geometry; set its geometry first');
  const { vertices, indices } = geometry!,
    count = vertices.length / 6;
  if (!uv1 || typeof uv1 !== 'object' || uv1.length !== count * 2)
    bad(
      `applyLightmap on a core mesh needs options.uv1 with 2 floats per vertex (${count * 2}); pass the lightmap UVs`,
    );
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++)
    for (let a = 0; a < 3; a++) {
      positions[i * 3 + a] = vertices[i * 6 + a];
      normals[i * 3 + a] = vertices[i * 6 + 3 + a];
    }
  const d = mesh.material.data,
    material = new PbrMaterial({
      color: [d[0], d[1], d[2]],
      roughness: d[4],
      metalness: d[5],
      doubleSided: d[6] > 0,
    });
  const stand = createMesh(mesh.engine, { positions, normals, indices, uvs1: uv1 }, material),
    lit = onMaterials([material], baked, intensity, response);
  // The materials mesh's root is core's Mesh class; the public Mesh type is its interface.
  try {
    stand.root.setParent(mesh as unknown as Parameters<typeof stand.root.setParent>[0]);
  } catch (error) {
    // A core mesh in another scene than the stand-in's: leave everything as it was.
    lit.dispose();
    stand.destroy();
    throw error;
  }
  mesh.setGeometry(null);
  return application(
    lit.texture,
    lit.scale,
    () => {
      lit.dispose();
      stand.destroy();
      if (alive(mesh) && mesh.geometry === null) mesh.setGeometry(geometry);
    },
    stand,
    false,
    {
      intensity,
      set(next) {
        lit.intensity = next;
      },
    },
  );
}

/** Whether a core mesh (and its engine) is still live: `check()` throws once either is disposed. */
function alive(mesh: CoreMesh): boolean {
  try {
    mesh.check();
    return true;
  } catch {
    return false;
  }
}

/** Options of {@link applyInstancedLightmap}: those of `applyLightmap` that apply to instanced materials meshes. */
export interface ApplyInstancedLightmapOptions {
  /** Multiplies the bake's own scale, 0 or more. Live through `uniforms.scale`. Default 1. */
  intensity?: number;
  /** As `applyLightmap`'s: 'lambertian' divides by pi. Default 'lambertian' for a physical bake, else 'multiply'. */
  response?: 'multiply' | 'lambertian';
}

/** What {@link applyInstancedLightmap} returns: the per-instance lightmap as it is drawn, until `dispose()`. */
export interface InstancedLightmapApplication {
  /** The atlas texture drawn (linear, clamped, no mipmaps). */
  readonly texture: Texture;
  /** The scale applied to the atlas RGB, response included. */
  readonly scale: number;
  /** The material feature that draws it, added to each target material's `features` (on a model: the first part's). */
  readonly plugin: MaterialPlugin<{ scale: number }>;
  /** The per-instance rects (`rect`, vec4f: scale u, scale v, offset u, offset v), live: edit and `update()`. */
  readonly rects: InstanceAttributes<{ rect: 'vec4f' }>;
  /**
   * Each primitive's plugin and rects on a glTF model (one entry, with no `primitive`, on materials targets); `plugin`
   * and `rects` above are the first.
   */
  readonly parts: readonly {
    readonly primitive?: PBRPrimitive;
    readonly plugin: MaterialPlugin<{ scale: number }>;
    readonly rects: InstanceAttributes<{ rect: 'vec4f' }>;
  }[];
  /** Takes it off the materials and frees the atlas texture and the rects' buffers. Repeatable. */
  dispose(): void;
  [Symbol.dispose](): void;
}

let pluginCount = 0;

/** Options of {@link modelInstanceAtlas}: the tile layout, and which instanced primitives. */
export interface ModelInstanceAtlasOptions extends InstanceAtlasOptions {
  /** Primitives to lay out, as indices into `model.primitives` or the primitives. Default every instanced one. */
  primitives?: readonly (number | PBRPrimitive)[];
}

/** What {@link modelInstanceAtlas} returns: an `instanceAtlas` for every instanced primitive of a model at once. */
export interface ModelInstanceAtlas {
  /** Every instance of every chosen primitive, in world space, UV1 in its own tile: bake this. */
  mesh: LightmapMesh;
  width: number;
  height: number;
  /** 4 floats per instance (scale u, scale v, offset u, offset v), the primitives' instances in order. */
  rects: Float32Array;
  /** Instances in all. */
  count: number;
  /** Each primitive, its first instance in `rects`, its instances and its triangles. */
  primitives: readonly { primitive: PBRPrimitive; first: number; count: number; triangles: number }[];
}

/**
 * Lays out a per-instance lightmap atlas for a loaded glTF model's instanced primitives (`EXT_mesh_gpu_instancing`
 * read with gltf/pbr's `instancing`, or any `primitive.instances`): each drawn instance gets its own tile, and its copy
 * of the primitive's triangles (positions, normals and TEXCOORD_1) sits where it draws, node world matrix times
 * instance matrix. Node matrices are the engine's after its latest frame: draw the model once after loading it, and
 * lay out again after moving it. Bake `atlas.mesh`, then draw it with `applyInstancedLightmap(model, baked, atlas)`.
 */
export function modelInstanceAtlas(model: PBRModel, options: ModelInstanceAtlasOptions = {}): ModelInstanceAtlas {
  if (!model || !isModel(model)) bad('modelInstanceAtlas needs a loaded glTF PBR model; pass what gltf/pbr loaded');
  if (model.disposed) throw new MargoError('disposed', 'modelInstanceAtlas got a disposed model; pass a live one');
  const engine = model.root.engine,
    chosen = (options.primitives ?? model.primitives.filter((p) => p.instances)).map((p) => {
      const primitive = typeof p === 'number' ? model.primitives[p] : p;
      if (!primitive || !model.primitives.includes(primitive) || !primitive.instances || primitive.topology)
        throw new RangeError(
          `modelInstanceAtlas primitive ${String(p)} is not an instanced triangle primitive of the model; pass one`,
        );
      return primitive;
    });
  if (!chosen.length) bad('modelInstanceAtlas found no instanced primitive; load the file with gltf/pbr instancing');
  const parts = chosen.map((primitive, k) => {
    const node = meshWorldMatrix(engine, primitive.node);
    if (!node) bad(`modelInstanceAtlas primitive ${k}'s node is hidden or removed; show it, or leave it out`);
    // gltf/pbr's vertex: position (0 to 2), normal (4 to 6), UV0 (12, 13) and UV1 (14, 15) of 20 floats.
    const v = primitive.vertices,
      n = v.length / 20,
      positions = new Float32Array(n * 3),
      normals = new Float32Array(n * 3),
      uv1 = new Float32Array(n * 2),
      instances = primitive.instances!,
      matrices = new Float32Array(instances.count * 16),
      own = new Float32Array(16);
    for (let i = 0; i < n; i++) {
      positions.set(v.subarray(i * 20, i * 20 + 3), i * 3);
      normals.set(v.subarray(i * 20 + 4, i * 20 + 7), i * 3);
      uv1.set(v.subarray(i * 20 + 14, i * 20 + 16), i * 2);
    }
    for (let i = 0; i < instances.count; i++) {
      instances.getMatrixAt(i, own);
      // World = node x instance, column-major.
      for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++) {
          let sum = 0;
          for (let k2 = 0; k2 < 4; k2++) sum += node![k2 * 4 + r] * own[c * 4 + k2];
          matrices[i * 16 + c * 4 + r] = sum;
        }
    }
    return { mesh: { positions, normals, uv1, indices: primitive.indices }, matrices, label: `primitive ${k}` };
  });
  const atlas = layoutInstances('modelInstanceAtlas', parts, options);
  return {
    mesh: atlas.mesh,
    width: atlas.width,
    height: atlas.height,
    rects: atlas.rects,
    count: atlas.count,
    primitives: chosen.map((primitive, k) => ({
      primitive,
      first: atlas.first[k],
      count: primitive.instances!.count,
      triangles: atlas.triangles[k],
    })),
  };
}

/** One material plugin and its per-instance rects, drawing `texture` at `scale`. */
function instancedPlugin(texture: Texture, scale: number, rects: ArrayLike<number>) {
  const name = `lightmapInstanced${++pluginCount}`,
    data = instanceAttributes(rects.length / 4, { rect: 'vec4f' });
  data.setBuffer('rect', rects);
  // The light Material.lightMap adds, read at the instance's own place in the atlas. textureSample stays in uniform
  // control flow (an instance without a rect, scale 0, is masked after the sample).
  const plugin = materialPlugin({
    name,
    uniforms: { scale },
    textures: { atlas: texture },
    instanceAttributes: data,
    surface:
      `let ${name}R=${name}_rect; let ${name}E=textureSample(${name}_atlas,${name}_atlasSampler,i.uv.zw*${name}R.xy+${name}R.zw).rgb;` +
      `s.emissive+=s.base.rgb*(1.0-s.metal)*s.occlusion*${name}E*${name}.scale*select(0.0,1.0,${name}R.x>0.0);`,
  });
  return { plugin, rects: data };
}

/**
 * Draws a per-instance lightmap atlas, still one instanced draw per mesh: instance `i` reads the atlas at its own
 * `uv1 * scale + offset`, fetched by instance index (materials' `instanceAttributes`) by a material plugin. Targets:
 *
 * - a `createInstancedMesh` mesh or a materials `Material`, with `instanceAtlas` rects (4 floats per instance): the
 *   plugin joins each material's `features`;
 * - a loaded glTF PBR model, with its `modelInstanceAtlas`: each laid-out primitive draws its own copy of its
 *   material record (colours, factors and maps shared, so live edits show) with the plugin installed on it, so
 *   primitives that shared a material keep their own rects. No other wiring.
 *
 * The light added is `applyLightmap`'s. Instances past the rects draw no baked light. `dispose()` restores all.
 */
export function applyInstancedLightmap(
  target: Material | MaterialMesh<Material | readonly Material[]> | PBRModel,
  baked: BakedLightmap | LiveLightmap,
  layout: ArrayLike<number> | ModelInstanceAtlas,
  options: ApplyInstancedLightmapOptions = {},
): InstancedLightmapApplication {
  const { intensity = 1, response = baked?.radiometry === 'physical' ? 'lambertian' : 'multiply' } = options ?? {};
  if (typeof intensity !== 'number' || !(intensity >= 0) || !Number.isFinite(intensity))
    throw new RangeError(
      'applyInstancedLightmap intensity must be a finite number 0 or more; pass a nonnegative scale',
    );
  if (response !== 'multiply' && response !== 'lambertian')
    throw new TypeError("applyInstancedLightmap response must be 'multiply' or 'lambertian'; pass one of those");
  const model =
      !!target &&
      typeof target === 'object' &&
      !(target instanceof Material) &&
      !isMaterialMesh(target) &&
      isModel(target),
    atlas = layout as ModelInstanceAtlas,
    rects = model ? atlas?.rects : (layout as ArrayLike<number>),
    count = (rects?.length ?? 0) / 4;
  if (!Number.isInteger(count) || count < 1 || !Array.from(rects).every((v) => Number.isFinite(v)))
    throw new RangeError(
      'applyInstancedLightmap rects must hold 4 finite floats per instance; pass instanceAtlas rects or a modelInstanceAtlas',
    );
  if (model) {
    const m = target as PBRModel;
    if (m.disposed) throw new MargoError('disposed', 'applyInstancedLightmap got a disposed model; pass a live one');
    if (
      !Array.isArray(atlas.primitives) ||
      atlas.primitives.some((e) => !m.primitives.includes(e?.primitive) || e.first + e.count > count || !(e.count >= 1))
    )
      bad(
        'applyInstancedLightmap on a model needs its own modelInstanceAtlas; lay it out with modelInstanceAtlas(model)',
      );
  }
  const mesh = target as MaterialMesh<Material | readonly Material[]>,
    materials: Material[] = model
      ? []
      : target instanceof Material
        ? [target]
        : target && typeof target === 'object' && isMaterialMesh(target)
          ? [...new Set(Array.isArray(mesh.material) ? (mesh.material as Material[]) : [mesh.material as Material])]
          : bad(
              'applyInstancedLightmap needs a materials Material, a createInstancedMesh mesh or a glTF PBR model; pass one of those',
            );
  const { texture, intensity: own } = lightmapTexture(baked),
    scale = (own * intensity) / (response === 'lambertian' ? Math.PI : 1);
  texture.wrapS = texture.wrapT = 'clamp';
  const all = Float32Array.from(rects),
    parts: {
      primitive?: PBRPrimitive;
      plugin: MaterialPlugin<{ scale: number }>;
      rects: InstanceAttributes<{ rect: 'vec4f' }>;
    }[] = model
      ? atlas.primitives.map((e) => ({
          primitive: e.primitive,
          ...instancedPlugin(texture, scale, all.subarray(e.first * 4, (e.first + e.count) * 4)),
        }))
      : [instancedPlugin(texture, scale, all)],
    restore: [PBRPrimitive, PBRMaterial, PBRMaterial][] = [];
  let installed: { dispose(): void } | undefined, unsubscribe: (() => void) | undefined;
  if (model) {
    // A copy of each primitive's record, so its rects are its own (a material's instance values are shared by all that
    // draw it), with the plugin installed on the copy only.
    for (const { primitive } of parts as { primitive: PBRPrimitive }[]) {
      const original = primitive.material,
        copy = { ...original };
      restore.push([primitive, original, copy]);
      primitive.material = copy;
    }
    try {
      installed = installModelFeatures(
        target as PBRModel,
        parts.map(({ plugin }, k) => [restore[k][2], [plugin]] as const),
      );
    } catch (error) {
      for (const [primitive, original] of restore) primitive.material = original;
      for (const p of parts) p.rects.dispose();
      texture.dispose();
      throw error;
    }
  } else for (const m of materials) m.features = [...m.features, parts[0].plugin];
  let done = false;
  const dispose = () => {
    if (done) return;
    done = true;
    unsubscribe?.();
    installed?.dispose();
    for (const [primitive, original, copy] of restore) if (primitive.material === copy) primitive.material = original;
    for (const m of materials)
      if (m.features.includes(parts[0].plugin)) m.features = m.features.filter((f: unknown) => f !== parts[0].plugin);
    for (const p of parts) p.rects.dispose();
    texture.dispose();
  };
  if (model) unsubscribe = (target as PBRModel).onDispose(dispose);
  return {
    texture,
    scale,
    plugin: parts[0].plugin,
    rects: parts[0].rects,
    parts: parts.map(({ primitive, plugin, rects }) => ({ primitive, plugin, rects })),
    dispose,
    [Symbol.dispose]: dispose,
  };
}

// A bake file: a 40-byte little-endian header (the last 8 bytes the geometry's fingerprint, since version 2), then the
// RGBA8 lightmap and, for a directional bake, its direction and directional colour maps (Khronos, "glTF 2.0", the byte
// order of GLB; the layout is Margo's own).
const FILE_MAGIC = 0x4d4c474d; // "MGLM" read as bytes M G L M
const FILE_VERSION = 2;
const FILE_HEADER = 40;
const FINGERPRINT = /^[0-9a-f]{16}$/;

/** A source of geometry: a loaded glTF model's primitives (80-byte vertices: position at float 0, UV1 at float 14). */
export interface FingerprintModel {
  readonly primitives: readonly { readonly vertices: Float32Array; readonly indices: Uint32Array }[];
}

/**
 * A fingerprint of the geometry a bake is laid on: 16 hex digits hashing, in order, each mesh's vertex count, positions,
 * lightmap UVs (UV1) and indices, as their exact 32-bit values. For a glTF PBR model pass the model and the indices of
 * the primitives the bake covers (`modelLightmapMeshes`'s `primitives`, in that order; default all), hashed in the
 * primitives' own space so the model may stand anywhere; for a `LightmapMesh` pass the mesh. Two 32-bit FNV-1a lanes
 * with different seeds and multipliers (Fowler, Noll and Vo, "The FNV Non-Cryptographic Hash Algorithm", IETF
 * draft-eastlake-fnv, 2019): a guard against a changed mesh, not a cryptographic hash.
 * @throws RangeError for a primitive index the model does not have, TypeError for anything else.
 */
export function lightmapFingerprint(source: FingerprintModel | LightmapMesh, primitives?: readonly number[]): string {
  let a = 0x811c9dc5,
    b = 0x9747b28c;
  const word = (w: number) => {
    a = Math.imul(a ^ w, 0x01000193);
    b = Math.imul(b ^ w, 0x5bd1e995);
    b ^= b >>> 15;
  };
  const bits = new Uint32Array(1),
    float = new Float32Array(bits.buffer);
  const value = (x: number) => {
    float[0] = x;
    word(bits[0]);
  };
  if (source && 'primitives' in source && Array.isArray(source.primitives)) {
    const list = primitives ?? source.primitives.map((_, i) => i);
    for (const i of list) {
      const p = source.primitives[i];
      if (!Number.isInteger(i) || !p)
        throw new RangeError(`lightmapFingerprint primitive ${i} is not one of the model's`);
      const count = p.vertices.length / 20;
      word(count);
      for (let v = 0; v < count; v++) for (const k of [0, 1, 2, 14, 15]) value(p.vertices[v * 20 + k]);
      word(p.indices.length);
      for (const x of p.indices) word(x);
    }
  } else if (
    source &&
    'positions' in source &&
    source.positions instanceof Float32Array &&
    source.uv1 instanceof Float32Array
  ) {
    const count = source.positions.length / 3;
    word(count);
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < 3; k++) value(source.positions[v * 3 + k]);
      value(source.uv1[v * 2]);
      value(source.uv1[v * 2 + 1]);
    }
    const ix = source.indices ?? Uint32Array.from({ length: count }, (_, i) => i);
    word(ix.length);
    for (const x of ix) word(x);
  } else bad('lightmapFingerprint needs a loaded glTF PBR model (and primitive indices) or a LightmapMesh');
  const hex = (h: number) => (h >>> 0).toString(16).padStart(8, '0');
  return hex(a) + hex(b);
}

/**
 * Writes a CPU bake (`bakeMeshLightmap`, `GPULightmapBaker.read`, `bakeDirectionalLightmap`, `denoiseMeshLightmap`, or
 * a quad atlas) as bytes to keep in a file next to the model, so a player draws it with {@link decodeLightmap} and
 * {@link applyLightmap} instead of baking at load. It keeps what drawing needs: the size, the RGBA8 lightmap and its
 * scale, the radiometry, a directional bake's two maps and scale, and the sky visibility (`ao`) that
 * `ambient: 'occlude'` reads, and the fingerprint of the geometry it was baked on (`baked.fingerprint`, which it
 * needs: set it to {@link lightmapFingerprint} of what was baked). The HDR irradiance and texel records are left out
 * (bake again to change the light).
 * @throws TypeError for a bake without a fingerprint.
 */
export function encodeLightmap(baked: BakedLightmap): Uint8Array {
  if (typeof baked?.fingerprint !== 'string' || !FINGERPRINT.test(baked.fingerprint))
    bad(
      'encodeLightmap needs the geometry the bake was laid on: set bake.fingerprint = lightmapFingerprint(model, primitives) (or of the baked mesh)',
    );
  const { width, height, data, scale } = cpuBake(baked),
    directional = directionalBake(baked),
    texels = width * height * 4,
    withAO = baked.ao instanceof Uint8Array && baked.ao.length === texels,
    bytes = new Uint8Array(FILE_HEADER + texels * ((directional ? 3 : 1) + (withAO ? 1 : 0))),
    view = new DataView(bytes.buffer);
  view.setUint32(0, FILE_MAGIC, true);
  view.setUint32(4, FILE_VERSION, true);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  const ao = baked.ao instanceof Uint8Array && baked.ao.length === texels ? baked.ao : undefined;
  view.setUint32(16, (baked.radiometry === 'physical' ? 1 : 0) | (directional ? 2 : 0) | (ao ? 4 : 0), true);
  view.setFloat64(20, scale, true);
  if (directional) view.setFloat32(28, baked.directionalScale!, true);
  view.setUint32(32, Number.parseInt(baked.fingerprint!.slice(0, 8), 16), true);
  view.setUint32(36, Number.parseInt(baked.fingerprint!.slice(8), 16), true);
  bytes.set(data, FILE_HEADER);
  if (directional) {
    bytes.set(baked.directionMap!, FILE_HEADER + texels);
    bytes.set(baked.directionalMap!, FILE_HEADER + 2 * texels);
  }
  if (ao) bytes.set(ao, FILE_HEADER + texels * (directional ? 3 : 1));
  return bytes;
}

/**
 * Reads bytes {@link encodeLightmap} wrote back into a bake that {@link applyLightmap} and {@link lightmapTexture} draw,
 * with the fingerprint of the geometry it was baked on (`applyLightmap` checks it on a glTF PBR model).
 * @throws RangeError for bytes that are not a whole bake file.
 * @throws MargoError `state` for a file written before bakes kept their geometry's fingerprint (version 1): bake again.
 */
export function decodeLightmap(bytes: ArrayBuffer | ArrayBufferView): BakedLightmap {
  const u8 =
    bytes instanceof ArrayBuffer
      ? new Uint8Array(bytes)
      : ArrayBuffer.isView(bytes)
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : bad('decodeLightmap needs the bytes encodeLightmap wrote; pass an ArrayBuffer or a Uint8Array');
  const refuse = (why: string): never => {
    throw new RangeError(`decodeLightmap: ${why}; pass the bytes encodeLightmap wrote, whole`);
  };
  if (u8.length < 32) refuse('the file is shorter than its header');
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (view.getUint32(0, true) !== FILE_MAGIC) refuse('this is not a Margo lightmap file');
  if (view.getUint32(4, true) === 1)
    throw new MargoError(
      'state',
      'decodeLightmap: this bake was written before bakes kept the fingerprint of the geometry they were baked on (version 1), so it cannot be checked against the model; bake it again',
    );
  if (view.getUint32(4, true) !== FILE_VERSION) refuse(`version ${view.getUint32(4, true)} is not ${FILE_VERSION}`);
  if (u8.length < FILE_HEADER) refuse('the file is shorter than its header');
  const width = view.getUint32(8, true),
    height = view.getUint32(12, true),
    flags = view.getUint32(16, true),
    lightmapScale = view.getFloat64(20, true),
    directional = (flags & 2) !== 0,
    texels = width * height * 4;
  if (!(width >= 1 && height >= 1 && width <= 16384 && height <= 16384))
    refuse(`its size ${width} x ${height} is out of range`);
  if (!(lightmapScale > 0 && Number.isFinite(lightmapScale))) refuse('its scale is not a positive number');
  const withAO = (flags & 4) !== 0;
  if (u8.length !== FILE_HEADER + texels * ((directional ? 3 : 1) + (withAO ? 1 : 0)))
    refuse('its length does not match its size');
  const baked: BakedLightmap = {
    width,
    height,
    lightmap: u8.slice(FILE_HEADER, FILE_HEADER + texels),
    lightmapScale,
    ...(flags & 1 ? { radiometry: 'physical' as const } : {}),
    fingerprint: [32, 36].map((at) => view.getUint32(at, true).toString(16).padStart(8, '0')).join(''),
  };
  if (directional) {
    baked.directionMap = u8.slice(FILE_HEADER + texels, FILE_HEADER + 2 * texels);
    baked.directionalMap = u8.slice(FILE_HEADER + 2 * texels, FILE_HEADER + 3 * texels);
    baked.directionalScale = view.getFloat32(28, true);
  }
  if (withAO) {
    const at = FILE_HEADER + texels * (directional ? 3 : 1);
    baked.ao = u8.slice(at, at + texels);
  }
  return baked;
}
