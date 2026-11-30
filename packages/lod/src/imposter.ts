/// <reference lib="esnext.disposable" preserve="true" />
import {
  Geometry,
  PbrMaterial,
  type EngineKernel,
  type Mesh,
} from "@margoengine/core";
import {
  engineRuntime,
  meshRuntime,
  type Engine,
  type PassContext,
} from "@margoengine/core/extension";
import { GLTFAsset, PBRModel } from "@margoengine/gltf/pbr-model";
import { neutralShader } from "../../shared/display.js";
import type { MutableVec3, Vec3 } from "@margoengine/math";
import { MargoError } from "@margoengine/math/errors";
import { fadeTest } from "./fade-pattern.js";
import { ggxDOf, smithGCorrelatedFloat } from "../../shared/light-terms.js";
import { normalMatrix } from "./attributes.js";
import {
  coreDoc,
  imposterParts,
  setUvs,
  type ImposterPart,
  type Part,
} from "./parts.js";
export type { ImposterPart } from "./parts.js";
declare const GPUBufferUsage: {
  UNIFORM: number;
  COPY_DST: number;
  MAP_READ: number;
};
declare const GPUTextureUsage: {
  TEXTURE_BINDING: number;
  COPY_DST: number;
  COPY_SRC: number;
  RENDER_ATTACHMENT: number;
};
declare const GPUMapMode: { READ: number };
/**
 * A core Geometry (with `material`), a core Mesh, or a gltf/pbr model (loaded glTF or `@margoengine/materials` mesh), baked in its
 * root's local space. A Mesh with child meshes bakes its whole visible subtree as it is at bake time (a CAD subassembly), each
 * part with its own material.
 */
export type ImposterSource =
  | Geometry
  | Mesh
  | PBRModel
  | readonly ImposterPart[];
/** How an `Imposter` bakes its atlas: `frames²` views of `frameSize²` pixels each. Invalid values throw RangeError. */
export interface ImposterOptions {
  /** Views per side of the octahedral grid, 4-32. Default 12 (144 views). */ frames?: number;
  /** Pixels per view, a power of two 16-1024. Default 128. */
  frameSize?: number;
  /** Material for a Geometry source. Default core's PbrMaterial. */
  material?: PbrMaterial;
  /** Also bakes the source's emissive colour, in an atlas of its own (RGBA8, so it stops at 1). Default false. */
  emissive?: boolean;
  /** Sets the source's pose just before each bake, the first and any after a device restore: a gltf\/pbr model only. */
  pose?: () => void;
  /** Multiplies the bounding sphere, for a pose reaching past the bind-pose bounds a skinned model reports. Default 1. */
  margin?: number;
  /**
   * Subsamples a texel side, 1, 2 or 4. Above 1 each view renders that many times larger and resolves to soft coverage:
   * alpha the covered share, the colour premultiplied by it (linear light), the normal and depth the covered
   * subsamples' mean (the mean depth tracks the near tree's colour better than the front-most leaf's). The
   * draw then takes alpha as coverage (alpha to coverage under MSAA) instead of sharpening it. Default 1 (binary
   * coverage), 4 with `foliage`.
   */
  samples?: number;
  /**
   * Bakes and relights a crown of leaves, whose normals scatter inside a texel: the metalness slot of the normal atlas
   * holds the spread instead, the mean resultant length r of the covered subsamples' normals (Toksvig 2005), and the
   * emissive atlas (always allocated) holds their mean n_y^2 in its alpha, and an R8 atlas (`up`, level 0 only) their
   * mean max(0, n_y). The draw blends them by each texel's own alpha and lights the pixel with the mean clamped cosine
   * of a lobe with the two moments, corrected toward the third as the sun rises ({@link leafShade}), its specular
   * widened to the lobe. Metalness reads 0. Unless they are given, takes 22 `frames` of 64 texels, `hemisphere`, 4
   * `samples` and 4 `parallaxSteps`: about 39 MB of atlas with its mipmaps. Default false.
   */
  foliage?: boolean;
  /**
   * Lays the views out hemi-octahedrally, over the upper hemisphere only (a view from below the horizon draws the
   * horizon's): for an object seen from above or level, such as a tree, 22 hemi frames are about as dense as 31 full
   * ones. Default false, true with `foliage`.
   */
  hemisphere?: boolean;
  /**
   * Parallax steps each view takes onto its depth before it is read, 1 to 8: each further step reads the depth where
   * the last one landed (relief mapping's fixed-point search; Policarpo, Oliveira and Comba 2005), so the three views
   * agree on thin, deep shapes like a crown. Default 1, 4 with `foliage`.
   */
  parallaxSteps?: number;
}
/** What {@link ImposterFrames.bake} takes: an imposter's options and the frames of the animation. */
export interface ImposterFramesOptions extends Omit<ImposterOptions, "pose"> {
  /** Animation frames, 2 or more. */
  count: number;
  /** Puts the source in frame `index`, as `animation.seek` does. */
  pose(index: number): void;
  /** Frames a second an instance plays at; 0 holds `lod.frame`. Default 0. */
  fps?: number;
}
/** CPU copy of an atlas for caching: `color` is RGBA8 sRGB albedo with coverage alpha, `normal` raw float16 RGBA (octahedral normal, depth, packed roughness/metalness). */
export interface ImposterData {
  frames: number;
  frameSize: number;
  center: MutableVec3;
  radius: number;
  shading: "core" | "gltf";
  color: Uint8Array;
  normal: Uint16Array;
  /** RGBA8 sRGB emissive, when baked with `emissive`. */
  emissive?: Uint8Array;
  /** Subsamples a texel side it was baked with; above 1 the colour is premultiplied and drawn as soft coverage. Default 1. */
  samples?: number;
  /** Baked with `foliage`: the normal atlas holds the spread in place of metalness, `emissive` the mean n_y^2 in its alpha. Default false. */
  foliage?: boolean;
  /** Hemi-octahedral views. Default false. */
  hemisphere?: boolean;
  /** Parallax steps of the draw, 1 to 8. Default 1. */
  parallaxSteps?: number;
  /**
   * RGBA8 leaf atlas of a `foliage` bake with `leafTransmission` parts: the mean face toward the view (octahedral, x and
   * y as 0..1), its mean resultant length and the share of the texel on leaves.
   */
  leaf?: Uint8Array;
  /**
   * R8 atlas of a `foliage` bake: the mean max(0, n_y) of the texel's normals, in the bake's space. Data exported before
   * it existed draws the two-moment lobe alone.
   */
  up?: Uint8Array;
  /**
   * RGBA8 sRGB atlas of a bake whose materials pass light through (KHR_materials_diffuse_transmission): the transmission
   * colour times its factor, premultiplied by coverage as the colour is. Data exported before it existed draws none.
   */
  transmit?: Uint8Array;
}

// Octahedral directions with +y at the grid centre and -y at the corners; the sign helper keeps zero on the positive side.
const octWGSL = `fn lod_sgn(v:vec2f)->vec2f {return select(vec2f(-1.0),vec2f(1.0),v>=vec2f(0.0));}
fn lod_decode(e:vec2f)->vec3f {var n=vec3f(e.x,1.0-abs(e.x)-abs(e.y),e.y);if(n.y<0.0){let f=(1.0-abs(e.yx))*lod_sgn(e);n=vec3f(f.x,n.y,f.y);}return normalize(n);}
fn lod_encode(n:vec3f)->vec2f {let p=n.xz/(abs(n.x)+abs(n.y)+abs(n.z));return select(p,(1.0-abs(p.yx))*lod_sgn(p),n.y<0.0);}
fn lod_hdecode(e:vec2f)->vec3f {let p=vec2f(e.x+e.y,e.x-e.y)*0.5;return normalize(vec3f(p.x,1.0-abs(p.x)-abs(p.y),p.y));}
fn lod_hencode(n:vec3f)->vec2f {let m=vec3f(n.x,max(n.y,0.0),n.z);let p=m.xz/(abs(m.x)+m.y+abs(m.z));return vec2f(p.x+p.y,p.x-p.y);}
fn lod_tile_dir(e:vec2f,hemi:bool)->vec3f {if(hemi){return lod_hdecode(e);}return lod_decode(e);}
fn lod_view_cell(n:vec3f,hemi:bool)->vec2f {if(hemi){return lod_hencode(n);}return lod_encode(n);}
fn lod_basis(d:vec3f)->mat3x3f {let r=normalize(cross(select(vec3f(0.0,1.0,0.0),vec3f(0.0,0.0,1.0),abs(d.y)>0.999),d));return mat3x3f(r,cross(d,r),d);}`;
const sgn = (v: number) => (v >= 0 ? 1 : -1),
  cross = (a: Vec3, b: Vec3): MutableVec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  unit = (v: Vec3): MutableVec3 => {
    const l = Math.hypot(...v);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
/**
 * Unit direction of octahedral coordinates (x, y), each -1..1: +y at the centre (0, 0), -y at the corners. Inverse of
 * {@link octEncode}; matches the WGSL `lod_decode`.
 */
export function octDecode(x: number, y: number): MutableVec3 {
  const h = 1 - Math.abs(x) - Math.abs(y);
  return unit(
    h < 0
      ? [(1 - Math.abs(y)) * sgn(x), h, (1 - Math.abs(x)) * sgn(y)]
      : [x, h, y],
  );
}
/** Octahedral coordinates, each -1..1, of a nonzero direction `d` (any length). Inverse of {@link octDecode}. */
export function octEncode(d: Vec3): [number, number] {
  const s = Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]),
    x = d[0] / s,
    y = d[2] / s;
  return d[1] < 0
    ? [(1 - Math.abs(y)) * sgn(x), (1 - Math.abs(x)) * sgn(y)]
    : [x, y];
}
/**
 * Unit direction of hemi-octahedral coordinates (x, y), each -1..1: the upper hemisphere over the whole square, +y at
 * the centre and the horizon on the edges (Brucks 2018). Inverse of {@link hemiEncode}; matches the WGSL `lod_hdecode`.
 */
