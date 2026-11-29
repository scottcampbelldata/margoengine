// Character Creator's material json: the file Reallusion's Character Creator writes beside its FBX (`<name>.json`),
// holding what the FBX has no slot for. Its layout is read from such files (vendor format, no published spec):
// `<name>.Object.<name>.Meshes.<mesh>.Materials.<material>` with `Textures` (Base Color, Normal, Roughness, Metallic, AO,
// Opacity: a `Texture Path` relative to the json and a `Strength` in percent), `Two Side`, and a `Custom Shader` with
// its `Shader Name` and `Variable` numbers. Paths without a folder are the images the FBX embeds, which the base reader
// already took; the others are the maps Character Creator exported next to it.
// What lands where, as glTF 2.0 holds it (Khronos, glTF 2.0 Specification, 2021, section 3.9): roughness in green and
// metalness in blue of one image, ambient occlusion in red with its strength. The eye occlusion (`RLEyeOcclusion`) is a
// clear shell over the eyeball that Character Creator's shader darkens along the lids, so the eye sits in its socket: the
// ambient occlusion of the eyeball by the lids and lashes, which film eye rendering draws as a soft gradient on such a
// shell (Jimenez, von der Pahlen et al., "Next-Generation Character Rendering", GDC 2013; ambient occlusion after Zhukov,
// Iones and Kronin, "An Ambient Light Illumination Model", EGWR 1998). Its numbers are read by their names: per edge of
// the opening (top, bottom, inner and outer corner) the shadow's width as a share of the eye, its `Range` the share of
// that width that fades, its `Arc` how much the width follows the lid's curve; `Shadow Strength` and `Shadow Color` the
// darkening, a second, narrower `Shadow2` under the top lid. glTF blends over the eye rather than multiplying it, so a
// colour c at strength s is the darkening s (1 - luminance(c)) with the darker colour on top. The tear line
// (`RLEyeTearline`) is the wet strip on the lower lid: clear, with its `_Roughness`, so it shows as a glint.
// Skin (`RLHead`, `RLSkin`) carries a micro normal map, pores and fine wrinkles tiled `MicroNormal Tiling` times at
// `MicroNormal Strength` where its `MicroNormalMask` allows, and a `Micro Roughness Scale` that Character Creator adds to
// the roughness of the whole material (Reallusion, Character Creator 4 manual, "Digital Human Shader > Head >
// Roughness"). The micro normals are a fraction of a millimetre across, far below a pixel at any film distance, so what
// they do on screen is widen the highlight: the slopes they add widen the microfacet distribution by their variance,
// alpha'^2 = alpha^2 + sigma_x^2 + sigma_y^2 (LEAN mapping, Olano and Baker, "LEAN Mapping", I3D 2010; Toksvig,
// "Mipmapping Normal Maps", JGT 2005; Beckmann's alpha^2 is twice the slope variance per axis). Without it the skin
// keeps the sheen of the bare roughness map, a smooth oiled film in sunlight; measured faces keep a narrow sheen only
// where sebum gathers, the nose and forehead, the nose smoothest (Weyrich et al., "Analysis of Human Faces using a
// Measurement-Based Skin Reflectance Model", SIGGRAPH 2006, section 7). The head shader also scales roughness per region of
// the face (`Nose`, `Mouth`, `UpperLid`, `InnerLid`, `Cheek`, `Forehead`, `UpperLip`, `Chin`, `Ear`, `Neck` `Roughness
// Scale`), each over a channel of its region masks (`Nose Mouth UpperInnerLid Mask` red to alpha, `Cheek Fore UpperLip Chin
// Mask`, `Ear Neck Mask`), and `Unmasked Roughness Scale` where no mask reaches; the body's `RLSkin` the same over the four
// channels of its `RGBA Area Mask` (Reallusion, Character Creator 4 manual, "Digital Human Shader > Head > Roughness"). A
// wet upper lid (UpperLid -0.3 on a CC default head) keeps its sheen as the measured lid margin does, where the rest of
// the face is drier (Weyrich et al. 2006).
import { parseTGA } from '@margoengine/decoders/tga';
import { decodeJPEG } from '@margoengine/exporters/jpeg-read';
import { encodePNG } from '@margoengine/exporters/capture';
import type { ExportNode, MaterialData, TextureData } from '@margoengine/exporters';
import { decodePNG } from '@margoengine/decoders/png';
import type { ExtensionHooks, FBXExtension, MaterialRead } from './extension.js';
import { id, objectName } from './document.js';
import { composeTRS, inverse, multiply, transformNormal, transformPoint } from './math.js';
import type { MeshBinding, SceneContext } from './scene.js';
import { anchorLidShadow } from './eye-margin.js';

export { anchorLidShadow, type LidMargin, type MarginMesh, type MarginShell } from './eye-margin.js';

