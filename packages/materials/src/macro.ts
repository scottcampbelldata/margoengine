// Macro variation: a large-scale, low-frequency change of colour and roughness over a surface, so a tiled paint or
// plate texture repeating every few metres does not read as one stamp across a 200 m hull. Clean room from:
// - Perlin 2002, "Improving Noise" (SIGGRAPH, https://doi.org/10.1145/566654.566636): the quintic fade 6t^5 - 15t^4 + 10t^3
//   between lattice values, so the noise has no visible grid in its first and second derivatives;
// - Jarzynski and Olano 2020, "Hash Functions for GPU Rendering" (JCGT 9(3), https://jcgt.org/published/0009/03/02/):
//   the pcg3d hash of an integer lattice point, with no sine and no float precision cliff;
// - Musgrave in Ebert et al. 2003, "Texturing and Modeling: A Procedural Approach" (3rd ed., Morgan Kaufmann), and
//   Lagae et al. 2010, "A Survey of Procedural Noise Functions" (Computer Graphics Forum 29(8),
//   https://doi.org/10.1111/j.1467-8659.2010.01827.x): octaves of one band-limited noise summed at quartering scales.
// The noise is sampled in the object's own space (`follow`), so it rides with a moving, rolling model.
import { materialPlugin, type MaterialPlugin } from './plugins.js';

/** Options of {@link macroVariation}. Metres. */
export interface MacroVariationOptions {
  /** Size of the largest variation, in metres, above 0. Octaves follow at a quarter and a sixteenth. Default 40. */
  size?: number;
  /** Colour change: the base colour is multiplied by 1 + colour x noise (noise -1 to 1), 0 to 1. Default 0.15. */
  colour?: number;
  /** Roughness change: roughness plus roughness x noise of its own, clamped to 0.02 to 1, 0 to 1. Default 0.1. */
  roughness?: number;
}

/**
 * A macro variation feature: a material plugin named `macroVariation` (feature name `plugin:macroVariation`; `macro` is
 * a WGSL reserved word).
 */
export interface MacroVariation
  extends MaterialPlugin<{
    size: number;
    colour: number;
    roughness: number;
    rx: number[];
    ry: number[];
    rz: number[];
  }> {
  /**
   * Samples the noise in the space of a node whose world matrix is `world` (16 numbers, column major), so it moves with
   * the node. Call it when the node moves (each frame for a ship at sea). Until then the noise lies in world space.
   */
  follow(world: ArrayLike<number>): void;
}

const help = '; see https://margoengine.com/errors#material-plugins';

const declarations = /* wgsl */ `
fn macroVariation_hash(c: vec3i) -> f32 {
  var v = bitcast<vec3u>(c) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> vec3u(16u);
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return f32(v.x >> 8u) * (1.0 / 16777216.0);
}
fn macroVariation_noise(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = mix(macroVariation_hash(i), macroVariation_hash(i + vec3i(1, 0, 0)), u.x);
  let b = mix(macroVariation_hash(i + vec3i(0, 1, 0)), macroVariation_hash(i + vec3i(1, 1, 0)), u.x);
  let c = mix(macroVariation_hash(i + vec3i(0, 0, 1)), macroVariation_hash(i + vec3i(1, 0, 1)), u.x);
  let d = mix(macroVariation_hash(i + vec3i(0, 1, 1)), macroVariation_hash(i + vec3i(1, 1, 1)), u.x);
  return mix(mix(a, b, u.y), mix(c, d, u.y), u.z) * 2.0 - 1.0;
}
fn macroVariation_fbm(p: vec3f) -> f32 {
  return macroVariation_noise(p) * 0.5714 + macroVariation_noise(p * 4.0 + 17.3) * 0.2857 + macroVariation_noise(p * 16.0 + 41.9) * 0.1429;
}`;

