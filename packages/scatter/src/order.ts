// Scatter's cull in candidate order, on WebGPU and on the WebGL2 layer alike. The distribute shader as written hands
// out ring slots with atomicAdd, so a ring holds this frame's instances in whichever order the threads ran: on an Apple
// M6 at 4x MSAA the edge pixels of an instance follow that order, and a still view drew other pixels every frame
// (docs/known-bugs.md, fixed table). Here every candidate stores its Instance and one flag per LOD ring at its own
// index, one prefix count over the three rings (shared/prefix.js) gives each flagged candidate its slot, and each ring
// is compacted: instance i keeps its candidate order, frame after frame, on every GPU. A ring keeps at most its
// buffer's instances (the first in candidate order), as ScatterTiles' rings sized from the held tiles need.
import { MargoError } from '@margoengine/math/errors';
import { PrefixCount } from '../../shared/prefix.js';

declare const GPUBufferUsage: { STORAGE: number; UNIFORM: number; COPY_DST: number };

const stale = () =>
  new MargoError(
    'unsupported',
    'Scatter culls in order only with the distribute shader its edits were written for; update the edits in scatter/src/order.ts',
  );
const once = (code: string, from: string, to: string): string => {
  if (code.split(from).length !== 2) throw stale();
  return code.replace(from, to);
};
/** The distribute shader's entry line, which the candidate kernel keeps. */
const cullEntry = '@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){';
/** Lanes uniform of the compaction: candidates in x, the three rings' capacities in y, z and w. */
const lanes = '@group(0) @binding(0) var<uniform> n:vec4u;\n';

/**
 * The candidate kernel from a cull text (`scatterCullShader`, any options): every test as written, then one flag per
 * ring and, for a candidate in a ring, the Instance at the candidate's own index (compaction reads no other); a fade
 * band's rotation.w holds its first ring plus 1 until compaction.
 *
 * `ranked` stores them at the candidate's slot in `rank` (binding 4, see {@link farFirstRank}) instead of its index,
 * so each ring is compacted in that order.
 * @throws MargoError `'unsupported'` when the text is not the one these edits were written for.
 */
export function candidateShader(cull: string, ranked = false): string {
  let code = cull;
  for (const [from, to] of [
    [
      '@group(0) @binding(2) var<storage,read_write> near:array<Instance>;\n',
      '@group(0) @binding(2) var<storage,read_write> candidates:array<Instance>;\n',
    ],
    [
      '@group(0) @binding(3) var<storage,read_write> middle:array<Instance>;\n',
      '@group(0) @binding(3) var<storage,read_write> marks:array<u32>;\n',
    ],
    ['@group(0) @binding(4) var<storage,read_write> far:array<Instance>;\n', ''],
    ['struct Command {indices:u32,count:atomic<u32>,first:u32,base:u32,instance:u32}\n', ''],
    ['@group(0) @binding(5) var<storage,read_write> commands:array<Command,3>;\n', ''],
    [
      `fn emit(ring:u32,instance:Instance){
 let slot=atomicAdd(&commands[ring].count,1u);
 if(ring==0u){near[slot]=instance;}else if(ring==1u){middle[slot]=instance;}else{far[slot]=instance;}
}
`,
      'var<private> placed:Instance;\n',
    ],
    [cullEntry, 'fn place(id:vec3u)->u32{'],
    [
      'instance.rotation.w=1.0;emit(ring,instance);\n   instance.rotation.w=2.0;emit(ring+1u,instance);return;',
      'instance.rotation.w=f32(ring)+1.0;placed=instance;return 3u<<ring;',
    ],
    // Screen-space rings (`screenRingCode`) pick by `at`, the rest by the lod distances.
    ((v) => [
      `emit(select(select(2u,1u,d<${v}.y),0u,d<${v}.x),instance);`,
      `placed=instance;return 1u<<select(select(2u,1u,d<${v}.y),0u,d<${v}.x);`,
    ])(cull.includes('emit(select(select(2u,1u,d<at.y),0u,d<at.x),instance);') ? 'at' : 'frame.lod'),
  ])
    code = once(code, from, to);
  return `${code.replaceAll('return;', 'return 0u;')}${ranked ? '@group(0) @binding(4) var<storage,read> rank:array<u32>;\n' : ''}
${cullEntry}
 if(id.x>=frame.ids.x){return;}
 let mask=place(id);let at=${ranked ? 'rank[id.x]' : 'id.x'};
 if(mask!=0u){candidates[at]=placed;}
 let n=frame.ids.x;marks[at]=mask&1u;marks[n+at]=(mask>>1u)&1u;marks[2u*n+at]=mask>>2u;
}`;
}
/**
 * The slot of each cell of a camera-following grid (`follow`) in far-to-near order, for {@link candidateShader}'s
 * `ranked` kernel: cell i sits at column i % columns and row floor(i / columns) of a grid of `count` cells, the camera
 * in the cell at column floor(columns / 2) and row floor(rows / 2) (scatter's `followCamera`), and cells of `cellX` by
 * `cellZ` metres. Farther cells take lower slots (ties in index order), so a ring compacted in slot order draws back to
 * front. Blades blended with Porter and Duff's over ("Compositing Digital Images", SIGGRAPH 1984) need that order: over
 * is not commutative once the layers differ in colour, and a blade drawn after one in front of it shows through it,
 * moving with its own parallax while the depth and velocity at the pixel are the front one's. It is the painter's
 * back-to-front order of sorted transparency (Newell, Newell and Sancha, "A Solution to the Hidden Surface Problem",
 * ACM Annual Conference 1972), exact to a cell, and fixed: the camera stays in the centre cell.
 * @throws RangeError for a count or columns not a whole number above 0, or a cell not above 0 metres.
 */