/** One material of the json, as Character Creator writes it. */
interface CCMaterial {
  'Two Side'?: boolean;
  Textures?: Record<string, { 'Texture Path'?: string; Strength?: number } | undefined>;
  'Custom Shader'?: {
    'Shader Name'?: string;
    Variable?: Record<string, unknown>;
    Image?: Record<string, { 'Texture Path'?: string } | undefined>;
  };
}
/** Options of {@link characterCreator}. */
export interface CharacterCreatorOptions {
  /** Where the json's relative texture paths start: the json's own URL. Default the page's location, if any. */
  base?: string | URL;
  /** Reads one exported map; nothing when it is missing. Default `fetch` of the path against `base`. */
  read?: (url: string, signal?: AbortSignal) => Promise<Uint8Array | undefined>;
  /** Stops the map reads. */
  signal?: AbortSignal;
  /**
   * The FBX file's name without its extension. With it, a skin material (`Std_Skin_*`) the json does not name, or every
   * one of them when there is no json, takes the detail maps Character Creator exports beside the FBX by its folder
   * layout, `textures/<name>/<object>/<mesh>/<material>/<material>_<kind>` (the object being `<name>` for the character's
   * own meshes and the mesh itself for an accessory), with `base` the FBX's folder: the normal blend map (`NBMap`), the
   * cavity map (`Cavitymap`), the micro normal (`MicroN`) and its mask (`MicroNMask`). Default none.
   */
  name?: string;
}
type Pixels = { width: number; height: number; data: Uint8Array };

const fetchBytes = async (url: string, signal?: AbortSignal): Promise<Uint8Array | undefined> => {
  const response = await fetch(url, { signal });
  return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
};
const kind = (b: Uint8Array): TextureData['mimeType'] | undefined =>
  b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : undefined;
const decode = (t: TextureData): Pixels =>
  (t.mimeType === 'image/png' ? decodePNG(t.image) : decodeJPEG(t.image)) as Pixels;
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const unit = (v: number): number => Math.min(1, Math.max(0, v));
/** sRGB 0 to 255 to linear (IEC 61966-2-1). */
const linear = (c: number): number => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const rgb = (v: unknown, fallback: readonly number[]): number[] =>
  Array.isArray(v) && v.length >= 3 && v.every((c) => typeof c === 'number')
    ? v.slice(0, 3).map(linear)
    : fallback.map(linear);
const luminance = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const smooth = (a: number, b: number, x: number): number => {
  const t = b > a ? unit((x - a) / (b - a)) : x < a ? 0 : 1;
  return t * t * (3 - 2 * t);
};

/** Every material of the json by name. Throws on something that is not Character Creator's json. */
function materialsOf(json: unknown): Map<string, CCMaterial> {
  const out = new Map<string, CCMaterial>(),
    roots = json && typeof json === 'object' ? Object.values(json as Record<string, unknown>) : [];
  for (const root of roots) {
    const objects = (root as { Object?: Record<string, { Meshes?: Record<string, { Materials?: object }> }> })?.Object;
    for (const object of Object.values(objects ?? {}))
      for (const mesh of Object.values(object?.Meshes ?? {}))
        for (const [name, material] of Object.entries(mesh?.Materials ?? {}))
          if (material && typeof material === 'object') out.set(name, material as CCMaterial);
  }
  if (!out.size)
    throw new TypeError(
      'Character Creator json has no materials; pass the .json Character Creator wrote beside the FBX',
    );
  return out;
}

/**
 * The eye occlusion's opacity over its shell, `width` by `height` in the glTF UVs of Character Creator's shell: v 0 at
 * the top lid and 1 at the bottom, u 0 at the outer corner and 1 at the inner (tear duct) corner, both eyes alike.
 */
