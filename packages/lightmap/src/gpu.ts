/// <reference lib="esnext.disposable" preserve="true" />
// @margoengine/lightmap/gpu: progressive lightmap baking in WebGPU compute. The texels of a triangle mesh's own UV1 are
// found on the CPU (the ./mesh rasterizer), then every pass traces, per texel, shadow rays to each light and one
// cosine-weighted path (AO, and with `bounces` diffuse indirect light by next-event estimation) through the
// @margoengine/bvh WGSL walker, and adds them to running sums. `texture` shows the mean after each pass, so a viewer sees
// the bake improve live. Random numbers: the PCG hash of Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT
// 9(3), 2020; the hemisphere basis of Duff et al., "Building an Orthonormal Basis, Revisited", JCGT 6(1), 2017.
// Rectangle, tube and emissive-triangle lights use the estimator of area.ts (its header cites the sources), written
// again here in WGSL: one sample of each per path vertex per pass.
import type { BakeLight } from '@margoengine/bvh/bake';
import { bvhWGSL, GPUMeshBVH, type GPUTarget } from '@margoengine/bvh/gpu';
import { MeshBVH } from '@margoengine/bvh/tree';
import { MargoError } from '@margoengine/math/errors';
import { AREA_FLOATS, emittersOf, packAreaLights, SMALL_ANGLE } from './area.js';
import { checkpoint, inRange } from './checks.js';
import type { LightmapMesh, LightmapOccluder, MeshLightmap, MeshLightmapOptions } from './mesh.js';
import { encode, type Prepared, prepare } from './texels.js';

declare const GPUBufferUsage: {
  STORAGE: number;
  UNIFORM: number;
  COPY_DST: number;
  COPY_SRC: number;
  MAP_READ: number;
};
declare const GPUMapMode: { READ: number };
declare const GPUTextureUsage: {
  TEXTURE_BINDING: number;
  STORAGE_BINDING: number;
  COPY_SRC: number;
};
declare const GPUShaderStage: { COMPUTE: number };

/** Options of {@link GPULightmapBaker.create}: those of `bakeMeshLightmap` (but its CPU budgets), plus the path settings. */
export interface GPULightmapOptions
  extends Omit<MeshLightmapOptions, 'aoRays' | 'areaSamples' | 'maxRays' | 'signal' | 'onProgress' | 'occluders'> {
  /** Diffuse bounces per path, 0 to 8; above 0 needs `radiometry: 'physical'`. Default 0 (direct light and AO). */
  bounces?: number;
  /** Linear RGB diffuse reflectance of the mesh, each 0 to 1, for bounces. Default [0.8, 0.8, 0.8]. */
  albedo?: readonly number[];
  /**
   * Geometry that blocks light and AO, and with bounces reflects it with its own `albedo` (default the mesh's); with
   * `emissive` its front faces emit. Area, tube and emissive lights take one sample per path vertex per pass.
   */
  occluders?: readonly LightmapOccluder[];
  /**
   * Light from the sky dome, with its visibility: every cosine-weighted path segment that leaves the scene (at the
   * texel and at each bounce) adds pi times the sky's radiance in its direction (the estimator of the irradiance it
   * gives, Pharr, Jakob and Humphreys, "Physically Based Rendering", 4th ed., 13.2 and 13.10), so a room lit through
   * its windows, a car interior or an overhang gets the sky it sees, not the whole dome as an `ambient` light gives.
   * Radiance is linear RGB in the lights' units (an unoccluded dome of radiance L gives pi L on a level surface),
   * `zenith` straight up blending to `horizon` at level with the sine of the elevation, and `ground` below the horizon
   * (default black: the scene's own ground, if baked as an occluder, reflects instead). Default none.
   */
  sky?: {
    readonly zenith: readonly number[];
    readonly horizon: readonly number[];
    readonly ground?: readonly number[];
  };
  /**
   * Whether the texel's own direct light (from `lights`, area, tube and emissive lights and the `sky`) is baked. false
   * bakes only the light that arrives after a bounce, for a scene that draws the sun live with its shadows and the sky
   * as live ambient occluded by the bake's `ao` (`applyLightmap`'s `ambient: 'occlude'`): their bounce light stays in
   * the bake and nothing is counted twice (the "baked indirect" mixed lighting mode of Unity's and Unreal's
   * lightmappers). Default true.
   */
  direct?: boolean;
  /** Cancels creation. */
  signal?: AbortSignal;
}

