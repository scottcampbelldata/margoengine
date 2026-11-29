export const deformationShader = /* wgsl */ `
struct Vertex {position:vec4f,normal:vec4f,tangent:vec4f,uv:vec4f,color:vec4f}
struct Morph {position:vec4f,normal:vec4f,tangent:vec4f}
struct Influence {joints:vec4u,weights:vec4f}
@group(0) @binding(0) var<storage,read> source:array<Vertex>;
@group(0) @binding(1) var<storage,read_write> output:array<Vertex>;
@group(0) @binding(2) var<storage,read> morphs:array<Morph>;
@group(0) @binding(3) var<storage,read> weights:array<f32>;
@group(0) @binding(4) var<storage,read> boneMatrices:array<mat4x4f>;
@group(0) @binding(5) var<storage,read> influences:array<Influence>;
@group(0) @binding(6) var<uniform> counts:vec4u;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=counts.x){return;}
  var v=source[id.x];
  for(var morphIndex=0u;morphIndex<counts.y;morphIndex++) {
    let m=morphs[morphIndex*counts.x+id.x];let w=weights[morphIndex];
    v.position+=vec4f(m.position.xyz*w,0);v.normal+=vec4f(m.normal.xyz*w,0);v.tangent+=vec4f(m.tangent.xyz*w,0);
  }
  if(counts.z>0u) {
    let inf=influences[id.x];
    let skin=boneMatrices[inf.joints.x]*inf.weights.x+boneMatrices[inf.joints.y]*inf.weights.y+boneMatrices[inf.joints.z]*inf.weights.z+boneMatrices[inf.joints.w]*inf.weights.w;
    v.position=skin*vec4f(v.position.xyz,1);
    let normalMatrix=mat3x3f(cross(skin[1].xyz,skin[2].xyz),cross(skin[2].xyz,skin[0].xyz),cross(skin[0].xyz,skin[1].xyz));
    let handedness=select(-1.0,1.0,dot(skin[0].xyz,cross(skin[1].xyz,skin[2].xyz))>=0.0);let bent=normalMatrix*v.normal.xyz*handedness;
    v.normal=vec4f(select(vec3f(0,1,0),bent,dot(bent,bent)>0.0),0);
    v.tangent=vec4f((skin*vec4f(v.tangent.xyz,0)).xyz,v.tangent.w*handedness);
  }
  v.normal=vec4f(normalize(v.normal.xyz),0);output[id.x]=v;
}
`;

/** The per-primitive shader's four-influence blend, from `let skin=` to the tangent. */
const perPrimitiveBlend = deformationShader.slice(
  deformationShader.indexOf('    let skin='),
  deformationShader.indexOf('\n  }\n  v.normal=vec4f(normalize'),
);
/**
 * Eight influences, or the four-influence blend verbatim where a vertex's extra four weights are all zero. WGSL lets a
 * compiler reassociate and fuse floating-point operations (15.7.5 Reassociation and Fusion), so four zero-weighted
 * terms are not a no-op in practice: Metal folds `skin*vec4f(p,1)` into the blend and its position comes out 1 ulp
 * off the four-influence result. Only the same arithmetic gives the same bits.
 */
const zeroExtraIsFour = (extra: string, four: string, eight: string) =>
  `if(all(${extra}==vec4f(0))){\n${four}\n    }else{\n${eight}\n    }`;

/** The four-influence shader and its 32-byte storage stride remain unchanged. */
export const deformationShader8 = deformationShader
  .replace(
    'struct Influence {joints:vec4u,weights:vec4f}',
    'struct Influence {joints:vec4u,weights:vec4f,jointsExtra:vec4u,weightsExtra:vec4f}',
  )
  .replace(
    perPrimitiveBlend,
    zeroExtraIsFour(
      'inf.weightsExtra',
      perPrimitiveBlend,
      perPrimitiveBlend.replace(
        'boneMatrices[inf.joints.w]*inf.weights.w;',
        'boneMatrices[inf.joints.w]*inf.weights.w+boneMatrices[inf.jointsExtra.x]*inf.weightsExtra.x+boneMatrices[inf.jointsExtra.y]*inf.weightsExtra.y+boneMatrices[inf.jointsExtra.z]*inf.weightsExtra.z+boneMatrices[inf.jointsExtra.w]*inf.weightsExtra.w;',
      ),
    ),
  );