export function eyeOcclusionAlpha(
  variables: Record<string, unknown> = {},
  width = 128,
  height = 64,
): { width: number; height: number; data: Uint8Array } {
  const v = (name: string, fallback: number) => num(variables[name], fallback),
    edge = (d: number, w: number, range: number) => (w > 0 ? 1 - smooth(w * (1 - unit(range)), w, d) : 0),
    arc = (u: number, power: number) => (power > 0 ? Math.sin(Math.PI * u) ** power : 1),
    first = rgb(variables['Shadow Color'], [178, 126, 109]),
    second = rgb(variables['Shadow2 Color'], [60, 41, 36]),
    s1 = unit(v('Shadow Strength', 0.5)) * (1 - luminance(first)),
    s2 = unit(v('Shadow2 Strength', 0.41)) * (1 - luminance(second)),
    data = new Uint8Array(width * height * 4),
    color = second.map((c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
  for (let y = 0, at = 0; y < height; y++)
    for (let x = 0; x < width; x++, at += 4) {
      const u = (x + 0.5) / width,
        t = (y + 0.5) / height,
        top = edge(t, v('Shadow Top', 0.26) * arc(u, v('Shadow Top Arc', 1)), v('Shadow Top Range', 1)),
        bottom = edge(
          1 - t,
          v('Shadow Bottom', 0.05) * arc(u, v('Shadow Bottom Arc', 2)),
          v('Shadow Bottom Range', 0.3),
        ),
        outer = edge(u, v('Shadow Outer Corner', 0.2), v('Shadow Outer Corner Range', 0.5)),
        inner = edge(1 - u, v('Shadow Inner Corner', 0.25), v('Shadow Inner Corner Range', 0.5)),
        top2 = edge(t, v('Shadow2 Top', 0.09) * arc(u, v('Shadow Top Arc', 1)), v('Shadow2 Top Range', 1)),
        a = 1 - (1 - s1 * Math.max(top, bottom, outer, inner)) * (1 - s2 * top2);
      data.set([color[0], color[1], color[2], Math.round(255 * unit(a))], at);
    }
  return { width, height, data };
}

/**
 * Reads Character Creator's material json into the FBX import: the exported roughness, metallic and ambient occlusion
 * maps of every material, a normal map the FBX lacks, two-sided materials, and the eye occlusion and tear line shells as
 * the soft lid shadow and wet strip they stand for. Pass it after `pbrMaterials`, with the json and its URL:
 * ```ts
 * const url = new URL('./wilbur.json', location.href);
 * const cc = characterCreator(await (await fetch(url)).json(), { base: url });
 * const model = await loadFBX(engine, new URL('./wilbur.fbx', location.href), { extensions: [pbrMaterials, cc] });
 * ```
 * A material the json does not name is left as the FBX has it. Runs with `loadFBX` and `convertFBX` on the page.
 */
export function characterCreator(json: unknown, options: CharacterCreatorOptions = {}): FBXExtension {
  const { read = fetchBytes, signal, name: folder } = options;
  if (folder !== undefined && (typeof folder !== 'string' || !folder || /[\/]/.test(folder)))
    throw new TypeError('characterCreator name must be the FBX file name without its folder or extension');
  if (json == null && folder === undefined)
    throw new TypeError('characterCreator needs the json Character Creator wrote, or the FBX name to find its maps by');
  const materials = json == null ? new Map<string, CCMaterial>() : materialsOf(json),
    base = options.base ?? (globalThis as { location?: { href: string } }).location?.href;
  if (typeof read !== 'function') throw new TypeError('characterCreator read must be a function returning bytes');
  const maps = new Map<string, Promise<TextureData | undefined>>(),
    variances = new Map<TextureData, Promise<number>>();
  const map = (entry: { 'Texture Path'?: string } | undefined): Promise<TextureData | undefined> | undefined => {
    const path = entry?.['Texture Path'];
    // A bare name is an image inside the FBX, which the base reader read already.
    if (typeof path !== 'string' || !/[\\/]/.test(path)) return undefined;
    const url = new URL(path.replace(/\\/g, '/'), base).href;
    let loading = maps.get(url);
    if (!loading) {
      loading = (async () => {
        signal?.throwIfAborted();
        const bytes = await read(url, signal),
          mimeType = bytes && kind(bytes);
        return bytes && mimeType ? { image: bytes, mimeType, name: path.replace(/^.*[\\/]/, '') } : undefined;
      })();
      maps.set(url, loading);
    }
    return loading;
  };
  // Any exported picture as pixels: PNG and JPEG through `map`, Targa (the region masks) read here.
  const targas = new Map<string, Promise<Pixels | undefined>>();
  const picture = async (entry: { 'Texture Path'?: string } | undefined): Promise<Pixels | undefined> => {
    const path = entry?.['Texture Path'];
    if (typeof path !== 'string' || !/[\\/]/.test(path)) return undefined;
    if (!/\.tga$/i.test(path)) {
      const texture = await map(entry);
      return texture && decode(texture);
    }
    const url = new URL(path.replace(/\\/g, '/'), base).href;
    let loading = targas.get(url);
    if (!loading) {
      loading = (async () => {
        signal?.throwIfAborted();
        const bytes = await read(url, signal);
        return bytes && (parseTGA(bytes) as Pixels);
      })();
      targas.set(url, loading);
    }
    return loading;
  };
  // Each material's mesh, by name, as the scene hook found them: the folder layout names the mesh.
  const meshOf = new Map<string, string>();
  // A skin material's detail maps from Character Creator's export folder, as the json would list them.
  async function fromFolder(material: string): Promise<CCMaterial | undefined> {
    const mesh = meshOf.get(material);
    if (!folder || !mesh || !/^Std_Skin_/.test(material)) return undefined;
    const found = async (path: string) => ((await map({ 'Texture Path': path })) ? path : undefined),
      at = (object: string, kind: string, ext: string) =>
        `textures/${folder}/${object}/${mesh}/${material}/${material}_${kind}.${ext}`;
    // The character's own meshes sit under the file's name, an accessory under its own: the first map found says which.
    let object: string | undefined;
    for (const candidate of [folder, mesh])
      for (const kind of ['NBMap', 'Cavitymap', 'MicroNMask'])
        if (!object && (await found(at(candidate, kind, 'jpg')))) object = candidate;
    if (!object) return undefined;
    const image: Record<string, { 'Texture Path': string }> = {};
    for (const [kind, key] of FOLDER_MAPS)
      for (const ext of ['jpg', 'png']) {
        const path = image[key] ? undefined : await found(at(object, kind, ext));
        if (path) image[key] = { 'Texture Path': path };
      }
    return { 'Custom Shader': { 'Shader Name': material === 'Std_Skin_Head' ? 'RLHead' : 'RLSkin', Image: image } };
  }
  async function finish({ out }: MaterialRead): Promise<void> {
    const cc = materials.get(String(out.name ?? '')) ?? (await fromFolder(String(out.name ?? '')));
    if (!cc) return;
    const shader = cc['Custom Shader']?.['Shader Name'],
      variables = cc['Custom Shader']?.Variable ?? {},
      textures = cc.Textures ?? {};
    if (cc['Two Side'] === true) out.doubleSided = true;
    if (shader === 'RLEyeOcclusion') return occlusion(out, variables);
    if (shader === 'RLEyeTearline') return tearLine(out, variables);
    const strength = (name: string) => unit(num(textures[name]?.Strength, 100) / 100);
    const [rough, metal, ao, normal] = await Promise.all(
      ['Roughness', 'Metallic', 'AO', 'Normal'].map((name) => map(textures[name])),
    );
    const micro = await microRoughness(cc, variables, map, variances, picture);
    if (rough || metal || micro) {
      out.metallicRoughnessTexture = await pack(
        String(out.name),
        rough && decode(rough),
        metal && decode(metal),
        out,
        micro,
      );
      out.roughness = 1;
      out.metalness = 1;
    }
    if (ao && !out.occlusionTexture) {
      out.occlusionTexture = ao;
      out.occlusionStrength = strength('AO');
    }
    if (normal && !out.normalTexture) {
      out.normalTexture = normal;
      out.normalScale = strength('Normal');
    }
    const images = cc['Custom Shader']?.Image ?? {},
      [blend, cavity] = await Promise.all([map(images['Normal Blend Map']), map(images['Cavity Map'])]);
    if (blend) {
      out.normalTexture = await blendNormals(
        String(out.name),
        out.normalTexture && decode(out.normalTexture),
        Math.max(0, num(out.normalScale, 1)),
        decode(blend),
        Math.max(0, num(variables['Normal Blend Strength'], 1)),
      );
      out.normalScale = 1;
    }
    if (cavity) {
      out.occlusionTexture = await cavityOcclusion(
        String(out.name),
        decode(cavity),
        out.occlusionTexture && decode(out.occlusionTexture),
        unit(num(out.occlusionStrength, 1)),
      );
      out.occlusionStrength = 1;
    }
    out.extras = { ...out.extras, characterCreator: { shader: shader ?? 'Pbr' } };
  }
  // The eye occlusion shells' top shadow starts at the lid margin the head's skin leaves visible (eye-margin.ts).
  function scene(ctx: SceneContext): boolean {
    const sourceOf = (mesh: MeshBinding) =>
      (ctx.incoming.get(id(mesh.model.properties[0])) ?? [])
        .map((c) => (c.kind === 'OO' ? ctx.document.objects.get(c.child) : undefined))
        .filter((n) => n?.name === 'Material')[mesh.materialIndex];
    const shaderOf = (mesh: MeshBinding) => {
      const source = sourceOf(mesh);
      return source && materials.get(objectName(source))?.['Custom Shader']?.['Shader Name'];
    };
    for (const mesh of ctx.meshes) {
      const source = mesh.materialIndex < 0 ? undefined : sourceOf(mesh);
      if (source && !meshOf.has(objectName(source))) meshOf.set(objectName(source), objectName(mesh.model));
    }
    const world = worlds(ctx.roots),
      place = (mesh: MeshBinding) => {
        const m = world.get(mesh.node),
          p = mesh.geometry.positions,
          out = new Float64Array(p.length);
        for (let i = 0; i < p.length; i += 3)
          out.set(m ? transformPoint(m, p[i], p[i + 1], p[i + 2]) : [p[i], p[i + 1], p[i + 2]], i);
        return out;
      };
    // Hair sheets (scalp base, stubble, brow colour) lie on the skin: any part the export left under it is lifted out.
    const nameOf = (mesh: MeshBinding) => {
        const source = mesh.materialIndex < 0 ? undefined : sourceOf(mesh);
        return source ? objectName(source) : '';
      },
      skins = ctx.meshes.filter((mesh) => {
        const shader = shaderOf(mesh);
        return shader === 'RLHead' || shader === 'RLSkin' || /^Std_Skin_/.test(nameOf(mesh));
      }),
      // Character Creator's sheet layers by name; lashes and brow hairs are strand cards rooted in the skin on purpose.
      sheets = ctx.meshes.filter((mesh) => /Clap|Scalp|Beard|Stubble|Brows_(Base|Color)/.test(nameOf(mesh)));
    if (skins.length && sheets.length) {
      const parts = skins.map((mesh) => {
          const m = world.get(mesh.node),
            n = mesh.geometry.normals;
          if (!n) return undefined;
          const normals = new Float64Array(n.length);
          for (let i = 0; i < n.length; i += 3)
            normals.set(m ? transformNormal(m, n[i], n[i + 1], n[i + 2]) : [n[i], n[i + 1], n[i + 2]], i);
          return { positions: place(mesh), normals };
        }),
        skin = {
          positions: Float64Array.from(parts.flatMap((p) => (p ? [...p.positions] : []))),
          normals: Float64Array.from(parts.flatMap((p) => (p ? [...p.normals] : []))),
        };
      for (const mesh of sheets) {
        const lifted = liftOntoSkin(place(mesh), skin);
        if (!lifted) continue;
        const m = world.get(mesh.node),
          back = m && inverse(m),
          out = Float32Array.from(mesh.geometry.positions);
        for (let i = 0; i < out.length; i += 3)
          out.set(back ? transformPoint(back, lifted[i], lifted[i + 1], lifted[i + 2]) : lifted.subarray(i, i + 3), i);
        mesh.geometry.positions = out;
      }
    }
    const shells: MeshBinding[] = [],
      heads: MeshBinding[] = [];
    for (const mesh of ctx.meshes) {
      if (mesh.materialIndex < 0) continue;
      const shader = shaderOf(mesh);
      if (shader === 'RLEyeOcclusion') shells.push(mesh);
      else if (shader === 'RLHead') heads.push(mesh);
    }
    if (!shells.length || !heads.length) return false;
    // The head's skin as one triangle list, and its centre: the face is in front of it.
    const parts = heads.map((mesh) => ({ positions: place(mesh), indices: mesh.geometry.indices })),
      positions = new Float64Array(parts.reduce((n, p) => n + p.positions.length, 0)),
      indices: number[] = [],
      centre = [0, 0, 0];
    let offset = 0;
    for (const part of parts) {
      positions.set(part.positions, offset * 3);
      const count = part.positions.length / 3;
      if (part.indices) for (let i = 0; i < part.indices.length; i++) indices.push(part.indices[i] + offset);
      else for (let i = 0; i < count; i++) indices.push(i + offset);
      offset += count;
    }
    for (let i = 0; i < positions.length; i++) centre[i % 3] += (3 * positions[i]) / positions.length;
    const skin = { positions, indices };
    for (const mesh of shells) {
      const uvs = mesh.geometry.uvs;
      if (!uvs) continue;
      const p = place(mesh),
        idx = mesh.geometry.indices,
        count = idx ? idx.length : p.length / 3,
        front = [0, 0, 0],
        middle = [0, 0, 0];
      // Out of the face: the shell's area-weighted normal, turned away from the head's centre.
      for (let t = 0; t + 2 < count; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => 3 * (idx ? idx[t + k] : t + k)),
          e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
          e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        front[0] += e1[1] * e2[2] - e1[2] * e2[1];
        front[1] += e1[2] * e2[0] - e1[0] * e2[2];
        front[2] += e1[0] * e2[1] - e1[1] * e2[0];
      }
      for (let i = 0; i < p.length; i++) middle[i % 3] += (3 * p[i]) / p.length;
      const away = front.reduce((s, f, k) => s + f * (middle[k] - centre[k]), 0) < 0 ? -1 : 1;
      const anchored = anchorLidShadow(
        { positions: p, indices: idx, uvs },
        skin,
        front.map((f) => f * away),
      );
      if (anchored) mesh.geometry.uvs = anchored.uvs;
    }
    return false;
  }
  return { name: 'character-creator', material: finish, scene } as ExtensionHooks;
}

/** Every node's world matrix, column-major, from the roots down. */
function worlds(roots: readonly ExportNode[]): Map<ExportNode, Float64Array> {
  const out = new Map<ExportNode, Float64Array>(),
    walk = (node: ExportNode, parent: Float64Array) => {
      const local = node.matrix
        ? Float64Array.from(node.matrix)
        : composeTRS(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1]);
      const m = multiply(parent, local);
      out.set(node, m);
      for (const child of node.children ?? []) walk(child, m);
    };
  for (const root of roots) walk(root, composeTRS([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]));
  return out;
}