/** Options of {@link bakeMeshLightmapGPU}. */
export interface GPUBakeOptions extends GPULightmapOptions {
  /** Passes to run, 1 to 65,536. Default 256. */
  passes?: number;
  /** Passes per GPU submission, 1 to 64. Default 8. */
  passesPerStep?: number;
  /** Called with passes done and passes in all after each step. */
  onProgress?: (done: number, total: number) => void;
}

/** The per-pass constants of a bake. */
interface Settings {
  seed: number;
  lights: number;
  emitters: number;
  bounces: number;
  physical: boolean;
  bias: number;
  aoDistance: number;
  direct: boolean;
  /** zenith, horizon and ground radiance, 4 floats each (w of the zenith 1 when the sky is on). */
  sky: Float32Array;
}

const WORKGROUP = 64;
const LIGHT_FLOATS = 16;
const TYPES = { ambient: 0, directional: 1, point: 2, spot: 3 } as const;

const shader = (bvh: string) => /* wgsl */ `
${bvh}
struct Params {
  count: u32, frame: u32, seed: u32, lights: u32,
  bounces: u32, physical: u32, width: u32, rowThreads: u32,
  bias: f32, aoDistance: f32, emitters: u32, direct: u32,
  skyZenith: vec4f, skyHorizon: vec4f, skyGround: vec4f,
}
struct Light { kind: vec4f, rgb: vec4f, direction: vec4f, position: vec4f }
@group(1) @binding(0) var<uniform> params: Params;
@group(1) @binding(1) var<storage, read> texels: array<vec4f>;
// Four vec4 per light, then one per emitting triangle: (cumulative power share, face bits, 0, 0).
@group(1) @binding(2) var<storage, read> lightData: array<vec4f>;
// Four vec4 per face: three corners (xyz) with the albedo's r, g, b in w, then emitted radiance and the area pdf.
@group(1) @binding(3) var<storage, read> triangles: array<vec4f>;
// Running sums per texel: light RGB, and the open (unoccluded) count in w.
@group(1) @binding(4) var<storage, read_write> sums: array<vec4f>;
@group(1) @binding(5) var live: texture_storage_2d<rgba16float, write>;

var<private> skipFace: u32;
var<private> skipLight: u32;
var<private> rng: u32;

const PI = 3.141592653589793;

fn skipOwn(face: u32, barycoord: vec3f) -> bool { return face != skipFace && face != skipLight; }
fn lightAt(i: u32) -> Light {
  return Light(lightData[i * 4u], lightData[i * 4u + 1u], lightData[i * 4u + 2u], lightData[i * 4u + 3u]);
}
// The power heuristic, r^2 / (1 + r^2), finite for any ratio (area.ts powerWeight).
fn powerWeight(r: f32) -> f32 {
  if (r > 1.0) { return 1.0 / (1.0 + 1.0 / (r * r)); }
  return r * r / (1.0 + r * r);
}

// PCG hash (Jarzynski and Olano 2020).
fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn random() -> f32 {
  rng = pcg(rng);
  return f32(rng >> 8u) / 16777216.0;
}

// One sample of the rectangle with corner c and perpendicular edges u, v from p (normal n): the point and the weight
// cos * solid angle, or cos cos A / d^2 under ${SMALL_ANGLE} sr; weight 0 when it adds nothing (area.ts rectSample,
// Urena et al. 2013).
fn rectSample(c: vec3f, u: vec3f, v: vec3f, twoSided: bool, p: vec3f, n: vec3f) -> vec4f {
  let lu = length(u);
  let lv = length(v);
  let x = u / lu;
  let y = v / lv;
  var z = cross(x, y);
  let d = c - p;
  var z0 = dot(d, z);
  if ((!twoSided && !(z0 < 0.0)) || !(abs(z0) > 1e-6 * (lu + lv))) { return vec4f(0.0); }
  if (z0 > 0.0) { z0 = -z0; z = -z; }
  let x0 = dot(d, x);
  let y0 = dot(d, y);
  let x1 = x0 + lu;
  let y1 = y0 + lv;
  let n0 = -y0 / sqrt(z0 * z0 + y0 * y0);
  let n1 = x1 / sqrt(z0 * z0 + x1 * x1);
  let n2 = y1 / sqrt(z0 * z0 + y1 * y1);
  let n3 = -x0 / sqrt(z0 * z0 + x0 * x0);
  let g2 = acos(clamp(-n2 * n3, -1.0, 1.0));
  let g3 = acos(clamp(-n3 * n0, -1.0, 1.0));
  let omega = acos(clamp(-n0 * n1, -1.0, 1.0)) + acos(clamp(-n1 * n2, -1.0, 1.0)) + g2 + g3 - 2.0 * PI;
  let r1 = random();
  let r2 = random();
  var qx = x0 + r1 * lu;
  var qy = y0 + r2 * lv;
  if (omega > ${SMALL_ANGLE}) {
    let au = r1 * omega + 2.0 * PI - g2 - g3;
    let s = sin(au);
    let fu = (cos(au) * n0 - n2) / select(min(s, -1e-7), max(s, 1e-7), s >= 0.0);
    let cu = clamp(select(-1.0, 1.0, fu > 0.0) / sqrt(fu * fu + n0 * n0), -1.0, 1.0);
    qx = clamp(-cu * z0 / max(sqrt(1.0 - cu * cu), 1e-7), x0, x1);
    let dd = sqrt(qx * qx + z0 * z0);
    let h0 = y0 / sqrt(dd * dd + y0 * y0);
    let h1 = y1 / sqrt(dd * dd + y1 * y1);
    let hv = h0 + r2 * (h1 - h0);
    qy = select(y1, hv * dd / sqrt(1.0 - hv * hv), hv * hv < 1.0 - 1e-6);
  }
  let w = qx * x + qy * y + z0 * z;
  let distance = length(w);
  let cosine = dot(n, w) / distance;
  if (!(cosine > 0.0)) { return vec4f(0.0); }
  var weight = cosine * omega;
  if (!(omega > ${SMALL_ANGLE})) { weight = cosine * (-z0 / distance) * lu * lv / (distance * distance); }
  return vec4f(p + w, weight);
}

// Packed light i of kind 4 (rectangle) or 5 (tube: the rectangle covering its outline from p, kept where the ray meets
// the glowing side) (area.ts areaSample).
fn areaSample(l: Light, p: vec3f, n: vec3f) -> vec4f {
  // A rectangle as packed; a tube as the rectangle covering its outline, with one rectSample call for both (one copy
  // of it inlined, KB-COMPAT-FXCTIME1).
  var c = l.position.xyz;
  var u = l.direction.xyz;
  var v = l.kind.yzw;
  let tube = u32(l.kind.x) == ${5}u;
  let r = l.kind.y;
  let e = normalize(u);
  let w = p - c;
  let along = dot(w, e);
  let f = w - along * e;
  let distance = length(f);
  let len = length(u);
  if (tube) {
    if (!(distance > r * (1.0 + 1e-6))) { return vec4f(0.0); }
    let ahead = r * r / (distance * distance);
    let h = r * sqrt(1.0 - ahead);
    let grow = (distance - r * r / distance) / (distance - r);
    let lo = min(0.0, along - along * grow);
    let hi = max(len, along + (len - along) * grow);
    let g = cross(e, f) / distance;
    c = c + lo * e + ahead * f - h * g;
    u = (hi - lo) * e;
    v = 2.0 * h * g;
  }
  let q = rectSample(c, u, v, tube || l.rgb.w > 0.0, p, n);
  if (!tube || !(q.w > 0.0)) { return q; }
  let d = q.xyz - p;
  let de = dot(d, e);
  let dp = d - de * e;
  let A = dot(dp, dp);
  let B = dot(dp, f);
  let root = B * B - A * (distance * distance - r * r);
  if (!(root >= 0.0 && A > 0.0)) { return vec4f(0.0); }
  let hit = (-B - sqrt(root)) / A;
  let axial = along + hit * de;
  if (!(axial >= 0.0 && axial <= len)) { return vec4f(0.0); }
  return vec4f(p + hit * d, q.w);
}

var<private> nextHit: BVHHit;
var<private> nextOrigin: vec3f;
var<private> nextDir: vec3f;

// Every ray of one path vertex p (normal n, on face own), through one bvhTrace call (KB-COMPAT-FXCTIME1: Direct3D's
// compiler inlines every call, so each call site of the walk is a copy of it): a shadow ray to every light (windowed
// inverse power falloff and spot cones, the terms @margoengine/bvh/bake evaluates on the CPU), one sample of each
// rectangle and tube and one of the emitting triangles, chosen by power (with mis, weighted by the power heuristic
// against the next segment), and last the cosine-weighted next segment, a closest hit left in nextHit. Returns the
// direct light.
fn vertexRays(p: vec3f, n: vec3f, own: u32, mis: bool) -> vec3f {
  var e = vec3f(0.0);
  let count = params.lights + select(0u, 1u, params.emitters > 0u);
  for (var i = 0u; i <= count; i++) {
    var dir = vec3f(0.0, 1.0, 0.0);
    var add = vec3f(0.0);
    var start = p;
    var near = params.bias;
    var far = 3.4e38;
    skipFace = own;
    skipLight = BVH_MISS;
    if (i == count) {
      nextOrigin = p + n * params.bias;
      nextDir = hemisphere(n);
      dir = nextDir;
      start = nextOrigin;
      near = 0.0;
      skipFace = BVH_MISS;
    } else if (i == params.lights) {
      // Emitting triangle by power (binary search of the cumulative table), then a uniform point on it.
      let base = params.lights * 4u;
      let r0 = random();
      var lo = 0u;
      var hi = params.emitters - 1u;
      while (lo < hi) {
        let mid = (lo + hi) / 2u;
        if (lightData[base + mid].x > r0) { hi = mid; } else { lo = mid + 1u; }
      }
      let t = bitcast<u32>(lightData[base + lo].y);
      let v0 = triangles[t * 4u].xyz;
      let e1 = triangles[t * 4u + 1u].xyz - v0;
      let e2 = triangles[t * 4u + 2u].xyz - v0;
      let su = sqrt(random());
      let r2 = random();
      let w = v0 + (1.0 - r2) * su * e1 + r2 * su * e2 - p;
      let distance = length(w);
      dir = w / distance;
      let cx = dot(n, dir);
      let cl = -dot(normalize(cross(e1, e2)), dir);
      let em = triangles[t * 4u + 3u];
      if (!(cx > 0.0 && cl > 0.0) || t == own) { continue; }
      var weight = cx * cl / (distance * distance * em.w);
      if (mis) { weight *= powerWeight(em.w * distance * distance * PI / (cl * cx)); }
      add = em.xyz * weight;
      far = distance - params.bias;
      skipLight = t;
    } else {
      let l = lightAt(i);
      let kind = u32(l.kind.x);
      if (kind == 0u) { e += l.rgb.xyz; continue; }
      if (kind >= 4u) {
        let q = areaSample(l, p, n);
        if (!(q.w > 0.0)) { continue; }
        let w = q.xyz - p;
        let distance = length(w);
        dir = w / distance;
        add = l.rgb.xyz * q.w;
        far = distance - params.bias;
      } else {
        dir = l.direction.xyz;
        var scale = 1.0;
        if (kind != 1u) {
          let to = l.position.xyz - p;
          let d = length(to);
          if (d == 0.0) { continue; }
          dir = to / d;
          var reach = 0.0;
          if (l.kind.y > 0.0) { reach = pow(d / l.kind.y, 4.0); }
          let fade = clamp(1.0 - reach, 0.0, 1.0);
          scale = fade * fade / max(pow(max(d, 1e-6), l.kind.z), 0.000244140625);
          if (kind == 3u) {
            let c = -dot(dir, l.direction.xyz);
            let low = l.position.w;
            let high = l.direction.w;
            if (high > low) {
              let t = clamp((c - low) / (high - low), 0.0, 1.0);
              scale *= t * t * (3.0 - 2.0 * t);
            } else {
              scale *= select(0.0, 1.0, c >= low);
            }
          }
          far = d;
        }
        let lambert = dot(n, dir);
        if (!(lambert > 0.0 && scale > 0.0)) { continue; }
        add = l.rgb.xyz * scale * lambert;
        // Directional: a ray from just off the surface. Point and spot: the segment to the light from the surface
        // itself, skipping the receiving triangle.
        if (kind == 1u) {
          start = p + n * params.bias;
          near = 0.0;
          skipFace = BVH_MISS;
        }
      }
    }
    var h = BVHHit(far, BVH_MISS, vec3f(0.0), false);
    if (far > near) { h = bvhTrace(start, dir, near, far, 0u, i < count); }
    if (i == count) { nextHit = h; } else if (h.face == BVH_MISS) { e += add; }
  }
  return e;
}

fn hemisphere(n: vec3f) -> vec3f {
  let sign = select(-1.0, 1.0, n.z >= 0.0);
  let k = -1.0 / (sign + n.z);
  let m = n.x * n.y * k;
  let t = vec3f(1.0 + sign * n.x * n.x * k, sign * m, -sign * n.x);
  let b = vec3f(m, sign + n.y * n.y * k, -n.y);
  let u = random();
  let phi = 6.283185307179586 * random();
  let r = sqrt(u);
  return normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - u)));
}

@compute @workgroup_size(${WORKGROUP})
fn bake(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x + id.y * params.rowThreads;
  if (i >= params.count) { return; }
  let a = texels[i * 2u];
  let b = texels[i * 2u + 1u];
  let p = a.xyz;
  let n = b.xyz;
  let own = bitcast<u32>(a.w);
  rng = pcg(i ^ pcg(params.frame ^ pcg(params.seed)));
  // One cosine-weighted path: its first segment is the AO ray; each bounce adds the light reflected at the hit. Vertex
  // 0 is the texel, vertex k the k-th hit: one vertexRays call for all of them, so Direct3D's compiler, which inlines
  // every call, keeps one copy of the traversal (KB-COMPAT-FXCTIME1).
  var light = vec3f(0.0);
  var open = 1.0;
  var x = p;
  var hn = n;
  var face = own;
  var throughput = vec3f(1.0);
  var hit: BVHHit;
  var origin = p;
  var dir = n;
  for (var bounce = 0u; bounce <= params.bounces; bounce++) {
    if (bounce > 0u) {
      if (hit.face == BVH_MISS) { break; }
      let t0 = triangles[hit.face * 4u];
      let t1 = triangles[hit.face * 4u + 1u];
      let t2 = triangles[hit.face * 4u + 2u];
      let em = triangles[hit.face * 4u + 3u];
      x = origin + dir * hit.distance;
      let g = normalize(cross(t1.xyz - t0.xyz, t2.xyz - t0.xyz));
      // Emission this path finds on a front face, weighted against the light sample taken at the vertex it left
      // (area.ts emissionHit): cosine density cos_x / pi over light density pdf_A d^2 / cos_l.
      let cl = -dot(g, dir);
      let cx = dot(hn, dir);
      if (params.emitters > 0u && em.x + em.y + em.z > 0.0 && cl > 0.0 && cx > 0.0) {
        light += throughput * em.xyz * PI * powerWeight(cx * cl / (PI * em.w * hit.distance * hit.distance));
      }
      hn = select(g, -g, dot(g, dir) > 0.0);
      // Cosine sampling cancels cos / pi: the estimate of irradiance is pi * radiance = albedo * irradiance at the hit.
      throughput *= vec3f(t0.w, t1.w, t2.w);
      face = hit.face;
    }
    let direct = vertexRays(x, hn, face, bounce < params.bounces);
    if (bounce == 0u) {
      light = select(vec3f(0.0), direct, params.direct == 1u);
    } else {
      light += throughput * direct;
    }
    // The sky this vertex's cosine-weighted segment escapes to: pi times its radiance estimates the sky's irradiance.
    if (params.skyZenith.w > 0.0 && nextHit.face == BVH_MISS && (bounce > 0u || params.direct == 1u)) {
      let up = nextDir.y;
      let sky = select(params.skyGround.xyz, mix(params.skyHorizon.xyz, params.skyZenith.xyz, up), up >= 0.0);
      light += throughput * PI * sky;
    }
    origin = nextOrigin;
    dir = nextDir;
    hit = nextHit;
    if (bounce == 0u) {
      open = select(1.0, 0.0, hit.face != BVH_MISS && hit.distance < params.aoDistance);
      if (params.physical == 0u) { light *= open; }
    }
  }
  let sum = sums[i] + vec4f(light, open);
  sums[i] = sum;
  let at = bitcast<u32>(b.w);
  textureStore(live, vec2u(at % params.width, at / params.width), vec4f(sum.xyz / f32(params.frame + 1u), 1.0));
}
`;