const surface = /* wgsl */ `
let macroP = vec4f(i.position, 1.0);
let macroO = vec3f(dot(macroVariation.rx, macroP), dot(macroVariation.ry, macroP), dot(macroVariation.rz, macroP)) / macroVariation.size;
let macroC = macroVariation_fbm(macroO);
let macroR = macroVariation_fbm(macroO + vec3f(53.1, 11.7, 29.3));
s.base = vec4f(s.base.rgb * max(1.0 + macroVariation.colour * macroC, 0.0), s.base.a);
s.roughness = clamp(s.roughness + macroVariation.roughness * macroR, 0.02, 1.0);`;

const unit = (v: number | undefined, d: number, what: string) => {
  const x = v ?? d;
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1)
    throw new RangeError(`Invalid macro variation ${what}; give a number from 0 to 1 (default ${d})${help}`);
  return x;
};

/**
 * A large-scale variation of colour and roughness for any lit material: `features: [macroVariation()]` on a
 * `PbrMaterial`, or `install(model, { features: { Paint: [macroVariation()] } })` on a loaded glTF model.
 */
export function macroVariation(options: MacroVariationOptions = {}): MacroVariation {
  if (!options || typeof options !== 'object')
    throw new TypeError(`macroVariation takes an options object of size, colour and roughness${help}`);
  for (const k of Object.keys(options))
    if (!['size', 'colour', 'roughness'].includes(k))
      throw new TypeError(`Macro variation option '${k}' is unknown; use size, colour or roughness${help}`);
  const size = options.size ?? 40;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0)
    throw new RangeError(`Invalid macro variation size; give metres above 0 (default 40)${help}`);
  const plugin = materialPlugin({
    name: 'macroVariation',
    uniforms: {
      size,
      colour: unit(options.colour, 0.15, 'colour'),
      roughness: unit(options.roughness, 0.1, 'roughness'),
      rx: [1, 0, 0, 0],
      ry: [0, 1, 0, 0],
      rz: [0, 0, 1, 0],
    },
    declarations,
    surface,
  });
  const follow = (world: ArrayLike<number>) => {
    if (!world || world.length !== 16 || !Array.from(world).every(Number.isFinite))
      throw new TypeError(`macroVariation follow needs a world matrix of 16 finite numbers, column major${help}`);
    const m = world;
    // M[row][col] = world[col * 4 + row]; the inverse of its 3 x 3 part by cofactors, then minus that times the move.
    const m00 = m[0],
      m10 = m[1],
      m20 = m[2],
      m01 = m[4],
      m11 = m[5],
      m21 = m[6],
      m02 = m[8],
      m12 = m[9],
      m22 = m[10];
    const c0 = m11 * m22 - m12 * m21,
      c1 = m12 * m20 - m10 * m22,
      c2 = m10 * m21 - m11 * m20,
      det = m00 * c0 + m01 * c1 + m02 * c2;
    if (!det) throw new RangeError(`macroVariation follow needs an invertible world matrix${help}`);
    const r = 1 / det;
    const rows = [
      [c0 * r, (m02 * m21 - m01 * m22) * r, (m01 * m12 - m02 * m11) * r],
      [c1 * r, (m00 * m22 - m02 * m20) * r, (m02 * m10 - m00 * m12) * r],
      [c2 * r, (m01 * m20 - m00 * m21) * r, (m00 * m11 - m01 * m10) * r],
    ];
    const t = [m[12], m[13], m[14]];
    const u = plugin.uniforms as unknown as Record<'rx' | 'ry' | 'rz', Float32Array>;
    (['rx', 'ry', 'rz'] as const).forEach((key, n) => {
      const row = rows[n];
      u[key][0] = row[0];
      u[key][1] = row[1];
      u[key][2] = row[2];
      u[key][3] = -(row[0] * t[0] + row[1] * t[1] + row[2] * t[2]);
    });
  };
  return Object.assign(plugin, { follow }) as MacroVariation;
}