/** The region masks of Character Creator's skin shaders and the region each channel, red to alpha, stands for. */
const REGIONS: Record<string, readonly (readonly [string, readonly string[]])[]> = {
  RLHead: [
    ['Nose Mouth UpperInnerLid Mask', ['Nose', 'Mouth', 'UpperLid', 'InnerLid']],
    ['Cheek Fore UpperLip Chin Mask', ['Cheek', 'Forehead', 'UpperLip', 'Chin']],
    ['Ear Neck Mask', ['Ear', 'Neck']],
  ],
  RLSkin: [['RGBA Area Mask', ['R Channel', 'G Channel', 'B Channel', 'A Channel']]],
};
/** A channel of an image at u, v (0 to 1, v down), 0 to 1, the nearest texel. */
const sample = (p: Pixels, u: number, v: number, channel: number): number => {
  const step = p.data.length / (p.width * p.height);
  return (
    p.data[
      (Math.min(p.height - 1, Math.max(0, (v * p.height) | 0)) * p.width +
        Math.min(p.width - 1, Math.max(0, (u * p.width) | 0))) *
        step +
        Math.min(step - 1, channel)
    ] / 255
  );
};
/** Roughness, 0 to 1, at a point (u, v in 0 to 1) of the material, from the roughness `r` of the map there. */
type Roughen = (r: number, u: number, v: number) => number;
/**
 * The variance of the slopes of a tangent-space normal map at strength 1, sigma_x^2 + sigma_y^2 of (x / z, y / z) over
 * every texel: what the map adds to alpha^2 once it is far below a pixel (Olano and Baker 2010).
 */