/** Another way to blend bones: `Animation`'s `skinning` option. `@margoengine/animation/dqs` holds the one Margo ships. */
export interface SkinningMode {
  /** Names the mode in the arena's pipeline table and in errors. */
  readonly name: string;
  /** The batched compute shader, four influences or (`extra`) eight. */
  shader(extra: boolean): string;
  /** Rewrites a bone palette in place, 16 floats per bone, into what the shader reads. Runs after the palette is checked. */
  encode(palette: Float32Array): void;
  /**
   * A share in [0, 1] for each vertex of a node's file primitive, read from the node's glTF `extras`. `Animation`
   * packs it into the upper 16 bits of each vertex's first joint index, so only a mode that masks the index reads it.
   */
  share?(extras: unknown): ArrayLike<number> | undefined;
  /**
   * The mode's blend on the CPU: where one vertex goes, the shader's steps in double precision. `palette` is the
   * encoded palette (after `encode`), `joints` and `weights` the vertex's influences in the shader's order (weights
   * summing to 1), `position` and `normal` its bind values after the morph targets, and `share` its share from
   * {@link SkinningMode.share} (1 for a mode without one, or a node without shares). Returns the position and the unit
   * normal. `Animation` poses synchronous queries (`@margoengine/bvh` raycasts) with it; a mode without it has no CPU
   * pose, so those queries throw MargoError `unsupported` rather than test the bind pose.
   */
  blend?(
    palette: Float32Array,
    joints: ArrayLike<number>,
    weights: ArrayLike<number>,
    position: ArrayLike<number>,
    normal: ArrayLike<number>,
    share: number,
    data?: ArrayLike<number>,
  ): { position: ArrayLike<number>; normal: ArrayLike<number> };
  /**
   * Four numbers per vertex the mode's shader reads as `vertexData` (and `blend` as `data`), made once per skinned mesh
   * from all of its primitives in the file's bind pose: one array of `4 * vertices` numbers per part, in order.
   * `Animation` keeps them per mode, asset and mesh, so copies and clones of a model make them once.
   */
  vertexData?(parts: readonly SkinMeshPart[]): Float32Array[];
}

/** One primitive of a skinned mesh as the file has it, for {@link SkinningMode.vertexData}. */
export interface SkinMeshPart {
  /** Bind-pose positions, three numbers per vertex. */
  readonly positions: ArrayLike<number>;
  /** Triangle corners (three per triangle), or null for a primitive that draws no triangles. */
  readonly triangles: ArrayLike<number> | null;
  /** Joint indices into the skin's joints, `influences` per vertex. */
  readonly joints: ArrayLike<number>;
  /** Weights parallel to `joints`. */
  readonly weights: ArrayLike<number>;
  /** Influences per vertex: 4, or 8 with JOINTS_1. */
  readonly influences: number;
}

/** Text a skinning mode puts into the batched shader: module-scope `functions`, and the `blend` that moves `v`. */
export interface SkinningShader {
  functions: string;
  blend: string;
}

const blendTerms = (
  extra: boolean,
) => /* wgsl */ `let skin=boneMatrices[s.bones+joints.x]*jointWeights.x+boneMatrices[s.bones+joints.y]*jointWeights.y+boneMatrices[s.bones+joints.z]*jointWeights.z+boneMatrices[s.bones+joints.w]*jointWeights.w${
  extra
    ? '+boneMatrices[s.bones+jointsExtra.x]*weightsExtra.x+boneMatrices[s.bones+jointsExtra.y]*weightsExtra.y+boneMatrices[s.bones+jointsExtra.z]*weightsExtra.z+boneMatrices[s.bones+jointsExtra.w]*weightsExtra.w'
    : ''
};
    v.position=skin*vec4f(v.position.xyz,1);
    let normalMatrix=mat3x3f(cross(skin[1].xyz,skin[2].xyz),cross(skin[2].xyz,skin[0].xyz),cross(skin[0].xyz,skin[1].xyz));
    let handedness=select(-1.0,1.0,dot(skin[0].xyz,cross(skin[1].xyz,skin[2].xyz))>=0.0);let bent=normalMatrix*v.normal.xyz*handedness;
    v.normal=vec4f(select(vec3f(0,1,0),bent,dot(bent,bent)>0.0),0);
    v.tangent=vec4f((skin*vec4f(v.tangent.xyz,0)).xyz,v.tangent.w*handedness);`;