export function hemiDecode(x: number, y: number): MutableVec3 {
  const px = (x + y) / 2,
    pz = (x - y) / 2;
  return unit([px, 1 - Math.abs(px) - Math.abs(pz), pz]);
}
/** Hemi-octahedral coordinates of a nonzero direction; one below the horizon reads as the horizon. Inverse of {@link hemiDecode}. */
export function hemiEncode(d: Vec3): [number, number] {
  const y = Math.max(0, d[1]),
    s = Math.abs(d[0]) + y + Math.abs(d[2]),
    px = d[0] / s,
    pz = d[2] / s;
  return [px + pz, px - pz];
}
/** View direction (object centre towards the camera) of atlas tile column i, row j on an n×n grid, hemi-octahedral with `hemisphere`. */
export const frameDirection = (
  i: number,
  j: number,
  n: number,
  hemisphere = false,
): MutableVec3 =>
  (hemisphere ? hemiDecode : octDecode)(
    (i / (n - 1)) * 2 - 1,
    (j / (n - 1)) * 2 - 1,
  );
/** Screen right and up of a view; matches the WGSL `lod_basis`. */
export function frameBasis(d: Vec3): [MutableVec3, MutableVec3] {
  const r = unit(cross(Math.abs(d[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0], d));
  return [r, cross(d, r)];
}
/** Orthographic clip matrix of one view of the sphere (center, radius): x right, y up, reversed-Z depth with 1 at the camera side. */
export function frameMatrix(
  d: Vec3,
  c: Vec3,
  r: number,
  out = new Float32Array(16),
): Float32Array {
  const [x, y] = frameBasis(d),
    dot = (a: Vec3) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  out.fill(0);
  for (let k = 0; k < 3; k++) {
    out[k * 4] = x[k] / r;
    out[k * 4 + 1] = y[k] / r;
    out[k * 4 + 2] = d[k] / (2 * r);
  }
  out[12] = -dot(x) / r;
  out[13] = -dot(y) / r;
  out[14] = 0.5 - dot(d) / (2 * r);
  out[15] = 1;
  return out;
}
/**
 * Early return added to gltf/pbr's beauty fragment: albedo (mode 0), octahedral normal, depth and roughness*32+metalness
 * in 31 steps each (mode 1, exact in float16), emissive (mode 2), or the leaf pass (mode 3): the octahedral face toward
 * the view, from the screen derivatives of the position (the card itself, not its shading normal), and 1 on a
 * `leafTransmission` part (its second texture coordinates' x, which a bake of parts sets to 1 on such a part and 0 on
 * the others; only a bake of parts draws the leaf pass), else 0.
 */
export function bakeShader(code: string, group: number): string {
  let found = false;
  const out = code.replace(
    /@fragment fn fragment\([\s\S]*?let s=surface\(i,front\);/,
    (head) => {
      found = true;
      return (
        head +
        `\n  let lod_face=-cross(dpdx(i.position),dpdy(i.position));\n  if(lod_bake.x<5.0){return lod_bake_out(s,i.clip.z,lod_face,i.uv.z);}`
      );
    },
  );
  if (!found)
    throw new MargoError(
      "unsupported",
      "Imposter baking requires the gltf/pbr shader; pass the shader of a gltf/pbrModel",
    );
  return (
    `@group(${group}) @binding(96) var<uniform> lod_bake:vec4f;\n${octWGSL}\nfn lod_dt(s:Surface)->vec4f {return ${/struct Surface \{[^}]*\bdt:vec4f/.test(code) ? "s.dt" : "vec4f(0.0)"};}\nfn lod_bake_out(s:Surface,z:f32,face:vec3f,leaf:f32)->vec4f {let dt=lod_dt(s);if(lod_bake.x>3.5){return vec4f(dt.rgb*dt.w,1.0);}if(lod_bake.x<0.5){return vec4f(s.base.rgb*(1.0-dt.w),1.0);}if(lod_bake.x>2.5){return vec4f(lod_encode(select(vec3f(0.0,1.0,0.0),normalize(face),dot(face,face)>0.0)),select(0.0,1.0,leaf>0.0),1.0);}if(lod_bake.x>1.5){return vec4f(s.emissive,1.0);}return vec4f(lod_encode(normalize(s.n)),z*2.0-1.0,round(s.roughness*31.0)*32.0+round(s.metal*31.0));}\n` +
    out
  );
}
const mipCode = `struct Out {@builtin(position) clip:vec4f,@location(0) uv:vec2f}
@vertex fn vertex(@builtin(vertex_index) i:u32)->Out {let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));var o:Out;o.clip=vec4f(p[i],0,1);o.uv=p[i]*vec2f(0.5,-0.5)+0.5;return o;}
@group(0) @binding(0) var image:texture_2d<f32>;@group(0) @binding(1) var imageSampler:sampler;
@fragment fn fragment(i:Out)->@location(0) vec4f {return textureSample(image,imageSampler,i.uv);}`;
/**
 * The soft coverage resolve of a bake rendered `samples` times larger: per texel, alpha the covered share and the colour
 * premultiplied by it (linear light, as the sRGB targets read and write), emissive the mean, and over the covered
 * subsamples the normalised mean normal, the mean depth and the mean roughness and metalness steps. With `foliage` the
 * metalness slot holds the mean resultant length of the normals in 31 steps instead (Toksvig 2005), and a third
 * target (the emissive atlas, black without `emissive`) their mean n_y^2 in its alpha ({@link upResolveCode} writes
 * the third moment). A texel with no covered
 * subsample stays clear, but for its depth: the mean depth of the covered subsamples of the 8 texels around it (0
 * when none is covered), so a parallax step that lands beside a leaf stays on that leaf's surface.
 */
// An empty texel keeps a zero normal and spread but takes the mean depth of its neighbours' covered subsamples (one
// ring, a pull-push fill as the Lumigraph's; Gortler et al. 1996): the draw's parallax steps read depth wherever the
// bilinear alpha reaches, and the centre plane there sent a ray beside a lone leaf back to the centre.
export function resolveCode(
  samples: number,
  foliage: boolean,
  emissive: boolean,
  leaf = false,
): string {
  if (samples === 1 && !foliage) return binaryResolveCode(emissive);
  const glow = emissive || foliage;
  return `${octWGSL}
@group(0) @binding(0) var albedo:texture_2d<f32>;@group(0) @binding(1) var normal:texture_2d<f32>;${emissive ? "@group(0) @binding(2) var glow:texture_2d<f32>;" : ""}${leaf ? `@group(0) @binding(${emissive ? 3 : 2}) var leafView:texture_2d<f32>;` : ""}
struct Out {@location(0) albedo:vec4f,@location(1) normal:vec4f${glow ? ",@location(2) glow:vec4f" : ""}${leaf ? ",@location(3) leaf:vec4f" : ""}}
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
@fragment fn fragment(@builtin(position) p:vec4f)->Out {
 let o=vec2u(p.xy)*${samples}u;var c=vec4f(0.0);var e=vec3f(0.0);var m=vec3f(0.0);var z=0.0;var yy=0.0;var rm=vec2f(0.0);var k=0.0;var face=vec3f(0.0);var leaves=0.0;
 for(var y=0u;y<${samples}u;y++){for(var x=0u;x<${samples}u;x++){
  let t=vec2i(o+vec2u(x,y));let a=textureLoad(albedo,t,0);c+=vec4f(a.rgb*a.a,a.a);${emissive ? "e+=textureLoad(glow,t,0).rgb;" : ""}
  if(a.a>0.5){let n=textureLoad(normal,t,0);let d=lod_decode(n.xy);m+=d;yy+=d.y*d.y;z+=n.z;let packed=floor(n.w/32.0);rm+=vec2f(packed,n.w-packed*32.0);k+=1.0;${leaf ? "let q=textureLoad(leafView,t,0);if(q.z>0.5){face+=lod_decode(q.xy);leaves+=1.0;}" : ""}}
 }}
 let count=${samples * samples}.0;var out:Out;out.albedo=c/count;${glow ? `out.glow=vec4f(e/count,${foliage ? "yy/max(k,1.0)" : "c.a/count"});` : ""}
 if(k<0.5){let side=vec2i(textureDimensions(albedo));var zs=0.0;var ks=0.0;
  for(var dy=-1;dy<=1;dy++){for(var dx=-1;dx<=1;dx++){for(var y=0;y<${samples};y++){for(var x=0;x<${samples};x++){
   let t=vec2i(o)+vec2i(dx*${samples}+x,dy*${samples}+y);
   if(all(t>=vec2i(0))&&all(t<side)){if(textureLoad(albedo,t,0).a>0.5){zs+=textureLoad(normal,t,0).z;ks+=1.0;}}
  }}}}
  out.normal=vec4f(0.0,0.0,zs/max(ks,1.0),0.0);return out;}
${leaf ? "\n let f=length(face);out.leaf=select(vec4f(0.0),vec4f(lod_encode(face/max(f,1e-20))*0.5+0.5,clamp(f/max(leaves,1.0),0.0,1.0),leaves/k),f>1e-6);" : ""}
 let l=length(m);let second=${foliage ? "round(clamp(l/k,0.0,1.0)*31.0)" : "round(rm.y/k)"};
 out.normal=vec4f(lod_encode(select(vec3f(0.0,1.0,0.0),m/max(l,1e-20),l>1e-6)),z/k,round(rm.x/k)*32.0+second);return out;
}`;
}
/**
 * A foliage bake's third moment (KB-LOD-OCTFOLIAGE1): per texel the mean max(0, n_y) of the covered subsamples' normals,
 * 0 where none is covered. A pass of its own: with a leaf atlas the soft resolve's four targets take the 32 bytes a
 * sample WebGPU allows colour attachments (maxColorAttachmentBytesPerSample), and an R8 target would pass it.
 */
export function upResolveCode(samples: number): string {
  return `${octWGSL}
@group(0) @binding(0) var albedo:texture_2d<f32>;@group(0) @binding(1) var normal:texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {
 let o=vec2u(p.xy)*${samples}u;var up=0.0;var k=0.0;
 for(var y=0u;y<${samples}u;y++){for(var x=0u;x<${samples}u;x++){let t=vec2i(o+vec2u(x,y));
  if(textureLoad(albedo,t,0).a>0.5){up+=max(lod_decode(textureLoad(normal,t,0).xy).y,0.0);k+=1.0;}}}
 return vec4f(up/max(k,1.0),0.0,0.0,1.0);
}`;
}
/**
 * A transmissive bake's light through it (KB-SCATTER-TEXTUREDLOD1): per texel the mean over the subsamples of the
 * transmission colour times its factor, each weighted by the albedo's coverage there, so the atlas is premultiplied by
 * coverage as the colour is, and the draw divides both by the same alpha. A pass of its own, as {@link upResolveCode}:
 * the soft resolve's targets are at WebGPU's 32 bytes a sample.
 */
export function transmitResolveCode(samples: number): string {
  return `@group(0) @binding(0) var albedo:texture_2d<f32>;@group(0) @binding(1) var transmit:texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {
 let o=vec2u(p.xy)*${samples}u;var t=vec3f(0.0);var a=0.0;
 for(var y=0u;y<${samples}u;y++){for(var x=0u;x<${samples}u;x++){let at=vec2i(o+vec2u(x,y));let c=textureLoad(albedo,at,0).a;t+=textureLoad(transmit,at,0).rgb*c;a+=c;}}
 let count=${samples * samples}.0;return vec4f(t/count,a/count);
}`;
}
/**
 * The resolve of a binary bake (one sample, KB-LOD-BINARYHOLES1): every texel a surface drew is kept exactly as the
 * view wrote it; a texel none drew (alpha 0) takes the mean depth of its covered neighbours, as the soft resolve's
 * holes do, instead of the centre plane the clear left there.
 */
export function binaryResolveCode(emissive: boolean): string {
  return `${octWGSL}
@group(0) @binding(0) var albedo:texture_2d<f32>;@group(0) @binding(1) var normal:texture_2d<f32>;${emissive ? "@group(0) @binding(2) var glow:texture_2d<f32>;" : ""}
struct Out {@location(0) albedo:vec4f,@location(1) normal:vec4f${emissive ? ",@location(2) glow:vec4f" : ""}}
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}
@fragment fn fragment(@builtin(position) p:vec4f)->Out {
 let o=vec2i(p.xy);var out:Out;out.albedo=textureLoad(albedo,o,0);${emissive ? "out.glow=textureLoad(glow,o,0);" : ""}
 if(out.albedo.a>0.0){out.normal=textureLoad(normal,o,0);return out;}
 let side=vec2i(textureDimensions(albedo));var zs=0.0;var ks=0.0;
 for(var dy=-1;dy<=1;dy++){for(var dx=-1;dx<=1;dx++){let t=o+vec2i(dx,dy);
  if(all(t>=vec2i(0))&&all(t<side)){if(textureLoad(albedo,t,0).a>0.5){zs+=textureLoad(normal,t,0).z;ks+=1.0;}}}}
 out.normal=vec4f(0.0,0.0,zs/max(ks,1.0),0.0);return out;
}`;
}
function mipmaps(device: GPUDevice, texture: GPUTexture): void {
  const format = texture.format,
    module = device.createShaderModule({ code: mipCode }),
    pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format }] },
    });
  const sampler = device.createSampler({
      minFilter: "linear",
      magFilter: "linear",
    }),
    encoder = device.createCommandEncoder(),
    level = (baseMipLevel: number) =>
      texture.createView({ baseMipLevel, mipLevelCount: 1 });
  for (let i = 1; i < texture.mipLevelCount; i++) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: level(i),
          loadOp: "clear",
          storeOp: "store",
          clearValue: [0, 0, 0, 0],
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: level(i - 1) },
          { binding: 1, resource: sampler },
        ],
      }),
    );
    pass.draw(3);
    pass.end();
  }
  device.queue.submit([encoder.finish()]);
}
/** A static gltf/pbr copy of core parts (80-byte vertices, one primitive per part, transforms applied), set up without registering a draw pass. */
function coreModel(engine: Engine, parts: readonly Part[]): PBRModel {
  const prepared = parts.map(coreVertices),
    { doc, images } = coreDoc(parts),
    model = new PBRModel(
      engine,
      new GLTFAsset(doc as ConstructorParameters<typeof GLTFAsset>[0], []),
      images,
      [prepared],
    );
  try {
    model.setup(engine);
  } catch (error) {
    model.dispose();
    throw error;
  }
  return model;
}
/**
 * A part's gltf/pbr vertices (80 bytes: position, normal, tangent, uv 0 at floats 12 and 13, uv 1, colour) with its
 * transform applied, and its indices.
 */