export function microNormalVariance(image: Pixels): number {
  const step = image.data.length / (image.width * image.height);
  let sx = 0,
    sy = 0,
    sxx = 0,
    syy = 0,
    n = 0;
  for (let i = 0; i < image.data.length; i += step) {
    const x = (image.data[i] / 255) * 2 - 1,
      y = (image.data[i + 1] / 255) * 2 - 1,
      z = Math.sqrt(Math.max(1e-4, 1 - x * x - y * y)),
      a = x / z,
      b = y / z;
    sx += a;
    sy += b;
    sxx += a * a;
    syy += b * b;
    n++;
  }
  return n ? Math.max(0, sxx / n - (sx / n) ** 2 + syy / n - (sy / n) ** 2) : 0;
}
/**
 * Skin's micro detail as roughness: `Micro Roughness Scale` added to the map's roughness, then the micro normal map's
 * slope variance at `MicroNormal Strength` (times its mask's red) added to alpha^2. Undefined when the material has
 * neither, so its roughness map stays as it is.
 */
async function microRoughness(
  cc: CCMaterial,
  variables: Record<string, unknown>,
  map: (entry: { 'Texture Path'?: string } | undefined) => Promise<TextureData | undefined> | undefined,
  slopeVariances: Map<TextureData, Promise<number>>,
  picture: (entry: { 'Texture Path'?: string } | undefined) => Promise<Pixels | undefined>,
): Promise<Roughen | undefined> {
  const images = cc['Custom Shader']?.Image ?? {},
    regions: { mask: Pixels; scales: number[] }[] = [],
    unmasked = num(variables['Unmasked Roughness Scale'], 0);
  for (const [image, names] of REGIONS[cc['Custom Shader']?.['Shader Name'] ?? ''] ?? []) {
    const scales = names.map((name) => num(variables[`${name} Roughness Scale`], 0)),
      mask = scales.some((k) => k) || unmasked ? await picture(images[image]) : undefined;
    if (mask) regions.push({ mask, scales });
  }
  // The regions' roughness offset at u, v: each channel's share times its scale, the uncovered share times Unmasked.
  const offset = (u: number, v: number): number => {
    let sum = 0,
      covered = 0;
    for (const { mask, scales } of regions)
      for (let c = 0; c < scales.length; c++) {
        const w = sample(mask, u, v, c);
        covered += w;
        sum += w * scales[c];
      }
    return sum + unmasked * (1 - Math.min(1, covered));
  };
  const scale = num(variables['Micro Roughness Scale'], 0),
    strength = Math.max(0, num(variables['MicroNormal Strength'], 1)),
    [normal, mask] = await Promise.all([map(images.MicroNormal), map(images.MicroNormalMask)]);
  let variance = 0;
  if (normal && strength > 0) {
    // Head and body share one micro normal map: its variance is measured once.
    let loading = slopeVariances.get(normal);
    if (!loading) {
      loading = Promise.resolve().then(() => microNormalVariance(decode(normal)));
      slopeVariances.set(normal, loading);
    }
    variance = (await loading) * strength * strength;
  }
  if (!scale && !variance && !regions.length) return undefined;
  const weights = mask && decode(mask);
  return (r, u, v) => {
    const k = weights
        ? weights.data[
            (Math.min(weights.height - 1, (v * weights.height) | 0) * weights.width +
              Math.min(weights.width - 1, (u * weights.width) | 0)) *
              (weights.data.length / (weights.width * weights.height))
          ] / 255
        : 1,
      a = unit(r + scale + (regions.length ? offset(u, v) : 0)) ** 2;
    return unit(Math.sqrt(Math.sqrt(a * a + variance * k * k)));
  };
}