function deviceOf(target: GPUTarget): GPUDevice {
  const device = target && 'gpu' in target ? target.gpu : (target as GPUDevice);
  if (!device || typeof (device as GPUDevice).createComputePipeline !== 'function')
    throw new TypeError('GPULightmapBaker needs a GPUDevice or an engine with one; create the engine on WebGPU');
  return device as GPUDevice;
}

function rgbOf(value: readonly number[] | undefined, name: string): number[] {
  const rgb = value ?? [0.8, 0.8, 0.8];
  if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every((v) => v >= 0 && v <= 1))
    throw new RangeError(`GPULightmapBaker ${name} must be 3 values from 0 to 1; pass linear RGB reflectance`);
  return [...rgb];
}

function skyOf(sky: GPULightmapOptions['sky']): Float32Array {
  const out = new Float32Array(12);
  if (sky === undefined) return out;
  const check = (rgb: readonly number[] | undefined, name: string, fallback?: number[]) => {
    const v = rgb ?? fallback;
    if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => c >= 0 && c < Infinity))
      throw new RangeError(`GPULightmapBaker sky ${name} must be 3 finite values 0 or more; pass linear RGB radiance`);
    return v;
  };
  if (!sky || typeof sky !== 'object')
    throw new TypeError('GPULightmapBaker sky must be { zenith, horizon, ground? }; pass linear RGB radiances');
  out.set([...check(sky.zenith, 'zenith'), 1], 0);
  out.set(check(sky.horizon, 'horizon'), 4);
  out.set(check(sky.ground, 'ground', [0, 0, 0]), 8);
  return out;
}