export function coreVertices({
  geometry: g,
  matrix: m = identity,
  uvs,
  leaf,
}: Part): { vertices: Float32Array; indices: Uint32Array } {
  // Normals transform by the cofactor matrix; a mirroring transform also flips the winding so front faces stay front.
  const v = g.vertices,
    count = v.length / 6,
    out = new Float32Array(count * 20),
    { c, mirrored } = normalMatrix(m);
  for (let i = 0; i < count; i++) {
    const s = i * 6,
      o = i * 20,
      x = v[s],
      y = v[s + 1],
      z = v[s + 2],
      a = v[s + 3],
      b = v[s + 4],
      e = v[s + 5],
      nx = c[0] * a + c[3] * b + c[6] * e,
      ny = c[1] * a + c[4] * b + c[7] * e,
      nz = c[2] * a + c[5] * b + c[8] * e,
      l = Math.hypot(nx, ny, nz);
    out[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[o + 3] = 1;
    if (l) {
      out[o + 4] = nx / l;
      out[o + 5] = ny / l;
      out[o + 6] = nz / l;
    } else out[o + 5] = 1;
    if (uvs) {
      out[o + 12] = uvs[i * 2];
      out[o + 13] = uvs[i * 2 + 1];
    }
    // The second texture coordinates (no core part samples them) mark a leaf part for the bake's leaf pass.
    if (leaf) out[o + 14] = 1;
    out.fill(1, o + 16, o + 20);
  }
  let indices = g.indices;
  if (mirrored) {
    indices = indices.slice();
    for (let i = 0; i < indices.length; i += 3) {
      const t = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = t;
    }
  }
  if (uvs) setUvs(out, uvs);
  return { vertices: out, indices };
}
const keys = ["x", "y", "z", "qx", "qy", "qz", "qw", "sx", "sy", "sz"] as const,
  identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/**
 * Runs `fn` with mesh `id` unparented, at the identity transform and unhidden, after a transform tick, so world matrices read
 * inside are relative to that mesh; restores it (and ticks again) afterwards.
 */
function inLocalSpace<T>(e: Engine, id: number, fn: () => T): T {
  const store = e.store,
    t = store.transforms,
    saved = keys.map((k) => t[k][id]),
    parent = store.parents[id],
    hidden = store.hidden[id];
  try {
    keys.forEach((k, i) => {
      t[k][id] = +(i >= 6);
    });
    store.parents[id] = -1;
    store.hidden[id] = 0;
    store.tick(false);
    return fn();
  } finally {
    keys.forEach((k, i) => {
      t[k][id] = saved[i];
    });
    store.parents[id] = parent;
    store.hidden[id] = hidden;
    store.tick(false);
  }
}
/** The visible meshes with geometry in a mesh's subtree (itself included), with transforms relative to it. */
function subtree(
  e: Engine,
  root: Mesh,
  material: PbrMaterial | undefined,
): Part[] {
  const node = meshRuntime(root);
  node.check();
  const id = node.id,
    store = e.store;
  return inLocalSpace(e, id, () => {
    const parts: Part[] = [];
    // ponytail: one scan of every mesh per bake, O(meshes x depth); fine for one imposter per distinct subassembly design.
    for (const mesh of e.meshes.values()) {
      if (!mesh.geometry || !store.visible[mesh.id]) continue;
      let p = mesh.id;
      for (let depth = 0; p !== id && p >= 0 && depth < 64; depth++)
        p = store.parents[p];
      if (p === id)
        parts.push({
          geometry: mesh.geometry,
          material:
            mesh.id === id ? (material ?? mesh.material) : mesh.material,
          matrix: mesh.matrix.slice(),
        });
    }
    return parts;
  });
}

/**
 * Octahedral imposter atlas: `frames`² orthographic views of an object over the whole sphere of directions, baked on the
 * GPU into albedo + coverage and normal + depth + roughness/metalness. Use it as the last level of a `LODSystem` level list.
 * @throws RangeError / TypeError from `bake` and `fromData` when options, the source or the data are invalid.
 * @throws MargoError from `export()`: `'disposed'` after `dispose()`, `'state'` when there is no atlas to read.
 */
export class Imposter {
  readonly frames: number;
  readonly frameSize: number;
  /** Subsamples a texel side of the bake (1: binary coverage). */
  readonly samples: number;
  /** Baked and relit as foliage. */
  readonly foliage: boolean;
  /** Hemi-octahedral views. */
  readonly hemisphere: boolean;
  /** Parallax steps of the draw. */
  readonly parallaxSteps: number;
  /** Holds a leaf atlas: baked as `foliage` from `leafTransmission` parts, or restored with `leaf` data. */
  readonly leafy: boolean;
  readonly center: MutableVec3 = [0, 0, 0];
  radius = 1;
  readonly shading: "core" | "gltf";
  disposed = false;
  /** @internal */ color?: GPUTexture; /** @internal */
  normal?: GPUTexture; /** @internal */
  glow?: GPUTexture; /** @internal */
  leaf?: GPUTexture; /** @internal */
  up?: GPUTexture; /** @internal */
  transmit?: GPUTexture; /** @internal */
  uniform?: GPUBuffer; /** @internal */
  device?: GPUDevice;
  private source?: Part[] | PBRModel;
  private data?: ImposterData;
  private readonly emissive: boolean;
  /** Holds a transmission atlas: a glTF source with KHR_materials_diffuse_transmission, or `transmit` data. */
  private readonly transmits: boolean;
  private readonly pose?: () => void;
  private readonly margin: number;
  private constructor(
    private readonly engine: Engine,
    source: ImposterSource | undefined,
    data: ImposterData | undefined,
    {
      foliage = false,
      frames = foliage ? 22 : 12,
      frameSize = foliage ? 64 : 128,
      material,
      emissive = false,
      pose,
      margin = 1,
      samples = foliage ? 4 : 1,
      hemisphere = foliage,
      parallaxSteps = foliage ? 4 : 1,
    }: ImposterOptions,
  ) {
    if (
      !Number.isInteger(frames) ||
      frames < 4 ||
      frames > 32 ||
      !Number.isInteger(Math.log2(frameSize)) ||
      frameSize < 16 ||
      frameSize > 1024
    )
      throw new RangeError(
        "Imposter frames 4-32, frameSize a power of two 16-1024; use 4 to 32 frames and a power-of-two frame size from 16 to 1024",
      );
    if (material !== undefined && !(material instanceof PbrMaterial))
      throw new TypeError("Expected a PbrMaterial");
    if (!(margin >= 1 && margin < Infinity))
      throw new RangeError(
        "Imposter margin must be 1 or more; pass a finite scale",
      );
    if (pose !== undefined && typeof pose !== "function")
      throw new TypeError(
        "Imposter pose must be a function; pass one that poses the source",
      );
    if (![1, 2, 4].includes(samples))
      throw new RangeError("Imposter samples must be 1, 2 or 4");
    if (
      !Number.isInteger(parallaxSteps) ||
      parallaxSteps < 1 ||
      parallaxSteps > 8
    )
      throw new RangeError("Imposter parallaxSteps must be an integer 1 to 8");
    this.samples = samples;
    this.foliage = !!foliage;
    this.hemisphere = !!hemisphere;
    this.parallaxSteps = parallaxSteps;
    this.emissive = !!emissive || (!!data?.emissive && !data.foliage);
    this.pose = pose;
    this.margin = margin;
    this.frames = frames;
    this.frameSize = frameSize;
    this.data = data;
    if (source instanceof Geometry)
      this.source = [
        { geometry: source, material: material ?? new PbrMaterial() },
      ];
    else if (source instanceof PBRModel) this.source = source;
    else if (Array.isArray(source))
      this.source = imposterParts(source as readonly ImposterPart[]);
    else if (source) {
      this.source = subtree(engine, source as Mesh, material);
      if (!this.source.length)
        throw new TypeError("Imposter mesh needs a geometry");
    } else if (!data) throw new TypeError("Expected an imposter source");
    this.leafy = data
      ? !!data.leaf
      : Array.isArray(this.source) && this.source.some((p) => p.leaf);
    this.transmits = data
      ? !!data.transmit
      : this.source instanceof PBRModel &&
        this.source.primitives.some((p) => !!p.material.extended?.diffuseTransmission);
    if (this.leafy && !this.foliage)
      throw new RangeError(
        "Imposter leafTransmission parts need a foliage bake; pass foliage: true",
      );
    this.shading = data
      ? data.shading
      : this.source instanceof PBRModel
        ? "gltf"
        : "core";
  }
  /** Bakes now (WebGPU). Keep the source alive, or keep `export()` data, if the device may be lost: the atlas is rebuilt from it. */
  static bake(
    engine: EngineKernel,
    source: ImposterSource,
    options: ImposterOptions = {},
  ): Imposter {
    const i = new Imposter(engineRuntime(engine), source, undefined, options);
    i.ready();
    return i;
  }
  /** Restores an atlas saved with `export()`, without the source. */
  static fromData(engine: EngineKernel, data: ImposterData): Imposter {
    const size = data?.frames * data?.frameSize,
      ok =
        data &&
        data.color instanceof Uint8Array &&
        data.normal instanceof Uint16Array &&
        data.color.length === size * size * 4 &&
        data.normal.length === size * size * 4 &&
        (data.emissive === undefined ||
          (data.emissive instanceof Uint8Array &&
            data.emissive.length === size * size * 4)) &&
        ["core", "gltf"].includes(data.shading) &&
        [undefined, 1, 2, 4].includes(data.samples) &&
        [undefined, true, false].includes(data.foliage) &&
        [undefined, true, false].includes(data.hemisphere) &&
        (data.parallaxSteps === undefined ||
          (Number.isInteger(data.parallaxSteps) &&
            data.parallaxSteps >= 1 &&
            data.parallaxSteps <= 8)) &&
        (!data.foliage || data.emissive !== undefined) &&
        (data.leaf === undefined ||
          (data.leaf instanceof Uint8Array &&
            data.leaf.length === size * size * 4 &&
            !!data.foliage)) &&
        (data.transmit === undefined ||
          (data.transmit instanceof Uint8Array &&
            data.transmit.length === size * size * 4)) &&
        (data.up === undefined ||
          (data.up instanceof Uint8Array &&
            data.up.length === size * size &&
            !!data.foliage)) &&
        data.radius > 0 &&
        data.center?.length === 3 &&
        data.center.every(Number.isFinite);
    if (!ok)
      throw new TypeError(
        "Invalid imposter data; pass the result of Imposter.export()",
      );
    const i = new Imposter(engineRuntime(engine), undefined, data, {
      frames: data.frames,
      frameSize: data.frameSize,
      samples: data.samples ?? 1,
      foliage: data.foliage ?? false,
      hemisphere: data.hemisphere ?? false,
      parallaxSteps: data.parallaxSteps ?? 1,
    });
    i.center.splice(0, 3, ...data.center);
    i.radius = data.radius;
    i.ready();
    return i;
  }
  get size(): number {
    return this.frames * this.frameSize;
  }
  /** @internal Brings the atlas onto the engine's current device (re-bake or re-upload after a device restore); false if nothing can be drawn. */
  ready(): boolean {
    const device = this.engine.gpu;
    if (this.disposed || !device) return false;
    if (this.device === device) return !!this.color;
    this.release();
    this.device = device;
    if (this.source instanceof PBRModel && this.source.disposed)
      this.source = undefined;
    if (!this.data && !this.source) return false;
    const size = this.size;
    if (size > device.limits.maxTextureDimension2D)
      throw new RangeError(
        "Imposter atlas exceeds device limit; use fewer frames or a smaller frame size",
      );
    this.color = device.createTexture({
      size: [size, size],
      format: "rgba8unorm-srgb",
      mipLevelCount: Math.max(1, Math.log2(this.frameSize) - 2),
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.normal = device.createTexture({
      size: [size, size],
      format: "rgba16float",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    });
    // Without leaf data the shader reads one clear texel.
    this.leaf = device.createTexture({
      size: this.leafy ? [size, size] : [1, 1],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    });
    if (!this.leafy)
      device.queue.writeTexture(
        { texture: this.leaf },
        new Uint8Array(4),
        { bytesPerRow: 4 },
        [1, 1],
      );
    // A foliage bake's mean max(0, n_y); otherwise the shader reads one clear texel.
    this.up = device.createTexture({
      size: this.foliage ? [size, size] : [1, 1],
      format: "r8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    });
    if (!this.foliage)
      device.queue.writeTexture(
        { texture: this.up },
        new Uint8Array(4),
        { bytesPerRow: 4 },
        [1, 1],
      );
    // A transmissive source's light through it; otherwise the shader reads one black texel.
    this.transmit = device.createTexture({
      size: this.transmits ? [size, size] : [1, 1],
      format: "rgba8unorm-srgb",
      mipLevelCount: this.transmits ? this.color.mipLevelCount : 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (!this.transmits)
      device.queue.writeTexture(
        { texture: this.transmit },
        new Uint8Array(4),
        { bytesPerRow: 4 },
        [1, 1],
      );
    this.uniform = device.createBuffer({
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // Without an emissive atlas the shader reads one black texel; foliage keeps its mean n_y^2 in the alpha.
    const full = this.emissive || this.foliage;
    this.glow = device.createTexture({
      size: full ? [size, size] : [1, 1],
      format: "rgba8unorm-srgb",
      mipLevelCount: full ? this.color.mipLevelCount : 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (!full)
      device.queue.writeTexture(
        { texture: this.glow },
        new Uint8Array(4),
        { bytesPerRow: 4 },
        [1, 1],
      );
    if (this.data) {
      device.queue.writeTexture(
        { texture: this.color },
        this.data.color as Uint8Array<ArrayBuffer>,
        { bytesPerRow: size * 4 },
        [size, size],
      );
      device.queue.writeTexture(
        { texture: this.normal },
        this.data.normal as Uint16Array<ArrayBuffer>,
        { bytesPerRow: size * 8 },
        [size, size],
      );
      if (this.data.leaf)
        device.queue.writeTexture(
          { texture: this.leaf },
          this.data.leaf as Uint8Array<ArrayBuffer>,
          { bytesPerRow: size * 4 },
          [size, size],
        );
      if (this.data.up)
        device.queue.writeTexture(
          { texture: this.up },
          this.data.up as Uint8Array<ArrayBuffer>,
          { bytesPerRow: size },
          [size, size],
        );
      if (this.data.transmit)
        device.queue.writeTexture(
          { texture: this.transmit },
          this.data.transmit as Uint8Array<ArrayBuffer>,
          { bytesPerRow: size * 4 },
          [size, size],
        );
      if (this.data.emissive)
        device.queue.writeTexture(
          { texture: this.glow },
          this.data.emissive as Uint8Array<ArrayBuffer>,
          { bytesPerRow: size * 4 },
          [size, size],
        );
    } else this.bake(device, this.source!);
    mipmaps(device, this.color);
    if (full) mipmaps(device, this.glow);
    if (this.transmits) mipmaps(device, this.transmit);
    device.queue.writeBuffer(
      this.uniform,
      0,
      new Float32Array([
        ...this.center,
        this.radius,
        this.frames,
        size,
        +(this.shading === "gltf"),
        this.frameSize,
        +(this.samples > 1),
        +this.foliage,
        +this.hemisphere,
        this.parallaxSteps,
        +this.leafy,
        +(this.foliage && (!this.data || !!this.data.up)),
        0,
        0,
      ]),
    );
    return true;
  }
  private bake(device: GPUDevice, source: Part[] | PBRModel): void {
    const e = this.engine,
      store = e.store,
      n = this.frames,
      fs = this.frameSize,
      // Each view renders `samples` times larger and resolves to the frame size; a binary bake's resolve keeps every
      // drawn texel and fills its holes' depth (KB-LOD-BINARYHOLES1).
      rs = fs * this.samples,
      temp = Array.isArray(source),
      model = Array.isArray(source) ? coreModel(e, source) : source;
    const id = meshRuntime(model.root).id,
      t = store.transforms,
      saved = keys.map((k) => t[k][id]),
      parent = store.parents[id],
      hidden = store.hidden[id],
      scratch: Array<GPUTexture | GPUBuffer> = [];
    let remove = () => {};
    try {
      // Bake in the root's local space: unparented, identity transform, visible.
      keys.forEach((k, i) => {
        t[k][id] = +(i >= 6);
      });
      store.parents[id] = -1;
      store.hidden[id] = 0;
      if (this.pose) this.pose();
      store.tick(false);
      if (model.prepareDeformation) {
        const encoder = device.createCommandEncoder();
        model.prepareDeformation({ backend: "webgpu", device, encoder });
        device.queue.submit([encoder.finish()]);
      }
      const min = [Infinity, Infinity, Infinity],
        max = [-Infinity, -Infinity, -Infinity],
        points: number[] = [];
      // Every drawn copy counts: a primitive's own instances (EXT_mesh_gpu_instancing) place it at node x instance
      // (KB-LOD-BAKEINSTANCES1).
      const m = new Float64Array(16);
      for (const p of model.primitives) {
        const n = p.node.matrix,
          v = p.vertices,
          inst = p.instances,
          copies = inst ? inst.count : 1;
        for (let j = 0; j < copies; j++) {
          if (inst) {
            const d = inst.data,
              o = j * 24;
            for (let col = 0; col < 4; col++)
              for (let r = 0; r < 4; r++)
                m[col * 4 + r] =
                  n[r] * d[o + col * 4] +
                  n[4 + r] * d[o + col * 4 + 1] +
                  n[8 + r] * d[o + col * 4 + 2] +
                  n[12 + r] * d[o + col * 4 + 3];
          } else m.set(n);
          for (let i = 0; i < v.length; i += 20)
            for (let r = 0; r < 3; r++) {
              const x =
                m[r] * v[i] +
                m[4 + r] * v[i + 1] +
                m[8 + r] * v[i + 2] +
                m[12 + r];
              points.push(x);
              min[r] = Math.min(min[r], x);
              max[r] = Math.max(max[r], x);
            }
        }
      }
      const c = this.center;
      for (let r = 0; r < 3; r++) c[r] = (min[r] + max[r]) / 2;
      let radius = 0;
      for (let i = 0; i < points.length; i += 3)
        radius = Math.max(
          radius,
          Math.hypot(
            points[i] - c[0],
            points[i + 1] - c[1],
            points[i + 2] - c[2],
          ),
        );
      this.radius = radius * 1.01 * this.margin || 1e-3;
      if (rs > device.limits.maxTextureDimension2D)
        throw new RangeError(
          "Imposter frameSize times samples exceeds device limit; use fewer samples or a smaller frame size",
        );
      const target = (format: GPUTextureFormat, side = rs) => {
        const texture = device.createTexture({
          size: [side, side],
          format,
          usage:
            GPUTextureUsage.RENDER_ATTACHMENT |
            GPUTextureUsage.COPY_SRC |
            (side === rs ? GPUTextureUsage.TEXTURE_BINDING : 0),
        });
        scratch.push(texture);
        return texture;
      };
      const albedo = target("rgba8unorm-srgb"),
        normal = target("rgba16float"),
        depth = target("depth32float"),
        glow = this.emissive ? target("rgba8unorm-srgb") : undefined,
        leafTarget = this.leafy ? target("rgba16float") : undefined,
        transmitTarget = this.transmits ? target("rgba8unorm-srgb") : undefined,
        transmitView = transmitTarget?.createView(),
        views = [albedo, normal, depth].map((texture) => texture.createView()),
        glowView = glow?.createView(),
        leafView = leafTarget?.createView();
      // The resolve: one full-screen triangle a view into frame-size targets, copied to the atlas in place of the views.
      const out = [
          target("rgba8unorm-srgb", fs),
          target("rgba16float", fs),
          ...(glow || this.foliage ? [target("rgba8unorm-srgb", fs)] : []),
          ...(leafTarget ? [target("rgba8unorm", fs)] : []),
        ],
        // A foliage bake's third moment, resolved in a pass of its own (upResolveCode).
        upTarget = this.foliage ? target("r8unorm", fs) : undefined,
        // Where each resolved target is copied in the atlas.
        into = [
          this.color!,
          this.normal!,
          ...(glow || this.foliage ? [this.glow!] : []),
          ...(leafTarget ? [this.leaf!] : []),
        ],
        outViews = out.map((texture) => texture.createView());
      const resolveModule = device.createShaderModule({
          code: resolveCode(this.samples, this.foliage, !!glow, this.leafy),
        }),
        resolvePipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: { module: resolveModule, entryPoint: "vertex" },
          fragment: {
            module: resolveModule,
            entryPoint: "fragment",
            targets: out.map((texture) => ({ format: texture.format })),
          },
        }),
        resolveGroup = device.createBindGroup({
          layout: resolvePipeline.getBindGroupLayout(0),
          entries: [
            views[0],
            views[1],
            ...(glowView ? [glowView] : []),
            ...(leafView ? [leafView] : []),
          ].map((resource, binding) => ({ binding, resource })),
        });
      let upResolve:
        | { pipeline: GPURenderPipeline; group: GPUBindGroup; view: GPUTextureView }
        | undefined;
      if (upTarget) {
        const module = device.createShaderModule({
            code: upResolveCode(this.samples),
          }),
          pipeline = device.createRenderPipeline({
            layout: "auto",
            vertex: { module, entryPoint: "vertex" },
            fragment: {
              module,
              entryPoint: "fragment",
              targets: [{ format: "r8unorm" }],
            },
          });
        upResolve = {
          pipeline,
          view: upTarget.createView(),
          group: device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [views[0], views[1]].map((resource, binding) => ({
              binding,
              resource,
            })),
          }),
        };
      }
      // The light through a transmissive source, resolved in a pass of its own against the albedo's coverage.
      let transmitResolve:
        | { pipeline: GPURenderPipeline; group: GPUBindGroup; view: GPUTextureView; target: GPUTexture }
        | undefined;
      if (transmitView) {
        const module = device.createShaderModule({
            code: transmitResolveCode(this.samples),
          }),
          pipeline = device.createRenderPipeline({
            layout: "auto",
            vertex: { module, entryPoint: "vertex" },
            fragment: {
              module,
              entryPoint: "fragment",
              targets: [{ format: "rgba8unorm-srgb" }],
            },
          }),
          resolved = target("rgba8unorm-srgb", fs);
        transmitResolve = {
          pipeline,
          target: resolved,
          view: resolved.createView(),
          group: device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [views[0], transmitView].map((resource, binding) => ({
              binding,
              resource,
            })),
          }),
        };
      }
      const modes = [0, 1, 2, 3, 4].map((mode) => {
        const buffer = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        scratch.push(buffer);
        device.queue.writeBuffer(buffer, 0, new Float32Array([mode, 0, 0, 0]));
        return buffer;
      });
      let mode = 0;
      remove = model.addLighting({
        owner: e,
        shader: bakeShader,
        bindings: () => [{ binding: 96, resource: { buffer: modes[mode] } }],
      });
      // The offscreen bake supplies fields read by PBRModel.draw without the
      // engine frame's scene callback and presentation attachments.
      const camera = {
          matrix: new Float32Array(16),
          position: [0, 0, 1],
          target: [0, 0, 0],
        },
        context = {
          backend: "webgpu",
          device,
          camera,
          descriptor: {
            multisample: { count: 1 },
            depthStencil: { format: "depth32float" },
          },
        } as unknown as Extract<PassContext, { backend: "webgpu" }>;
      const clearDepth = {
        view: views[2],
        depthClearValue: 0,
        depthLoadOp: "clear",
        depthStoreOp: "store",
      } as const;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          frameMatrix(
            frameDirection(i, j, n, this.hemisphere),
            c,
            this.radius,
            camera.matrix,
          );
          const encoder = (context.encoder = device.createCommandEncoder());
          encoder
            .beginRenderPass({
              colorAttachments: [0, 1].map((k) => ({
                view: views[k],
                loadOp: "clear",
                storeOp: "store",
                clearValue: [0, 0, 0, 0],
              })),
              depthStencilAttachment: clearDepth,
            })
            .end();
          mode = 0;
          context.format = "rgba8unorm-srgb";
          model.draw(context, "beauty", views[0], views[2]);
          encoder
            .beginRenderPass({
              colorAttachments: [],
              depthStencilAttachment: clearDepth,
            })
            .end();
          mode = 1;
          context.format = "rgba16float";
          model.draw(context, "beauty", views[1], views[2]);
          if (glowView) {
            encoder
              .beginRenderPass({
                colorAttachments: [
                  {
                    view: glowView,
                    loadOp: "clear",
                    storeOp: "store",
                    clearValue: [0, 0, 0, 0],
                  },
                ],
                depthStencilAttachment: clearDepth,
              })
              .end();
            mode = 2;
            context.format = "rgba8unorm-srgb";
            model.draw(context, "beauty", glowView, views[2]);
          }
          if (leafView) {
            encoder
              .beginRenderPass({
                colorAttachments: [
                  {
                    view: leafView,
                    loadOp: "clear",
                    storeOp: "store",
                    clearValue: [0, 0, 0, 0],
                  },
                ],
                depthStencilAttachment: clearDepth,
              })
              .end();
            mode = 3;
            context.format = "rgba16float";
            model.draw(context, "beauty", leafView, views[2]);
          }
          if (transmitView) {
            encoder
              .beginRenderPass({
                colorAttachments: [
                  {
                    view: transmitView,
                    loadOp: "clear",
                    storeOp: "store",
                    clearValue: [0, 0, 0, 0],
                  },
                ],
                depthStencilAttachment: clearDepth,
              })
              .end();
            mode = 4;
            context.format = "rgba8unorm-srgb";
            model.draw(context, "beauty", transmitView, views[2]);
          }
          {
            const pass = encoder.beginRenderPass({
              colorAttachments: outViews.map((view) => ({
                view,
                loadOp: "clear",
                storeOp: "store",
                clearValue: [0, 0, 0, 0],
              })),
            });
            pass.setPipeline(resolvePipeline);
            pass.setBindGroup(0, resolveGroup);
            pass.draw(3);
            pass.end();
          }
          if (upResolve) {
            const pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: upResolve.view,
                  loadOp: "clear",
                  storeOp: "store",
                  clearValue: [0, 0, 0, 0],
                },
              ],
            });
            pass.setPipeline(upResolve.pipeline);
            pass.setBindGroup(0, upResolve.group);
            pass.draw(3);
            pass.end();
            encoder.copyTextureToTexture(
              { texture: upTarget! },
              { texture: this.up!, origin: [i * fs, j * fs] },
              [fs, fs],
            );
          }
          if (transmitResolve) {
            const pass = encoder.beginRenderPass({
              colorAttachments: [
                {
                  view: transmitResolve.view,
                  loadOp: "clear",
                  storeOp: "store",
                  clearValue: [0, 0, 0, 0],
                },
              ],
            });
            pass.setPipeline(transmitResolve.pipeline);
            pass.setBindGroup(0, transmitResolve.group);
            pass.draw(3);
            pass.end();
            encoder.copyTextureToTexture(
              { texture: transmitResolve.target },
              { texture: this.transmit!, origin: [i * fs, j * fs] },
              [fs, fs],
            );
          }
          out.forEach((from, k) =>
            encoder.copyTextureToTexture(
              { texture: from },
              { texture: into[k], origin: [i * fs, j * fs] },
              [fs, fs],
            ),
          );
          device.queue.submit([encoder.finish()]);
        }
    } finally {
      remove();
      keys.forEach((k, i) => {
        t[k][id] = saved[i];
      });
      store.parents[id] = parent;
      store.hidden[id] = hidden;
      store.tick(false);
      for (const resource of scratch) resource.destroy();
      if (temp) model.dispose();
    }
  }
  /** Reads the atlas back for caching (IndexedDB, a file); `Imposter.fromData` restores it without baking. */
  async export(): Promise<ImposterData> {
    if (!this.ready())
      throw new MargoError(
        this.disposed ? "disposed" : "state",
        "Imposter has no atlas; bake a new one or restore it with Imposter.fromData",
      );
    const device = this.device!,
      size = this.size;
    const read = async (texture: GPUTexture, bytes: number) => {
      const row = Math.ceil((size * bytes) / 256) * 256,
        buffer = device.createBuffer({
          size: row * size,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
        encoder = device.createCommandEncoder();
      try {
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: row }, [
          size,
          size,
        ]);
        device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(buffer.getMappedRange()),
          out = new Uint8Array(size * size * bytes);
        for (let y = 0; y < size; y++)
          out.set(
            mapped.subarray(y * row, y * row + size * bytes),
            y * size * bytes,
          );
        buffer.unmap();
        return out;
      } finally {
        buffer.destroy();
      }
    };
    const color = await read(this.color!, 4),
      normal = await read(this.normal!, 8),
      emissive =
        this.emissive || this.foliage ? await read(this.glow!, 4) : undefined,
      leaf = this.leafy ? await read(this.leaf!, 4) : undefined,
      up = this.foliage ? await read(this.up!, 1) : undefined,
      transmit = this.transmits ? await read(this.transmit!, 4) : undefined;
    return {
      frames: this.frames,
      frameSize: this.frameSize,
      center: [...this.center],
      radius: this.radius,
      shading: this.shading,
      samples: this.samples,
      foliage: this.foliage,
      hemisphere: this.hemisphere,
      parallaxSteps: this.parallaxSteps,
      color,
      normal: new Uint16Array(normal.buffer),
      ...(emissive ? { emissive } : {}),
      ...(leaf ? { leaf } : {}),
      ...(up ? { up } : {}),
      ...(transmit ? { transmit } : {}),
    };
  }
  private release(): void {
    this.color?.destroy();
    this.normal?.destroy();
    this.glow?.destroy();
    this.leaf?.destroy();
    this.up?.destroy();
    this.transmit?.destroy();
    this.uniform?.destroy();
    this.color =
      this.normal =
      this.glow =
      this.leaf =
      this.up =
      this.transmit =
      this.uniform =
        undefined;
    this.device = undefined;
  }
  dispose(): void {
    this.disposed = true;
    this.release();
    this.source = this.data = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}

/**
 * An animation as imposters: one atlas per frame, baked from a source posed by `pose(index)`. As a level, each instance
 * plays it from `lod.frame` at `fps`; instances on one frame draw together, so a forest on 8 frames is 8 draws.
 * @throws RangeError for a `count` below 2 or an `fps` below 0; as {@link Imposter.bake} otherwise.
 */
export class ImposterFrames {
  fps: number;
  constructor(
    readonly imposters: readonly Imposter[],
    fps = 0,
  ) {
    if (
      !(imposters?.length >= 2) ||
      imposters.some((i) => !(i instanceof Imposter))
    )
      throw new RangeError(
        "ImposterFrames needs 2 or more imposters; pass one per frame",
      );
    if (!(fps >= 0 && fps < Infinity))
      throw new RangeError(
        "ImposterFrames fps must be 0 or more; pass frames a second",
      );
    this.fps = fps;
  }
  /** Bakes `count` atlases now (WebGPU). Keep the source alive if the device may be lost: the atlases rebake from it. */
  static bake(
    engine: EngineKernel,
    source: ImposterSource,
    options: ImposterFramesOptions,
  ): ImposterFrames {
    const {
      count,
      pose,
      fps = 0,
      ...rest
    } = options ?? ({} as ImposterFramesOptions);
    if (!Number.isInteger(count) || count < 2)
      throw new RangeError("ImposterFrames needs a count of 2 or more");
    if (typeof pose !== "function")
      throw new TypeError(
        "ImposterFrames needs a pose function; pass one that puts the source in a frame",
      );
    return new ImposterFrames(
      Array.from({ length: count }, (_, i) =>
        Imposter.bake(engine, source, { ...rest, pose: () => pose(i) }),
      ),
      fps,
    );
  }
  /** Local bounding radius: the largest frame's. */
  get radius(): number {
    return Math.max(...this.imposters.map((i) => i.radius));
  }
  dispose(): void {
    for (const imposter of this.imposters) imposter.dispose();
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}

/**
 * The mean of max(0, n . l) over the normals of a foliage texel, from two moments: `mean` the mean normal (its length
 * the spread r, Toksvig 2005) and `yy` the mean n_y^2. n . l is taken as a Gaussian with mean `mean . l` and the
 * lobe's variance: n_y's own, yy - mean_y^2, and the rest of 1 - r^2 shared evenly by the two horizontal axes (two
 * moments a texel, as LEAN mapping keeps them; Olano and Baker 2010). Its rectified mean is m Phi(m/s) + s phi(m/s),
 * Phi by Page's tanh form (1977). r = 1 is the clamped cosine; normals spread evenly (mean 0, yy 1/3) give 0.23.
 *
 * With `up`, the texel's mean max(0, n_y) (a foliage bake's third moment), the Gaussian's error under an overhead sun
 * is known exactly, up less its value at l = +y, and is added back weighted by max(0, l_y)^2: exact for an overhead
 * sun, the two-moment lobe at the horizon. A sparse crown's n_y is bounded by 1 and leans up, which the Gaussian's
 * tails do not follow, so the two moments alone read 3 to 5 percent dark under a high sun (KB-LOD-OCTFOLIAGE1).
 */
export function leafShade(
  mean: Vec3,
  yy: number,
  l: Vec3,
  up?: number,
): number {
  if (up !== undefined) {
    const ly = Math.max(0, l[1]);
    return Math.max(
      0,
      leafShade(mean, yy, l) +
        (up - leafShade(mean, yy, [0, 1, 0])) * ly * ly,
    );
  }
  const r = Math.min(1, Math.hypot(mean[0], mean[1], mean[2])),
    vy = Math.max(0, yy - mean[1] * mean[1]),
    h = Math.max(0, (1 - r * r - vy) / 2),
    mu = mean[0] * l[0] + mean[1] * l[1] + mean[2] * l[2],
    s = Math.sqrt(
      Math.max(1e-8, vy * l[1] * l[1] + h * (l[0] * l[0] + l[2] * l[2])),
    ),
    z = Math.max(-8, Math.min(8, mu / s));
  return (
    mu * 0.5 * (1 + Math.tanh(0.7978845608 * (z + 0.044715 * z * z * z))) +
    s * Math.exp(-0.5 * z * z) * 0.3989422804
  );
}
const leafWGSL = `fn lod_leaf(mean:vec3f,yy:f32,l:vec3f)->f32 {let r=min(length(mean),1.0);let vy=max(yy-mean.y*mean.y,0.0);let h=max((1.0-r*r-vy)*0.5,0.0);let mu=dot(mean,l);let s=sqrt(max(vy*l.y*l.y+h*(l.x*l.x+l.z*l.z),1e-8));let z=clamp(mu/s,-8.0,8.0);return mu*0.5*(1.0+tanh(0.7978845608*(z+0.044715*z*z*z)))+s*exp(-0.5*z*z)*0.3989422804;}
fn lod_leaf_up(mean:vec3f,yy:f32,up:f32,l:vec3f)->f32 {let g=lod_leaf(mean,yy,l);if(up<0.0){return g;}let ly=max(l.y,0.0);return max(g+(up-lod_leaf(mean,yy,vec3f(0.0,1.0,0.0)))*ly*ly,0.0);}`;

/**
 * The four Catmull-Rom weights (Keys 1981 cubic convolution, a = -1/2) of the texels at -1, 0, 1 and 2 around a sample
 * a fraction `t` (0 to 1) past texel 0: they sum to 1, read [0, 1, 0, 0] at t = 0 and reproduce a straight line, so
 * the reconstruction adds no blur of its own. The JS twin of the imposter draw's soft coverage read.
 */
export function cubicWeights(t: number): [number, number, number, number] {
  return [
    (((-t + 2) * t - 1) * t) / 2,
    ((3 * t - 5) * t * t + 2) / 2,
    (((-3 * t + 4) * t + 1) * t) / 2,
    ((t - 1) * t * t) / 2,
  ];
}
// Keys, "Cubic Convolution Interpolation for Digital Image Processing", IEEE TASSP 29(6), 1981; Mitchell and Netravali,
// "Reconstruction Filters in Computer Graphics", SIGGRAPH 1988 (B = 0, C = 1/2). Taps stay inside the tile's own rect
// on that level, so no neighbouring view bleeds in.
const coverWGSL = `fn lod_cubic(t:f32)->vec4f {return vec4f(((-t+2.0)*t-1.0)*t,(3.0*t-5.0)*t*t+2.0,((-3.0*t+4.0)*t+1.0)*t,(t-1.0)*t*t)*0.5;}
fn lod_cover_row(y:f32,x:f32,lo:f32,hi:f32,w:vec4f,level:i32)->f32 {
 return dot(w,vec4f(textureLoad(colorMap,vec2i(vec2f(clamp(x-1.0,lo,hi),y)),level).a,textureLoad(colorMap,vec2i(vec2f(clamp(x,lo,hi),y)),level).a,textureLoad(colorMap,vec2i(vec2f(clamp(x+1.0,lo,hi),y)),level).a,textureLoad(colorMap,vec2i(vec2f(clamp(x+2.0,lo,hi),y)),level).a));
}
fn lod_cover(tile:vec2f,at:vec2f,level:i32)->f32 {
 let scale=exp2(-f32(level));let fs=atlas.grid.w*scale;let lo=tile*fs;let hi=lo+fs-1.0;
 let f=at*vec2f(textureDimensions(colorMap,0))*scale-0.5;let b=floor(f);let wx=lod_cubic(f.x-b.x);let wy=lod_cubic(f.y-b.y);
 let s=wy.x*lod_cover_row(clamp(b.y-1.0,lo.y,hi.y),b.x,lo.x,hi.x,wx,level)+wy.y*lod_cover_row(clamp(b.y,lo.y,hi.y),b.x,lo.x,hi.x,wx,level)
  +wy.z*lod_cover_row(clamp(b.y+1.0,lo.y,hi.y),b.x,lo.x,hi.x,wx,level)+wy.w*lod_cover_row(clamp(b.y+2.0,lo.y,hi.y),b.x,lo.x,hi.x,wx,level);
 return clamp(s,0.0,1.0);
}`;
// Octahedral view grid: Praun & Hoppe 2003, Cigolle et al. 2014 (JCGT 3(2)). Dither: interleaved gradient noise
// (Jimenez 2014). Relight: GGX (Walter et al. 2007) + Schlick, F0 0.04 (glTF 2.0 App. B); roughness floor 0.045 is
// the minimum perceptual roughness of the Filament design document (published engine standard).
/** Draws one atlas: camera-facing quads that reproject the three nearest views (one depth parallax step each), blend them, relight and write per-pixel depth. */
export const imposterShader = `${neutralShader}
${octWGSL}
struct Frame {camera:mat4x4f,eye:vec4f,light:vec4f,radiance:vec4f,options:vec4f}
struct Atlas {center:vec4f,grid:vec4f,look:vec4f,leaf:vec4f}
@group(0) @binding(0) var<uniform> frame:Frame;
struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}
@group(0) @binding(1) var<storage,read> instances:array<Instance>;
@group(0) @binding(2) var colorMap:texture_2d<f32>;
@group(0) @binding(3) var normalMap:texture_2d<f32>;
@group(0) @binding(4) var colorSampler:sampler;
@group(0) @binding(5) var<uniform> atlas:Atlas;
@group(0) @binding(6) var glowMap:texture_2d<f32>;
@group(0) @binding(7) var leafMap:texture_2d<f32>;
@group(0) @binding(9) var upMap:texture_2d<f32>;
@group(0) @binding(11) var transmitMap:texture_2d<f32>;
${fadeTest}
struct Out {@builtin(position) clip:vec4f,@location(0) p:vec3f,@location(1) @interpolate(flat) eye:vec3f,@location(2) @interpolate(flat) a:vec4f,@location(3) @interpolate(flat) b:vec2f,@location(4) @interpolate(flat) w:vec3f,@location(5) @interpolate(flat) id:u32}
struct Pixel {@location(0) color:vec4f,@builtin(frag_depth) depth:f32}
fn lod_cell(p:vec3f,c:vec3f,r:f32,b:mat3x3f)->vec2f {let l=(p-c)/r;return vec2f(dot(l,b[0]),-dot(l,b[1]))*0.5+0.5;}
fn srgb(c:vec3f)->vec3f {let x=clamp(c,vec3f(0.0),vec3f(1.0));return select(x*12.92,1.055*pow(x,vec3f(1.0/2.4))-0.055,x>=vec3f(0.0031308));}
${leafWGSL}
${coverWGSL}
@vertex fn vertex(@builtin(vertex_index) v:u32,@builtin(instance_index) id:u32)->Out {
 let m=instances[id].m;let c=atlas.center.xyz;let r=atlas.center.w;let n=atlas.grid.x;
 let c0=cross(m[1].xyz,m[2].xyz);let eye=transpose(mat3x3f(c0,cross(m[2].xyz,m[0].xyz),cross(m[0].xyz,m[1].xyz)))*(frame.eye.xyz-m[3].xyz)/dot(m[0].xyz,c0);
 // Quad on the sphere's camera-side tangent plane, half-size r: covers the projected sphere for any distance beyond it.
 let view=normalize(eye-c);let basis=lod_basis(view);let corner=vec2f(f32(v&1u),f32(v>>1u))*2.0-1.0;let p=c+view*r+(basis[0]*corner.x+basis[1]*corner.y)*r;
 let g=clamp((lod_view_cell(view,atlas.look.z>0.5)*0.5+0.5)*(n-1.0),vec2f(0.0),vec2f(n-1.0));let base=min(floor(g),vec2f(n-2.0));let f=g-base;
 var o:Out;o.clip=frame.camera*(m*vec4f(p,1.0));o.p=p;o.eye=eye;o.id=id;o.b=base+vec2f(0.0,1.0);
 if(f.x+f.y<1.0){o.a=vec4f(base,base+vec2f(1.0,0.0));o.w=vec3f(1.0-f.x-f.y,f.x,f.y);}
 else{o.a=vec4f(base+vec2f(1.0),base+vec2f(1.0,0.0));o.w=vec3f(f.x+f.y-1.0,1.0-f.y,1.0-f.x);}
 return o;
}
@fragment fn fragment(i:Out)->Pixel {
 let c=atlas.center.xyz;let r=atlas.center.w;let n=atlas.grid.x;let size=vec2f(textureDimensions(normalMap));let ray=i.p-i.eye;
 let tiles=array<vec2f,3>(i.a.xy,i.a.zw,i.b);let weights=array<f32,3>(i.w.x,i.w.y,i.w.z);let levels=f32(textureNumLevels(colorMap))-1.0;
 // Everything is blended by the view weights (no single "best" view), so nothing switches abruptly while the camera turns.
 let foliage=atlas.look.y>0.5;var acc=vec4f(0.0);var emit=vec3f(0.0);var normal=select(vec3f(0.0,1e-5,0.0),vec3f(0.0),foliage);var along=0.0;var surface=vec2f(0.0);var own=0.0;var yy=0.0;var up=0.0;var cover=0.0;var face=vec3f(0.0);var leafOwn=0.0;var thru=vec3f(0.0);
 let soft=atlas.look.x>0.5;let top=min(levels,log2(atlas.grid.w));
 for(var k=0;k<3;k++){
  // Reproject the pixel's ray onto view k's plane through the centre.
  let d=lod_tile_dir(tiles[k]/(n-1.0)*2.0-1.0,atlas.look.z>0.5);let basis=lod_basis(d);let denom=select(dot(ray,d),-0.000001,abs(dot(ray,d))<0.000001);
  let start=dot(c-i.eye,d)/denom;let centre=lod_cell(i.eye+ray*start,c,r,basis);
  // Mip level from that smooth coordinate; clamp half a texel of the coarser level sampled, so trilinear filtering never
  // reads a neighbouring view's texels.
  let texels=(tiles[k]+centre)/n*size;let lod=clamp(log2(max(length(dpdx(texels)),length(dpdy(texels)))),0.0,levels);let half=exp2(ceil(lod))*0.5/atlas.grid.w;
  // Parallax steps: this view's depth there moves the point along the ray onto its surface, so the three views agree;
  // each further step reads the depth where the last one landed (a fixed-point search of the ray against the view's
  // height field, as relief mapping iterates; Policarpo, Oliveira and Comba 2005).
  let first=textureLoad(normalMap,vec2i(clamp((tiles[k]+clamp(centre,vec2f(half),vec2f(1.0-half)))/n*size,vec2f(0.0),size-1.0)),0);
  var cell=lod_cell(i.eye+ray*(start+first.z*r/denom),c,r,basis);
  for(var step=1;step<i32(atlas.look.w);step++){let z=textureLoad(normalMap,vec2i(clamp((tiles[k]+clamp(cell,vec2f(half),vec2f(1.0-half)))/n*size,vec2f(0.0),size-1.0)),0).z;cell=lod_cell(i.eye+ray*(start+z*r/denom),c,r,basis);}
  let at=(tiles[k]+clamp(cell,vec2f(half),vec2f(1.0-half)))/n;
  let sample=textureSampleLevel(colorMap,colorSampler,at,lod)*f32(all(abs(cell-0.5)<vec2f(0.5)));let nd=textureLoad(normalMap,vec2i(clamp(at*size,vec2f(0.0),size-1.0)),0);
  // A foliage texel's normal counts with its spread r (the metalness slot), so the blended vector is the blend's mean
  // normal, and its mean n_y^2 (the emissive atlas's alpha) with it; both weighted by that texel's own alpha, so an
  // empty texel at a leaf's edge adds nothing.
  let packed=floor(nd.w/32.0);let second=nd.w-packed*32.0;let inside=f32(all(abs(cell-0.5)<vec2f(0.5)));
  // A soft bake's coverage is read Catmull-Rom: its texels are box means already, so a bilinear tent spreads the crown.
  if(soft&&inside>0.5){let l0=min(floor(lod),top);var cv=lod_cover(tiles[k],at,i32(l0));let t=select(0.0,fract(lod),lod<top);
   if(t>0.0){cv=mix(cv,lod_cover(tiles[k],at,i32(l0)+1),t);}cover+=weights[k]*cv;}
  let weight=weights[k]*sample.a;acc+=weights[k]*sample;emit+=weights[k]*textureSampleLevel(glowMap,colorSampler,at,lod).rgb*inside;thru+=weights[k]*textureSampleLevel(transmitMap,colorSampler,at,lod).rgb*inside;
  if(foliage){let t=vec2i(clamp(at*size,vec2f(0.0),size-1.0));let texel=weights[k]*textureLoad(colorMap,t,0).a*inside;normal+=lod_decode(nd.xy)*second/31.0*texel;yy+=textureLoad(glowMap,t,0).a*texel;up+=textureLoad(upMap,t,0).r*texel;own+=texel;
   if(atlas.leaf.x>0.5){let q=textureLoad(leafMap,t,0);face+=lod_decode(q.xy*2.0-1.0)*q.z*texel*q.w;leafOwn+=texel*q.w;}}
  else{normal+=lod_decode(nd.xy)*weight;}
  // View k's surface point on this pixel's ray (depth nd.z in radius units along d); the weights sum to alpha.
  along+=(start+nd.z*r/denom)*weight;surface+=vec2f(packed,second)*weight;
 }
 // Views that still disagree (silhouettes) cross-fade over alpha 0.25-0.75 instead of a hard cut at 0.5, where whole regions
 // would switch at once as the weights pass it: alpha-to-coverage under MSAA, a per-pixel dither threshold at 1x.
 // A soft bake's coverage is its own (the Catmull-Rom alpha).
 let alpha=acc.a;let coverage=select(clamp((alpha-0.5)/max(fwidth(alpha),0.5)+0.5,0.0,1.0),cover,soft);
 if(!lod_fade_keep(i.clip.xy,instances[i.id].color.w)){discard;}
 // Alpha 0 is no surface at all, whatever a steep neighbour does to fwidth: \`along\` holds no depth there, and the pixel would land on the eye, in front of everything.
 if(alpha<=0.000001||coverage<=select(fract(52.9829189*fract(dot(i.clip.xy,vec2f(0.06711056,0.00583715)))),0.0,frame.options.y>0.5)){discard;}
 let instance=instances[i.id];let m=instance.m;let world=(m*vec4f(i.eye+ray*(along/max(alpha,0.000001)),1.0)).xyz;let clip=frame.camera*vec4f(world,1.0);
 let albedo=acc.rgb/max(alpha,0.0001)*instance.color.rgb;let glow=emit/max(alpha,0.0001)+instance.emissive.rgb;let through=thru/max(alpha,0.0001)*instance.color.rgb;let rm=surface/max(alpha,0.000001)/31.0;let rough=clamp(rm.x,0.045,1.0);
 let metal=select(clamp(rm.y,0.0,1.0),0.0,foliage);let mean=select(vec3f(0.0),normal/max(own,0.000001),own>0.000001);let spread=select(1.0,clamp(length(mean),0.0,1.0),foliage);
 // Light through leaves (scatter's far ring): the mean face toward the view of the leaf texels and their share.
 let leafMean=select(vec3f(0.0),face/max(leafOwn,0.000001),leafOwn>0.000001);let leafShare=select(0.0,leafOwn/max(own,0.000001),own>0.000001);
 let bent=mat3x3f(cross(m[1].xyz,m[2].xyz),cross(m[2].xyz,m[0].xyz),cross(m[0].xyz,m[1].xyz))*normalize(normal)*select(-1.0,1.0,dot(m[0].xyz,cross(m[1].xyz,m[2].xyz))>=0.0);let nn=normalize(select(vec3f(0,1,0),bent,dot(bent,bent)>0.0));
 let v=normalize(frame.eye.xyz-world);let l=frame.light.xyz;let h=(v+l)/max(length(v+l),0.0001);
 let nl=clamp(dot(nn,l),0.0,1.0);let nv=clamp(dot(nn,v),0.0001,1.0);let nh=clamp(dot(nn,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
 // A foliage lobe widens the specular by its spread: a von Mises-Fisher lobe of concentration k is about a Beckmann
 // slope variance of 2/k (Han et al. 2007), k = r(3 - r^2)/(1 - r^2) (Banerjee et al. 2005); its diffuse is the
 // lobe's mean clamped cosine from its two moments (lod_leaf, in the object's space, where n_y^2 was baked). Outside
 // foliage the spread is 1 and both are the plain BRDF.
 let a=rough*rough;let a2=min(a*a+2.0*(1.0-spread*spread)/max(spread*(3.0-spread*spread),0.0001),1.0);let d=${/* @__PURE__ */ ggxDOf("nn", "h")};let g=${smithGCorrelatedFloat};
 let f0=mix(vec3f(0.04),albedo,metal);let fresnel=f0+(1.0-f0)*pow(1.0-vh,5.0);let lobe=select(nl,lod_leaf_up(mean,select(1.0/3.0,yy/max(own,0.000001),own>0.000001),select(-1.0,up/max(own,0.000001),own>0.000001&&atlas.leaf.y>0.5),normalize(transpose(mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz))*l)),foliage);
 // Light through the surface (KHR_materials_diffuse_transmission): the transmission colour lit from behind, max(-n.l, 0)
 // (a foliage texel's lobe mean of it, lod_leaf toward -l), as gltf/pbr's diffuse splits reflection and transmission.
 let back=select(clamp(-dot(nn,l),0.0,1.0),lod_leaf(mean,select(1.0/3.0,yy/max(own,0.000001),own>0.000001),-normalize(transpose(mat3x3f(m[0].xyz,m[1].xyz,m[2].xyz))*l)),foliage);
 var direct=((1.0-(0.04+0.96*pow(1.0-vh,5.0)))*(1.0-metal)*(albedo*lobe+through*back)/3.14159265+d*g*fresnel/max(4.0*nl*nv,0.0001)*nl)*frame.radiance.rgb*frame.light.w;
 /*lod:direct*/
 var color:vec3f;
 // Match the source's renderer: gltf/pbr (hemisphere fill) or core (flat ambient), both Khronos PBR Neutral.
 if(atlas.grid.z>0.5){color=glow+direct+((albedo*(1.0-metal)+f0*0.5)*mix(vec3f(0.35,0.3,0.25),vec3f(1.0),clamp(spread*nn.y*0.5+0.5,0.0,1.0))+through*(1.0-metal)*mix(vec3f(0.35,0.3,0.25),vec3f(1.0),clamp(-spread*nn.y*0.5+0.5,0.0,1.0)))*frame.radiance.w;if(frame.options.x<0.5){color=srgb(pbrNeutral(max(color,vec3f(0.0))));}}
 else{color=glow+direct+(albedo+through)*(1.0-metal)*frame.radiance.w;if(frame.options.x<0.5){color=srgb(pbrNeutral(max(color,vec3f(0.0))));}}
 return Pixel(vec4f(color,coverage),clamp(clip.z/clip.w,0.0,1.0));
}`;

/**
 * Draws one atlas into a cascade's depth map: a card facing the light per instance, each pixel's ray along the light
 * reprojected onto the view nearest the light with one parallax step, as `imposterShader` does for the eye, cut by
 * coverage, at the surface that view holds there.
 */
export const imposterShadowShader = `${octWGSL}
struct Cast {matrix:mat4x4f,light:vec4f}
struct Atlas {center:vec4f,grid:vec4f,look:vec4f}
struct Instance {m:mat4x4f,color:vec4f,emissive:vec4f}
@group(0) @binding(0) var<uniform> lod_cast:Cast;
@group(0) @binding(1) var<storage,read> instances:array<Instance>;
@group(0) @binding(2) var colorMap:texture_2d<f32>;
@group(0) @binding(3) var normalMap:texture_2d<f32>;
@group(0) @binding(4) var colorSampler:sampler;
@group(0) @binding(5) var<uniform> atlas:Atlas;
struct Out {@builtin(position) @invariant clip:vec4f,@location(0) p:vec3f,@location(1) @interpolate(flat) tile:vec2f,@location(2) @interpolate(flat) ray:vec3f,@location(3) @interpolate(flat) id:u32}
struct Pixel {@builtin(frag_depth) depth:f32}
fn lod_cell(p:vec3f,c:vec3f,r:f32,b:mat3x3f)->vec2f {let l=(p-c)/r;return vec2f(dot(l,b[0]),-dot(l,b[1]))*0.5+0.5;}
@vertex fn vertex(@builtin(vertex_index) v:u32,@builtin(instance_index) id:u32)->Out {
 let m=instances[id].m;let c=atlas.center.xyz;let r=atlas.center.w;let n=atlas.grid.x;
 let c0=cross(m[1].xyz,m[2].xyz);let toward=normalize(transpose(mat3x3f(c0,cross(m[2].xyz,m[0].xyz),cross(m[0].xyz,m[1].xyz)))*lod_cast.light.xyz/dot(m[0].xyz,c0));
 let basis=lod_basis(toward);let corner=vec2f(f32(v&1u),f32(v>>1u))*2.0-1.0;let p=c+toward*r+(basis[0]*corner.x+basis[1]*corner.y)*r;
 var o:Out;o.clip=lod_cast.matrix*(m*vec4f(p,1.0));o.p=p;o.ray=-toward;o.id=id;
 o.tile=round(clamp((lod_view_cell(toward,atlas.look.z>0.5)*0.5+0.5)*(n-1.0),vec2f(0.0),vec2f(n-1.0)));return o;
}
@fragment fn fragment(i:Out)->Pixel {
 let c=atlas.center.xyz;let r=atlas.center.w;let n=atlas.grid.x;let size=vec2f(textureDimensions(normalMap));
 let d=lod_tile_dir(i.tile/(n-1.0)*2.0-1.0,atlas.look.z>0.5);let basis=lod_basis(d);let denom=min(dot(i.ray,d),-0.000001);let start=dot(c-i.p,d)/denom;
 let first=textureLoad(normalMap,vec2i(clamp((i.tile+clamp(lod_cell(i.p+i.ray*start,c,r,basis),vec2f(0.0),vec2f(1.0)))/n*size,vec2f(0.0),size-1.0)),0);
 let cell=lod_cell(i.p+i.ray*(start+first.z*r/denom),c,r,basis);
 if(any(abs(cell-0.5)>=vec2f(0.5))){discard;}
 let at=(i.tile+cell)/n;
 if(textureSampleLevel(colorMap,colorSampler,at,0.0).a<0.5){discard;}
 let nd=textureLoad(normalMap,vec2i(clamp(at*size,vec2f(0.0),size-1.0)),0);
 // Atlas depth comes from views a tile apart, here and in what the eye sees, so the two disagree by up to about a tile's
 // angle over the radius, plus texels. The caster stands back that far, or the imposter would shadow its own surface;
 // only depth moves, so the shadow it throws on anything else stays where it was.
 let back=r*(2.0/(n-1.0)+4.0/atlas.grid.w);
 let clip=lod_cast.matrix*(instances[i.id].m*vec4f(i.p+i.ray*(start+nd.z*r/denom+back),1.0));
 return Pixel(clamp(clip.z/clip.w,0.0,1.0));
}`;

/** The imposter as `@margoengine/selection` marks it: the same pixels at the same depth, at full strength. */
export const imposterMaskShader = imposterShader.replace(
  "return Pixel(vec4f(color,coverage),",
  "return Pixel(vec4f(1.0),",
);