/** glTF's metallic-roughness image from Character Creator's two grey maps (their red), the flat factors where one lacks. */
async function pack(
  name: string,
  rough: Pixels | undefined,
  metal: Pixels | undefined,
  out: MaterialData,
  roughen?: Roughen,
): Promise<TextureData> {
  const width = Math.max(rough?.width ?? 1, metal?.width ?? 1),
    height = Math.max(rough?.height ?? 1, metal?.height ?? 1),
    data = new Uint8Array(width * height * 4),
    at = (p: Pixels, x: number, y: number) =>
      p.data[
        (Math.min(p.height - 1, ((y * p.height) / height) | 0) * p.width +
          Math.min(p.width - 1, ((x * p.width) / width) | 0)) *
          4
      ],
    flatRough = Math.round(unit(num(out.roughness, 1)) * 255),
    flatMetal = Math.round(unit(num(out.metalness, 0)) * 255);
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4)
      data.set(
        [
          255,
          roughen
            ? Math.round(
                255 * roughen((rough ? at(rough, x, y) : flatRough) / 255, (x + 0.5) / width, (y + 0.5) / height),
              )
            : rough
              ? at(rough, x, y)
              : flatRough,
          metal ? at(metal, x, y) : flatMetal,
          255,
        ],
        i,
      );
  return { name: `${name} metallic roughness`, mimeType: 'image/png', image: await encodePNG({ width, height, data }) };
}