function packLights(lights: readonly BakeLight[]): Float32Array {
  const out = new Float32Array(Math.max(1, lights.length) * LIGHT_FLOATS);
  lights.forEach((l, i) => {
    if (l.visible === false) return;
    const o = i * LIGHT_FLOATS,
      { type, color = [1, 1, 1], intensity = 1, distance = 0, decay = 2, angle = 0, penumbra = 0 } = l;
    if (!(type in TYPES))
      throw new TypeError("GPULightmapBaker light type must be 'ambient', 'directional', 'point' or 'spot'");
    if (!Array.isArray(color) || color.length !== 3)
      throw new TypeError('GPULightmapBaker light color must be linear RGB [r, g, b]; pass three numbers');
    if (!(intensity >= 0 && intensity < Infinity && distance >= 0 && decay >= 0))
      throw new RangeError('GPULightmapBaker light intensity, distance and decay must be finite and 0 or more');
    const dir = l.direction ?? [0, 1, 0],
      dl = Math.hypot(...dir) || 1,
      position = l.position ?? [0, 0, 0];
    if (type === 'spot' && !(angle > 0 && angle <= Math.PI / 2 && penumbra >= 0 && penumbra <= 1))
      throw new RangeError('GPULightmapBaker spot light needs an angle in (0, pi/2] and a penumbra 0 to 1');
    out.set([TYPES[type], distance, decay, 0], o);
    out.set([color[0] * intensity, color[1] * intensity, color[2] * intensity, 0], o + 4);
    out.set([dir[0] / dl, dir[1] / dl, dir[2] / dl, Math.cos(angle * (1 - penumbra))], o + 8);
    out.set([position[0], position[1], position[2], Math.cos(angle)], o + 12);
  });
  return out;
}