export function farFirstRank(count: number, columns: number, cellX: number, cellZ: number): Uint32Array {
  if (!(Number.isInteger(count) && count > 0 && Number.isInteger(columns) && columns > 0))
    throw new RangeError('farFirstRank needs a whole number of cells and of columns, above 0');
  if (!(cellX > 0 && cellZ > 0)) throw new RangeError('farFirstRank needs cells above 0 metres');
  const rows = Math.ceil(count / columns),
    cx = Math.floor(columns / 2),
    cz = Math.floor(rows / 2),
    // Squared distances in 1/64 of the smaller cell's square: whole numbers, so distance and index pack into one key.
    unit = Math.min(cellX, cellZ) ** 2 / 64,
    far = Math.ceil(
      (Math.max(cx, columns - 1 - cx) ** 2 * cellX ** 2 + Math.max(cz, rows - 1 - cz) ** 2 * cellZ ** 2) / unit,
    ),
    stride = 2 ** Math.ceil(Math.log2(count + 1)),
    keys = new Float64Array(count);
  if (far * stride > Number.MAX_SAFE_INTEGER) throw new RangeError('farFirstRank grid is too large to order exactly');
  for (let i = 0; i < count; i++) {
    const dx = (i % columns) - cx,
      dz = Math.floor(i / columns) - cz;
    keys[i] = (far - Math.round((dx * dx * cellX * cellX + dz * dz * cellZ * cellZ) / unit)) * stride + i;
  }
  keys.sort();
  const rank = new Uint32Array(count);
  for (let s = 0; s < count; s++) rank[keys[s] % stride] = s;
  return rank;
}
/** A LOD ring: near, middle or far. */
export type Ring = 0 | 1 | 2;
/** The three LOD rings, in order. */
export const RINGS: readonly Ring[] = [0, 1, 2];
/**
 * One LOD ring's compaction, up to the ring's capacity (`n[ring + 1]`, the lanes vector holds the candidates and then
 * three capacities); a fade band's copy takes the rotation.w of that ring's half of the band (1 or 2).
 * @throws RangeError when `ring` is not 0, 1 or 2 (any other ring would index past the lanes vector). The literal
 * union is written out (not {@link Ring}) so check:wgsl compiles each ring's variant.
 */