/** Linear blending; eight influences fall back to the four-influence text where the extra weights are zero. */
const linearBlend = (extra: boolean) =>
  extra ? zeroExtraIsFour('weightsExtra', blendTerms(false), blendTerms(true)) : blendTerms(false);

/**
 * Batched deformation (batch.ts): many primitives in one dispatch. Each workgroup deforms 64 vertices of one slot,
 * named by the work list (`work[0].x` workgroups, then a slot index and first vertex per workgroup); each slot record
 * gives where its vertices, deltas, weights, bones and influences start in the shared buffers. The per-vertex
 * arithmetic is the per-primitive shader's, term for term, so the output is the same bits. `extra`: eight influences.
 * `skin` replaces that arithmetic for a skinning mode. `data`: each vertex's influences end with one more vec4, the
 * mode's `vertexData`, which the blend reads as `vertexData`.
 */
export function batchedDeformationShader(
  extra: boolean,
  skin: SkinningShader = { functions: '', blend: linearBlend(extra) },
  data = false,
): string {
  return /* wgsl */ `
struct Vertex {position:vec4f,normal:vec4f,tangent:vec4f,uv:vec4f,color:vec4f}
struct Slot {source:u32,output:u32,count:u32,targets:u32,morphs:u32,weights:u32,bones:u32,joints:u32,influences:u32,entry:u32,pad1:u32,pad2:u32}
@group(0) @binding(0) var<storage,read> source:array<Vertex>;
@group(0) @binding(1) var<storage,read_write> output:array<Vertex>;
// Each slot's sparse morph table (morph-table.ts) from vec4 s.morphs: one u32 row pointer per vertex and the end, then
// entries of s.entry vec4s (position delta and target bits, normal delta, tangent delta when s.entry is 3).
@group(0) @binding(2) var<storage,read> morphs:array<vec4u>;
@group(0) @binding(3) var<storage,read> weights:array<f32>;
@group(0) @binding(4) var<storage,read> boneMatrices:array<mat4x4f>;
@group(0) @binding(5) var<storage,read> influences:array<vec4u>;
@group(0) @binding(6) var<storage,read> slots:array<Slot>;
@group(0) @binding(7) var<storage,read> work:array<vec2u>;
${skin.functions}
@compute @workgroup_size(64) fn main(@builtin(workgroup_id) group:vec3u,@builtin(num_workgroups) groups:vec3u,@builtin(local_invocation_index) lane:u32) {
  let item=group.y*groups.x+group.x;
  if(item>=work[0].x){return;}
  let entry=work[item+1u];let s=slots[entry.x];let i=entry.y+lane;
  if(i>=s.count){return;}
  var v=source[s.source+i];
  if(s.targets>0u) {
    // The vertex's entries in target order: the same sum as every target's delta (a target that does not move the
    // vertex adds a zero), so the same bits as a dense walk.
    let entries=s.morphs+(s.count+4u)/4u;let first=morphs[s.morphs+i/4u][i%4u];let end=morphs[s.morphs+(i+1u)/4u][(i+1u)%4u];
    for(var e=first;e<end;e++) {
      let at=entries+e*s.entry;let p=morphs[at];let w=weights[s.weights+p.w];
      v.position+=vec4f(bitcast<vec3f>(p.xyz)*w,0);v.normal+=vec4f(bitcast<vec3f>(morphs[at+1u].xyz)*w,0);
      if(s.entry>2u){v.tangent+=vec4f(bitcast<vec3f>(morphs[at+2u].xyz)*w,0);}
    }
  }
  if(s.joints>0u) {
    let at=s.influences+i*${(extra ? 4 : 2) + (data ? 1 : 0)}u;let joints=influences[at];let jointWeights=bitcast<vec4f>(influences[at+1u]);${
      extra ? 'let jointsExtra=influences[at+2u];let weightsExtra=bitcast<vec4f>(influences[at+3u]);' : ''
    }${data ? `let vertexData=bitcast<vec4f>(influences[at+${extra ? 4 : 2}u]);` : ''}
    ${skin.blend}
  }
  v.normal=vec4f(normalize(v.normal.xyz),0);output[s.output+i]=v;
}
`;
}