/**
 * Bakes a triangle mesh's lightmap on the GPU, progressively: each {@link step} adds passes, and {@link texture} (an
 * rgba16float storage texture at the lightmap size) holds the running mean, ready to sample while the bake goes on.
 * {@link read} returns the same record as `bakeMeshLightmap` (`@margoengine/lightmap/mesh`), dilated and encoded.
 */
export class GPULightmapBaker {
  readonly device: GPUDevice;
  /** The live lightmap: mean light per texel so far, rgba16float, row 0 at the top. Undilated; empty texels stay 0. */
  readonly texture: GPUTexture;
  readonly width: number;
  readonly height: number;
  /** Texels baked (covered by a triangle). */
  readonly samples: number;
  /** 'physical' when baked with `radiometry: 'physical'` (irradiance): `applyLightmap` then draws it Lambertian. */
  readonly radiometry?: 'physical';
  #passes = 0;
  #disposed = false;
  #bvh: GPUMeshBVH;
  #buffers: GPUBuffer[];
  #params: GPUBuffer;
  #sums: GPUBuffer;
  #pipeline: GPUComputePipeline;
  #groups: GPUBindGroup[];
  #setup: Prepared;
  #settings: Settings;

  private constructor(
    device: GPUDevice,
    setup: Prepared,
    bvh: GPUMeshBVH,
    settings: Settings,
    triangles: Float32Array,
    lights: Float32Array,
  ) {
    this.device = device;
    this.#setup = setup;
    this.#bvh = bvh;
    this.#settings = settings;
    this.width = setup.width;
    this.height = setup.height;
    this.samples = setup.covered.length;
    if (settings.physical) this.radiometry = 'physical';
    const buffer = (data: ArrayBufferView & { byteLength: number }, usage: number) => {
      const b = device.createBuffer({
        size: Math.max(16, Math.ceil(data.byteLength / 16) * 16),
        usage,
      });
      device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength);
      return b;
    };
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      texels = new Float32Array(this.samples * 8),
      words = new Uint32Array(texels.buffer);
    for (let i = 0; i < this.samples; i++) {
      texels.set(setup.points.subarray(i * 3, i * 3 + 3), i * 8);
      texels.set(setup.normals.subarray(i * 3, i * 3 + 3), i * 8 + 4);
      words[i * 8 + 3] = setup.owner[i];
      words[i * 8 + 7] = setup.covered[i];
    }
    this.#params = device.createBuffer({
      size: 96,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#sums = device.createBuffer({
      size: Math.max(16, this.samples * 16),
      usage: S | GPUBufferUsage.COPY_SRC,
    });
    this.#buffers = [buffer(texels, S), buffer(lights, S), buffer(triangles, S)];
    this.texture = device.createTexture({
      size: [this.width, this.height],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const module = device.createShaderModule({
      code: shader(bvhWGSL({ group: 0, binding: 0, accept: 'skipOwn' })),
    });
    this.#pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'bake' },
    });
    this.#groups = [
      device.createBindGroup({
        layout: this.#pipeline.getBindGroupLayout(0),
        entries: bvh.bindings(),
      }),
      device.createBindGroup({
        layout: this.#pipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.#params } },
          { binding: 1, resource: { buffer: this.#buffers[0] } },
          { binding: 2, resource: { buffer: this.#buffers[1] } },
          { binding: 3, resource: { buffer: this.#buffers[2] } },
          { binding: 4, resource: { buffer: this.#sums } },
          { binding: 5, resource: this.texture.createView() },
        ],
      }),
    ];
  }

  /**
   * Prepares a bake: finds the texels on the CPU, uploads them, the lights and the tree, and compiles the shader. Takes
   * a GPUDevice or an engine (its `gpu`). Throws as `bakeMeshLightmap` does for bad input, before any GPU work.
   */
  static async create(
    target: GPUTarget,
    mesh: LightmapMesh,
    options: GPULightmapOptions = {},
  ): Promise<GPULightmapBaker> {
    const device = deviceOf(target),
      bounces = inRange(options.bounces ?? 0, 0, 8, 'GPULightmapBaker bounces');
    if (bounces > 0 && options.radiometry !== 'physical')
      throw new TypeError("GPULightmapBaker bounces need radiometry 'physical'; set it or bake without bounces");
    const direct = options.direct;
    if (direct !== undefined && typeof direct !== 'boolean')
      throw new TypeError('GPULightmapBaker direct must be true or false; pass a boolean or leave it out');
    if ((options.sky !== undefined || direct === false) && options.radiometry !== 'physical')
      throw new TypeError("GPULightmapBaker sky and direct: false need radiometry 'physical'; set it");
    skyOf(options.sky);
    const albedo = rgbOf(options.albedo, 'albedo'),
      occluderAlbedo = (options.occluders ?? []).map((o, i) => rgbOf(o?.albedo ?? albedo, `occluder ${i} albedo`)),
      setup = prepare(mesh, { ...options, maxRays: 67108864 }, 'GPULightmapBaker', () => 0),
      point = packLights(setup.lights),
      area = packAreaLights(options.areaLights, options.tubeLights, 'GPULightmapBaker'),
      emitters = emittersOf(
        'GPULightmapBaker',
        [
          {
            emissive: options.emissive,
            faces: setup.meshTriangles,
            label: 'mesh',
          },
          ...setup.occluderTriangles.map((faces, i) => ({
            emissive: options.occluders?.[i]?.emissive,
            faces,
            label: `occluder ${i}`,
          })),
        ],
        setup.positions,
        setup.indices,
      ),
      count = setup.lights.length + area.length / AREA_FLOATS,
      // Each light's 16 floats (point lights, then rectangles and tubes), then 4 per emitting triangle.
      lights = new Float32Array(Math.max(4, count * 16 + (emitters?.faces.length ?? 0) * 4)),
      table = new Uint32Array(lights.buffer);
    lights.set(point.subarray(0, setup.lights.length * 16));
    lights.set(area, setup.lights.length * 16);
    emitters?.faces.forEach((face, k) => {
      lights[count * 16 + k * 4] = emitters.cdf[k];
      table[count * 16 + k * 4 + 1] = face;
    });
    // Per face of the tree (mesh first, then each occluder): corners with reflectance, then emission, for bounce hits.
    const triangles = new Float32Array((setup.indices.length / 3) * 16);
    let next = setup.meshTriangles,
      group = -1;
    for (let t = 0; t < setup.indices.length / 3; t++) {
      if (t === next) next += setup.occluderTriangles[++group];
      const rgb = group < 0 ? albedo : occluderAlbedo[group];
      for (let k = 0; k < 3; k++) {
        const v = setup.indices[t * 3 + k] * 3;
        triangles.set([setup.positions[v], setup.positions[v + 1], setup.positions[v + 2], rgb[k]], (t * 4 + k) * 4);
      }
      if (emitters) triangles.set(emitters.face.subarray(t * 4, t * 4 + 4), (t * 4 + 3) * 4);
    }
    await checkpoint(options.signal);
    const bvh = GPUMeshBVH.forShader(device, MeshBVH.build({ positions: setup.positions, indices: setup.indices }));
    device.pushErrorScope('validation');
    const baker = new GPULightmapBaker(
      device,
      setup,
      bvh,
      {
        seed: setup.seed,
        lights: count,
        emitters: emitters?.faces.length ?? 0,
        bounces,
        physical: setup.physical,
        bias: setup.bias,
        aoDistance: setup.aoDistance,
        direct: direct !== false,
        sky: skyOf(options.sky),
      },
      triangles,
      lights,
    );
    const error = await device.popErrorScope();
    if (error) {
      baker[Symbol.dispose]();
      throw new MargoError(
        'unsupported',
        `GPULightmapBaker could not build its pipeline: ${error.message}; check the device limits`,
      );
    }
    return baker;
  }

  /** Passes done so far. */
  get passes(): number {
    return this.#passes;
  }

  /** Runs `passes` more passes (1 to 64) in one submission and waits for the GPU to finish them. */
  async step(passes = 1): Promise<void> {
    if (this.#disposed) throw new MargoError('state', 'GPULightmapBaker is disposed; create a new one');
    inRange(passes, 1, 64, 'GPULightmapBaker step passes');
    // A mesh whose UV1 covers no texel still counts its passes, so read() works and a bake loop ends.
    if (!this.samples) {
      this.#passes += passes;
      return;
    }
    const s = this.#settings,
      groups = Math.ceil(this.samples / WORKGROUP),
      x = Math.min(groups, 32768),
      y = Math.ceil(groups / x);
    for (let n = 0; n < passes; n++) {
      const data = new ArrayBuffer(96),
        u = new Uint32Array(data),
        f = new Float32Array(data);
      u.set([
        this.samples,
        this.#passes + n,
        s.seed,
        s.lights,
        s.bounces,
        s.physical ? 1 : 0,
        this.width,
        x * WORKGROUP,
      ]);
      f.set([s.bias, s.aoDistance], 8);
      u[10] = s.emitters;
      u[11] = s.direct ? 1 : 0;
      f.set(s.sky, 12);
      this.device.queue.writeBuffer(this.#params, 0, data);
      const encoder = this.device.createCommandEncoder(),
        pass = encoder.beginComputePass();
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#groups[0]);
      pass.setBindGroup(1, this.#groups[1]);
      pass.dispatchWorkgroups(x, y);
      pass.end();
      this.device.queue.submit([encoder.finish()]);
    }
    this.#passes += passes;
    await this.device.queue.onSubmittedWorkDone();
  }

  /** Reads the mean so far back and returns it as `bakeMeshLightmap` does: dilated, encoded RGBA8 and float. */
  async read(): Promise<MeshLightmap> {
    if (this.#disposed) throw new MargoError('state', 'GPULightmapBaker is disposed; create a new one');
    if (!this.#passes) throw new MargoError('state', 'GPULightmapBaker has run no passes; call step() first');
    const sumsBytes = Math.max(16, this.samples * 16),
      staging = this.device.createBuffer({
        size: sumsBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
      encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.#sums, 0, staging, 0, sumsBytes);
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      const sums = new Float32Array(staging.getMappedRange(0, sumsBytes).slice(0)),
        light = new Float32Array(this.samples * 3),
        ao = new Float32Array(this.samples);
      for (let i = 0; i < this.samples; i++) {
        for (let a = 0; a < 3; a++) light[i * 3 + a] = sums[i * 4 + a] / this.#passes;
        ao[i] = sums[i * 4 + 3] / this.#passes;
      }
      return encode(this.#setup, light, ao, this.samples * (this.#passes * (1 + this.#settings.bounces)));
    } finally {
      staging.destroy();
    }
  }

  [Symbol.dispose](): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const b of [...this.#buffers, this.#params, this.#sums]) b.destroy();
    this.texture.destroy();
    this.#bvh[Symbol.dispose]();
  }
}

/** Bakes on the GPU to completion: {@link GPULightmapBaker} with `passes` passes, then {@link GPULightmapBaker.read}. */
export async function bakeMeshLightmapGPU(
  target: GPUTarget,
  mesh: LightmapMesh,
  options: GPUBakeOptions = {},
): Promise<MeshLightmap> {
  const total = inRange(options.passes ?? 256, 1, 65536, 'bakeMeshLightmapGPU passes'),
    each = inRange(options.passesPerStep ?? 8, 1, 64, 'bakeMeshLightmapGPU passesPerStep');
  using baker = await GPULightmapBaker.create(target, mesh, options);
  while (baker.passes < total) {
    await baker.step(Math.min(each, total - baker.passes));
    options.onProgress?.(baker.passes, total);
    await checkpoint(options.signal);
  }
  return baker.read();
}