async function occlusion(out: MaterialData, variables: Record<string, unknown>): Promise<void> {
  const alpha = eyeOcclusionAlpha(variables);
  out.baseColorTexture = {
    name: `${out.name} lid shadow`,
    mimeType: 'image/png',
    image: await encodePNG(alpha),
    wrapS: 'clamp',
    wrapT: 'clamp',
  };
  delete out.baseColorTextureTransform;
  out.color = [1, 1, 1, 1];
  out.alphaMode = 'BLEND';
  delete out.alphaCutoff;
  out.unlit = true;
  out.extras = { ...out.extras, characterCreator: { shader: 'RLEyeOcclusion' } };
}

async function tearLine(out: MaterialData, variables: Record<string, unknown>): Promise<void> {
  // Clear water: no colour of its own, its gloss from the shader's roughness, a little of it covering so the glint shows.
  delete out.baseColorTexture;
  delete out.baseColorTextureTransform;
  out.color = [0, 0, 0, 0.15];
  out.roughness = unit(num(variables._Roughness, 0.1));
  out.metalness = 0;
  delete out.metallicRoughnessTexture;
  out.alphaMode = 'BLEND';
  delete out.alphaCutoff;
  out.extras = { ...out.extras, characterCreator: { shader: 'RLEyeTearline' } };
}

/** Character Creator's exported map kinds a skin material reads from its folder, and the json image each stands for. */
const FOLDER_MAPS = [
  ['NBMap', 'Normal Blend Map'],
  ['Cavitymap', 'Cavity Map'],
  ['MicroN', 'MicroNormal'],
  ['MicroNMask', 'MicroNormalMask'],
] as const;
/** A channel of an image at u, v (0 to 1), bilinear between texel centres, 0 to 1. */
const bilinear = (p: Pixels, u: number, v: number, channel: number): number => {
  const step = p.data.length / (p.width * p.height),
    x = Math.min(p.width - 1, Math.max(0, u * p.width - 0.5)),
    y = Math.min(p.height - 1, Math.max(0, v * p.height - 0.5)),
    x0 = x | 0,
    y0 = y | 0,
    x1 = Math.min(p.width - 1, x0 + 1),
    y1 = Math.min(p.height - 1, y0 + 1),
    fx = x - x0,
    fy = y - y0,
    at = (xx: number, yy: number) => p.data[(yy * p.width + xx) * step + channel];
  return ((at(x0, y0) * (1 - fx) + at(x1, y0) * fx) * (1 - fy) + (at(x0, y1) * (1 - fx) + at(x1, y1) * fx) * fy) / 255;
};
/**
 * The skin's normal map with Character Creator's normal blend map (the face's finer wrinkles and age detail) laid over
 * it at `strength`, by reoriented normal mapping: the detail normal is rotated into the frame the base normal tilts the
 * surface to, so both reliefs keep their full slopes (Barre-Brisebois and Hill, "Blending in Detail", 2012,
 * https://blog.selfshadow.com/publications/blending-in-detail/). The base comes in at its glTF `normalScale`, so the
 * result carries a scale of 1. The output has the larger of the two maps' sizes.
 */
async function blendNormals(
  name: string,
  base: Pixels | undefined,
  scale: number,
  detail: Pixels,
  strength: number,
): Promise<TextureData> {
  const width = Math.max(base?.width ?? 1, detail.width),
    height = Math.max(base?.height ?? 1, detail.height),
    data = new Uint8Array(width * height * 4),
    unitNormal = (p: Pixels | undefined, u: number, v: number, k: number): [number, number, number] => {
      const x = p ? (bilinear(p, u, v, 0) * 2 - 1) * k : 0,
        y = p ? (bilinear(p, u, v, 1) * 2 - 1) * k : 0,
        z = p ? Math.max(1e-4, bilinear(p, u, v, 2) * 2 - 1) : 1,
        l = Math.hypot(x, y, z);
      return [x / l, y / l, z / l];
    };
  for (let j = 0, i = 0; j < height; j++)
    for (let k = 0; k < width; k++, i += 4) {
      const u = (k + 0.5) / width,
        v = (j + 0.5) / height,
        [ax, ay, az] = unitNormal(base, u, v, scale),
        [bx, by, bz] = unitNormal(detail, u, v, strength),
        // t = n1 + (0, 0, 1), w = n2 (-1, -1, 1), r = t (t . w) / t.z - w.
        tz = az + 1,
        d = (ax * -bx + ay * -by + tz * bz) / tz,
        rx = ax * d + bx,
        ry = ay * d + by,
        rz = tz * d - bz,
        l = Math.hypot(rx, ry, rz);
      data[i] = Math.round(((rx / l + 1) / 2) * 255);
      data[i + 1] = Math.round(((ry / l + 1) / 2) * 255);
      data[i + 2] = Math.round(((rz / l + 1) / 2) * 255);
      data[i + 3] = 255;
    }
  return { name: `${name} normal`, mimeType: 'image/png', image: await encodePNG({ width, height, data }) };
}
/**
 * Character Creator's cavity map as glTF ambient occlusion: the dark of pores and creases relative to the skin between
 * them, the median of the map's texels below white (white being the unused space between the UV islands), so the
 * crevices lose the room's light the way the cavity map's localized occlusion says while open skin keeps all of it
 * (Reallusion, Character Creator 5 manual, "Editing Cavity Maps"). Multiplied into the material's own ambient
 * occlusion at its strength, if it has one.
 */