export const compactShader = (ring: 0 | 1 | 2): string => {
  if (!RINGS.includes(ring)) throw new RangeError('Invalid scatter LOD ring; pass 0, 1 or 2.');
  return `struct Instance {position:vec4f,rotation:vec4f}
${lanes}@group(0) @binding(1) var<storage,read> candidates:array<Instance>;
@group(0) @binding(2) var<storage,read> marks:array<u32>;
@group(0) @binding(3) var<storage,read> slots:array<u32>;
@group(0) @binding(4) var<storage,read_write> rings:array<Instance>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
 let at=${ring}u*n.x+id.x;
 if(id.x>=n.x||marks[at]!=1u){return;}
 let slot=slots[at]-slots[${ring}u*n.x];if(slot>=n[${ring + 1}u]){return;}
 var c=candidates[id.x];
 if(c.rotation.w>0.0){c.rotation.w=select(2.0,1.0,u32(c.rotation.w)==${ring + 1}u);}
 rings[slot]=c;
}`;
};
/** One invocation: each ring's instance count, up to its capacity, into its indirect draw. */
const ringTotalsShader = `${lanes}@group(0) @binding(1) var<storage,read> slots:array<u32>;
@group(0) @binding(2) var<storage,read_write> commands:array<u32>;
@compute @workgroup_size(1) fn main(){
 for(var l=0u;l<3u;l++){commands[l*5u+1u]=min(slots[(l+1u)*n.x]-slots[l*n.x],n[l+1u]);}
}`;

type Kernel = [GPUComputePipeline, GPUBindGroup, number];
const kernel = (device: GPUDevice, code: string, buffers: GPUBuffer[], x: number): Kernel => {
  const p = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
  });
  return [
    p,
    device.createBindGroup({
      layout: p.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    }),
    x,
  ];
};

/**
 * The GPU state of scatter's ordered cull for `n` candidates: the candidates, their flags and slots, and the kernels
 * that compact the rings. The candidate kernel (a pipeline of {@link candidateShader}) binds `candidates` and
 * `flags`; {@link OrderedCull#encode} then fills the rings and their indirect draw counts.
 */
export class OrderedCull {
  readonly candidates: GPUBuffer;
  readonly flags: GPUBuffer;
  /** Each candidate's slot (`rank` of the ranked candidate kernel), when made with one; the kernel binds it at 4. */
  readonly rank?: GPUBuffer;
  private readonly owned: { destroy(): void }[] = [];
  private readonly prefix: PrefixCount;
  private readonly lanes: GPUBuffer;
  private readonly values: Uint32Array;
  private steps: Kernel[] = [];
  private bound: GPUBuffer[] = [];
  constructor(
    private readonly device: GPUDevice,
    readonly n: number,
    rank?: Uint32Array,
  ) {
    const make = (size: number, usage: number) => {
      const b = device.createBuffer({ size, usage });
      this.owned.push(b);
      return b;
    };
    this.candidates = make(n * 32, GPUBufferUsage.STORAGE);
    this.prefix = new PrefixCount(device, n * 3, this.owned);
    this.flags = this.prefix.flags;
    this.lanes = make(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.values = new Uint32Array([n, 0, 0, 0]);
    if (rank) {
      if (rank.length !== n) throw new RangeError('OrderedCull rank needs one slot per candidate');
      this.rank = make(n * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
      device.queue.writeBuffer(this.rank, 0, rank as Uint32Array<ArrayBuffer>);
    }
  }
  /** Records the count and the compaction into `rings` (32 bytes per instance) and the counts of `commands`. */
  encode(pass: GPUComputePassEncoder, rings: GPUBuffer[], commands: GPUBuffer): void {
    const d = this.device,
      v = this.values,
      fresh = [...rings, commands];
    if (fresh.some((b, k) => b !== this.bound[k])) {
      const groups = Math.ceil(this.n / 64);
      this.steps = RINGS.map((r) =>
        kernel(d, compactShader(r), [this.lanes, this.candidates, this.flags, this.prefix.prefix, rings[r]], groups),
      );
      this.steps.push(kernel(d, ringTotalsShader, [this.lanes, this.prefix.prefix, commands], 1));
      this.bound = fresh;
      for (let r = 0; r < 3; r++) v[r + 1] = rings[r].size / 32;
      d.queue.writeBuffer(this.lanes, 0, v as Uint32Array<ArrayBuffer>);
    }
    this.prefix.encode(pass);
    for (const [p, group, x] of this.steps) {
      pass.setPipeline(p);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(x);
    }
  }
  /** GPU bytes it holds: 32 per candidate, its flags and slots (12 bytes per candidate each, plus their levels). */
  get bytes(): number {
    let n = 0;
    for (const b of this.owned) n += (b as GPUBuffer).size;
    return n;
  }
  destroy(): void {
    for (const b of this.owned) b.destroy();
    this.owned.length = 0;
  }
}