async function cavityOcclusion(
  name: string,
  cavity: Pixels,
  occlusion: Pixels | undefined,
  occlusionStrength: number,
): Promise<TextureData> {
  const step = cavity.data.length / (cavity.width * cavity.height),
    counts = new Float64Array(255);
  for (let i = 0; i < cavity.data.length; i += step) if (cavity.data[i] < 255) counts[cavity.data[i]]++;
  let half = counts.reduce((a, b) => a + b, 0) / 2,
    plateau = 255;
  for (let v = 0; v < 255 && half > 0; v++) if ((half -= counts[v]) <= 0) plateau = Math.max(1, v);
  const { width, height } = cavity,
    data = new Uint8Array(width * height * 4);
  for (let j = 0, i = 0; j < height; j++)
    for (let k = 0; k < width; k++, i += 4) {
      const own = occlusion
          ? 1 - occlusionStrength + occlusionStrength * bilinear(occlusion, (k + 0.5) / width, (j + 0.5) / height, 0)
          : 1,
        g = Math.round(255 * own * Math.min(1, cavity.data[(j * width + k) * step] / plateau));
      data.set([g, g, g, 255], i);
    }
  return { name: `${name} occlusion`, mimeType: 'image/png', image: await encodePNG({ width, height, data }) };
}

/**
 * Lifts a hair sheet that lies on the skin (Character Creator's scalp base, stubble or brow colour, drawn blended over
 * the skin) out of it where the export left it under the surface: each vertex closer to the skin than `gap` along the
 * normal of its nearest skin vertex moves out to `gap`. Under the skin the depth test hides the sheet with a hard edge
 * (the old man's scalp base dips 1.25 mm under his temples and leaves a bare round patch; a third of his stubble's
 * vertices sit up to 1.3 mm under his chin). Hair cards, which root into the scalp on purpose and reach centimetres off
 * it, are left alone: a mesh is a sheet when 95% of its vertices are within `reach` of a skin vertex. The skin as world
 * positions and unit normals, the sheet as world positions, all in glTF metres. Undefined when it is not a sheet or
 * nothing moves.
 */
export function liftOntoSkin(
  sheet: Float64Array,
  skin: { positions: ArrayLike<number>; normals: ArrayLike<number> },
  gap = 1e-4,
  reach = 0.005,
): Float64Array | undefined {
  const cell = reach,
    grid = new Map<string, number[]>(),
    key = (x: number, y: number, z: number) =>
      `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`,
    { positions: p, normals: n } = skin;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const k = key(p[i], p[i + 1], p[i + 2]);
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(i);
  }
  const nearest = new Int32Array(sheet.length / 3).fill(-1);
  let near = 0;
  for (let v = 0; v < nearest.length; v++) {
    const [x, y, z] = [sheet[3 * v], sheet[3 * v + 1], sheet[3 * v + 2]],
      [cx, cy, cz] = [Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)];
    let best = reach * reach;
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++)
          for (const h of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
            const d = (p[h] - x) ** 2 + (p[h + 1] - y) ** 2 + (p[h + 2] - z) ** 2;
            if (d <= best) [best, nearest[v]] = [d, h];
          }
    if (nearest[v] >= 0) near++;
  }
  if (!nearest.length || near < 0.95 * nearest.length) return undefined;
  const out = Float64Array.from(sheet);
  let moved = 0;
  for (let v = 0; v < nearest.length; v++) {
    const h = nearest[v];
    if (h < 0) continue;
    const s =
      (sheet[3 * v] - p[h]) * n[h] +
      (sheet[3 * v + 1] - p[h + 1]) * n[h + 1] +
      (sheet[3 * v + 2] - p[h + 2]) * n[h + 2];
    if (!(s < gap)) continue;
    for (let k = 0; k < 3; k++) out[3 * v + k] += (gap - s) * n[h + k];
    moved++;
  }
  return moved ? out : undefined;
}
