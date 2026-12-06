// @margoengine/terrain/corridor: a band of ground kept at its source grid's spacing at every distance, so what stands
// in it (a railway's ballast, drains, masts, walls and platforms; a road's kerbs) meets the ground it was built on
// however far the camera is. A clipmap draws the ground past its finest ring in cells of 2^i times the finest
// (Losasso and Hoppe 2004, "Geometry Clipmaps", SIGGRAPH; Strugar 2009, "Continuous Distance-Dependent Level of
// Detail", JGT 14(4)), so a corridor graded on 0.5 m cells is drawn on 2 m cells at 200 m and 32 m cells at 3 km, and
// its objects hang or sink tens of centimetres off the drawn ground. Feature-preserving terrain LOD keeps such features
// out of the simplification: breaklines are constraints the triangulation must keep (Chew 1989, "Constrained Delaunay
// triangulations", Algorithmica 4; Garland and Heckbert 1995, "Fast Polygonal Approximation of Terrains and Height
// Fields", CMU-CS-95-181, with feature constraints), and vector features such as roads are drawn into the terrain at
// their own resolution over the coarser levels (Bruneton and Neyret 2008, "Real-time Rendering and Editing of
// Vector-based Terrains", Computer Graphics Forum 27(2); Galin, Peytavie, Marechal and Guerin 2010, "Procedural
// Generation of Roads", Computer Graphics Forum 29(2), which embeds the road's cross-section in the ground).
// Here the band is the set of source-grid cells within `halfWidth` of a centreline polyline (or where a mask says so),
// drawn as the grid's own cells, each a fan of four triangles about its centre at the mean of its corners (the
// clipmap's cell shape: a c e, c d e, d b e, b a e), and the coarse ground is cut where the band draws. Its border is stitched without a crack or
// a step: a vertex's height mixes the coarse drawn height into the grid's over `blend` cells inward from the edge, so
// the outermost vertices lie on the coarse ground (a transition region, Losasso and Hoppe 2004 section 2.3, across the
// band's edge instead of a ring's), which is the zero-area seam of chunked LOD without its skirts (Ulrich 2002,
// "Rendering Massive Terrains using Chunked Level of Detail Control", SIGGRAPH course; Livny, Kogan and El-Sana 2009,
// "Seamless Patches for GPU-based Terrain Rendering", The Visual Computer 25).
// Accuracy: the band draws the grid's bilinear surface, the one its assets are seated on. A fan of four triangles about a
// cell's centre differs from that surface by up to |h00 - h10 - h01 + h11| / 16 (the bilinear patch's twist term), a
// centimetre or more on a 0.5 m survey stored in 1/16 m steps; so each core cell is drawn as n x n pieces, each a fan on
// the same bilinear patch (its corners and centre on it), whose error falls as twist / (16 n^2): n is the least that
// keeps it within `tolerance` (default 1 mm, inside the contact check's 5 mm window), at most 32. `maxError` reports
// the worst cell; nothing in the band is simplified with distance (Zorin and Schroder 2000, "Subdivision for Modeling
// and Animation", SIGGRAPH course notes, section 2 on the bilinear patch; Garland and Heckbert 1995 on the error of a
// triangulated height field).
// Drawing (`bind`, which `TerrainStream`'s `corridor` option calls): one instanced draw after the clipmap's rings in every
// terrain pass, 12 vertices (the fan) per piece, each piece's cell and place in it from a table, and the cell's positions,
// heights and weights from a storage buffer. A vertex short of the core mixes in the clipmap's own drawn height there, a WGSL twin of
// `clipmapHeightAt` (drawn.ts) on this frame's ring plan, so the outer edge lies on the triangles the rings draw. The
// rings' fragments are dropped where a band cell covers them (a bit per cell in 32 x 32-cell blocks), so no ground is
// drawn twice; within 1/100 of a cell of the band's outer edge both draw, where they meet at one height.
import type { TerrainClipmap } from './drawn.js';
import type { TerrainSource } from './index.js';
import { MargoError } from '@margoengine/math/errors';

declare const GPUBufferUsage: { UNIFORM: number; STORAGE: number; COPY_DST: number };
declare const GPUShaderStage: { VERTEX: number; FRAGMENT: number };

/**
 * A region a corridor band keeps: within `radius` of any of `points` (discs, as round ground contacts), within
 * `halfWidth` of a centreline (one point is a disc), or where a mask says.
 */
export type CorridorRegion =
  | { readonly points: readonly (readonly [number, number])[]; readonly radius: number }
  | { readonly centreline: readonly (readonly [number, number])[]; readonly halfWidth: number }
  | { readonly mask: (x: number, z: number) => boolean; readonly bounds: readonly [number, number, number, number] };

/** {@link corridorBand} options. */
export interface CorridorBandOptions {
  /** The source grid's height at a lattice point (world x, z), undefined where it has none. */
  readonly heights: (x: number, z: number) => number | undefined;
  /** The source grid's sample spacing in world units, above 0 (a 0.5 m survey: 0.5). */
  readonly spacing: number;
  /** World XZ of one lattice point of the source grid. Default [0, 0]. */
  readonly origin?: readonly [number, number];
  /**
   * More regions the band keeps: each a centreline (one point is a disc) with its half-width, or a mask with its bounds.
   * The core is every region's core; the blend runs from the nearest one. Give these, `centreline` or `mask`, or several.
   */
  readonly regions?: readonly CorridorRegion[];
  /** The band's centreline, world [x, z] points, one (a disc) or more. Give this, `mask` or `regions`. */
  readonly centreline?: readonly (readonly [number, number])[];
  /** World distance from the centreline that the band keeps exact, above 0. Required with `centreline`. */
  readonly halfWidth?: number;
  /** Instead of a centreline: whether world (x, z) is in the band's core, within `bounds`. */
  readonly mask?: (x: number, z: number) => boolean;
  /** With `mask`: the world rectangle `[x0, z0, x1, z1]` the mask covers. */
  readonly bounds?: readonly [number, number, number, number];
  /** Cells outside the core over which the band blends into the coarse ground, an integer 1 to 64. Default 4. */
  readonly blend?: number;
  /**
   * Largest height difference, in world units, between the drawn core and the grid's bilinear surface; core cells are
   * divided until they keep it (at most 32 x 32 pieces a cell). Above 0. Default 0.001.
   */
  readonly tolerance?: number;
}

/** A corridor band: its cells, mesh and heights. */
export interface CorridorBand {
  readonly spacing: number;
  readonly origin: readonly [number, number];
  /** Drawn cells as lattice indices `[i0, j0, i1, j1, ...]` (cell (i, j) spans origin + [i, j] * spacing to + spacing). */
  readonly cells: Int32Array;
  /** The grid's heights at each drawn cell's corners, `[h00, h10, h01, h11]` per cell (its centre takes their mean). */
  readonly corners: Float32Array;
  /** The core weight at each cell's corners and centre, five per cell: 1 in the core, 0 at the band's outer edge. */
  readonly weights: Float32Array;
  /** Pieces a side each cell is drawn in, 1 to 32 (only core cells are divided; see `tolerance`). */
  readonly divisions: Uint8Array;
  /** Pieces drawn, the sum of the cells' divisions squared: one instance of 12 vertices each. */
  readonly pieces: number;
  /** Largest gap between the drawn core and the grid's bilinear surface, from the cells' twists (see the header). */
  readonly maxError: number;
  /**
   * Bytes of the band as a GPU draws it: 28 a cell (its lattice index, four corner heights, five weights of a byte each
   * and its divisions) and 4 a piece (its cell and place in it). Positions and triangles follow from those.
   */
  readonly bytes: number;
  /** Whether the band draws world (x, z) (the coarse ground is cut there). */
  contains(x: number, z: number): boolean;
  /** The core weight at world (x, z): 1 in the core, 0 at the outer edge and outside. */
  weightAt(x: number, z: number): number;
  /**
   * The height the band draws at world (x, z), with `coarse` the coarse ground's drawn height; undefined outside the
   * band or where `coarse` has none at a vertex that needs it.
   */
  heightAt(x: number, z: number, coarse: (x: number, z: number) => number | undefined): number | undefined;
  /**
   * Draws the band in a terrain: `TerrainStream`'s `corridor` option calls it with the terrain's `heightOffset` and its
   * heightmap's world origin (read every frame). Returns the terrain shader source that draws it and a disposer.
   * @throws RangeError for a band wider than 65,536 cells on an axis.
   */
  bind(terrain: { heightOffset: number; origin: () => readonly [number, number] }): CorridorDraw;
}

/** A band bound to a terrain ({@link CorridorBand.bind}). */
export interface CorridorDraw {
  /** The shader additions, buffers and draw on `device`, at attachment and after device restoration. */
  source(device: GPUDevice): TerrainSource;
  dispose(): void;
}

const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// The terrain shader's lines the band edits (shader.ts), written out: importing them would split the root's shader into
// a chunk of its own. `swap` fails if they ever differ, and test/corridor.test.js checks them against shader.ts.
export const BAND_EDGE = 'if(any(i.position.xz<frame.map.xy)||any(i.position.xz>frame.map.xy+frame.map.zw)){discard;}';
export const BAND_VERTEX = '@vertex fn vertex(@location(0) grid:vec2f)->Output {';
export const BAND_POSITION =
  'let xz=frame.grid.xy+aligned*frame.grid.z+frame.offset.xy*inner;let position=vec3f(xz.x,select(height(xz),lift,centre),xz.y);';
export const BAND_ORIGIN_CLIP =
  'let terrainE=frame.view.xy+aligned*frame.grid.z+frame.offset.xy*inner;o.eye=vec3f(terrainE.x,position.y-frame.view.z,terrainE.y);o.clip=frame.camera*vec4f(o.eye,0)+frame.column;';
const HEIGHT_HEAD = 'fn height(position:vec2f)->f32 {';

const swap = (code: string, from: string, to: string): string => {
  if (!code.includes(from))
    throw new MargoError(
      'unsupported',
      'Terrain corridor band found no "' +
        from +
        '" in the terrain shader; use matching versions of @margoengine/terrain',
    );
  return code.replace(from, to);
};

/**
 * The band's WGSL: `terrainBandVertex(k, cell)` (vertex k of the cell's fan, scene XYZ), `terrainBandClipmap(p)`
 * (`clipmapHeightAt` on this frame's plan) and `terrainBandCovers(p)` (a band cell covers scene XZ p, 1/100 of a cell in).
 * Uniform: head (band corner less the heightmap's, cell size, ring 0's cell), size (cells per ring side, rings, blocks
 * across and down), plan (ring corners in scene XZ, two a vec4).
 */
export const bandWGSL = (
  binding: number,
): string => /* wgsl */ `struct TerrainBand {head:vec4f,size:vec4f,plan:array<vec4f,6>,table:vec4u}
@group(0) @binding(${binding}) var<uniform> terrainBand:TerrainBand;
@group(0) @binding(${binding + 1}) var<storage,read> terrainBandCells:array<u32>;
@group(0) @binding(${binding + 2}) var<storage,read> terrainBandBlocks:array<u32>;
fn terrainBandRing(i:i32)->vec2f {let p=terrainBand.plan[i/2];return select(p.xy,p.zw,(i%2)==1);}
fn terrainBandMorph(g:vec2f)->vec3f {
  let r=terrainBand.size.x;let edge=max(abs(g.x),abs(g.y));let m=clamp((edge-r*0.5+2.0)/2.0,0.0,1.0);
  return vec3f(mix(g,round(g*0.5)*2.0,m),select(0.0,1.0,edge<=r*0.25));
}
fn terrainBandBary(p:vec2f,a:vec2f,b:vec2f,c:vec2f)->vec3f {
  let area=(b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y);let s=max(max(abs(b.x-a.x),abs(c.x-a.x)),max(abs(b.y-a.y),abs(c.y-a.y)));
  if(!(abs(area)>1e-6*s*s)){return vec3f(-1.0);}
  let u=((b.x-p.x)*(c.y-p.y)-(c.x-p.x)*(b.y-p.y))/area;let v=((c.x-p.x)*(a.y-p.y)-(a.x-p.x)*(c.y-p.y))/area;
  return vec3f(u,v,1.0-u-v);
}
fn terrainBandIn(w:vec3f)->bool {return all(w>=vec3f(-1e-4));}
fn terrainBandClipmap(p:vec2f)->f32 {
  let r=terrainBand.size.x;let hr=r*0.5;let qr=r*0.25;
  for(var i=0;i<i32(terrainBand.size.y);i++){
    let s=terrainBand.head.w*exp2(f32(i));let g=terrainBandRing(i);var o=vec2f(0.0);if(i>0){o=terrainBandRing(i-1)-g;}
    let at=floor((p-g)/s);
    if(any(at<vec2f(-hr-1.0))||any(at>vec2f(hr))){continue;}
    for(var k=0;k<9;k++){
      let c=at+vec2f(f32(k%3-1),f32(k/3-1));
      if(any(c<vec2f(-hr))||any(c>=vec2f(hr))){continue;}
      if(i>0&&all(c>=vec2f(-qr))&&all(c<vec2f(qr))){continue;}
      let ma=terrainBandMorph(c);let mb=terrainBandMorph(c+vec2f(1.0,0.0));let mc=terrainBandMorph(c+vec2f(0.0,1.0));let md=terrainBandMorph(c+vec2f(1.0));
      let pa=g+ma.xy*s+o*ma.z;let pb=g+mb.xy*s+o*mb.z;let pc=g+mc.xy*s+o*mc.z;let pd=g+md.xy*s+o*md.z;
      if(!(terrainBandIn(terrainBandBary(p,pa,pb,pd))||terrainBandIn(terrainBandBary(p,pa,pd,pc))||terrainBandIn(terrainBandBary(p,pa,pb,pc))||terrainBandIn(terrainBandBary(p,pb,pd,pc)))){continue;}
      let ha=height(pa);let hb=height(pb);let hc=height(pc);let hd=height(pd);
      let mm=(ma+mb+mc+md)*0.25;let rr=terrainCubic(g+mm.xy*s+o*mm.z);
      let ad=(ha+hd)*0.5;let bc=(hb+hc)*0.5;let along=abs(rr-ad)<abs(rr-bc);
      let me=select((mb+mc)*0.5,(ma+md)*0.5,along);let pe=g+me.xy*s+o*me.z;let he=select(bc,ad,along);
      var w=terrainBandBary(p,pa,pc,pe);if(terrainBandIn(w)){return w.x*ha+w.y*hc+w.z*he;}
      w=terrainBandBary(p,pc,pd,pe);if(terrainBandIn(w)){return w.x*hc+w.y*hd+w.z*he;}
      w=terrainBandBary(p,pd,pb,pe);if(terrainBandIn(w)){return w.x*hd+w.y*hb+w.z*he;}
      w=terrainBandBary(p,pb,pa,pe);if(terrainBandIn(w)){return w.x*hb+w.y*ha+w.z*he;}
      return height(p);
    }
  }
  return height(p);
}
fn terrainBandVertex(k:u32,piece:u32)->vec3f {
  let t=terrainBandCells[terrainBand.table.x+piece];let at=(t&0x3fffffu)*7u;let packed=terrainBandCells[at];
  let corner=array<u32,12>(0u,2u,4u,2u,3u,4u,3u,1u,4u,1u,0u,4u)[k];
  let n=f32(((terrainBandCells[at+6u]>>8u)&31u)+1u);
  let uv=(vec2f(f32((t>>22u)&31u),f32(t>>27u))+array<vec2f,5>(vec2f(0.0),vec2f(1.0,0.0),vec2f(0.0,1.0),vec2f(1.0),vec2f(0.5))[corner])/n;
  let xz=frame.map.xy+terrainBand.head.xy+(vec2f(f32(packed&0xffffu),f32(packed>>16u))+uv)*terrainBand.head.z;
  let h=vec4f(bitcast<f32>(terrainBandCells[at+1u]),bitcast<f32>(terrainBandCells[at+2u]),bitcast<f32>(terrainBandCells[at+3u]),bitcast<f32>(terrainBandCells[at+4u]));
  var g=mix(mix(h.x,h.y,uv.x),mix(h.z,h.w,uv.x),uv.y);var w=f32(terrainBandCells[at+6u]&255u)/255.0;
  if(corner<4u){g=h[corner];w=f32((terrainBandCells[at+5u]>>(corner*8u))&255u)/255.0;}
  g+=frame.heights.y;
  if(w>=1.0){return vec3f(xz.x,g,xz.y);}
  let c=terrainBandClipmap(xz);return vec3f(xz.x,c+(g-c)*w,xz.y);
}
fn terrainBandCell(xz:vec2f)->bool {
  let c=vec2i(floor((xz-frame.map.xy-terrainBand.head.xy)/terrainBand.head.z));let n=vec2i(terrainBand.size.zw);let b=c/32;
  if(any(c<vec2i(0))||any(b>=n)){return false;}
  let m=terrainBandBlocks[b.y*n.x+b.x];if(m==0xffffffffu){return false;}
  return ((terrainBandBlocks[u32(n.x*n.y)+m*32u+u32(c.y%32)]>>u32(c.x%32))&1u)!=0u;
}
fn terrainBandCovers(xz:vec2f)->bool {
  let e=terrainBand.head.z*0.01;
  return terrainBandCell(xz+vec2f(-e,-e))&&terrainBandCell(xz+vec2f(e,-e))&&terrainBandCell(xz+vec2f(-e,e))&&terrainBandCell(xz+vec2f(e,e));
}
`;

/**
 * A terrain shader with the band: the rings' fragments dropped under it (in every entry with the edge test, snippets
 * included), and with the terrain's vertex stage, instances from 1 drawn as band cells and marked by `material.w` 0.
 */
export function bandShader(code: string, binding: number): string {
  code = code.split(BAND_EDGE).join(BAND_EDGE + 'if(i.material.w>0.5&&terrainBandCovers(i.position.xz)){discard;}');
  if (!code.includes(HEIGHT_HEAD)) return code;
  code = swap(
    code,
    BAND_VERTEX,
    '@vertex fn vertex(@location(0) grid:vec2f,@builtin(vertex_index) terrainBandIndex:u32,@builtin(instance_index) terrainBandInstance:u32)->Output {',
  );
  code = swap(
    code,
    BAND_POSITION,
    BAND_POSITION.replace('let xz', 'var xz').replace('let position', 'var position') +
      'if(terrainBandInstance>0u){position=terrainBandVertex(terrainBandIndex,terrainBandInstance-1u);xz=position.xz;}',
  );
  // With a floating origin the clip position is eye-relative: the band's from its own position less the local eye.
  if (code.includes(BAND_ORIGIN_CLIP))
    code = code.replace(
      BAND_ORIGIN_CLIP,
      BAND_ORIGIN_CLIP +
        'if(terrainBandInstance>0u){let terrainBandEye=frame.grid.xy-frame.view.xy;o.eye=vec3f(position.x-terrainBandEye.x,position.y-frame.view.z,position.z-terrainBandEye.y);o.clip=frame.camera*vec4f(o.eye,0)+frame.column;}',
    );
  const material = /o\.material=vec4f\([^;]*\);return o;/;
  if (!material.test(code))
    throw new MargoError(
      'unsupported',
      'Terrain corridor band found no material line in the terrain vertex stage; use matching versions of @margoengine/terrain',
    );
  code = code.replace(material, (line) =>
    line.replace('return o;', 'if(terrainBandInstance>0u){o.material.w=0.0;}return o;'),
  );
  return bandWGSL(binding) + code;
}

/**
 * The band's GPU data: per cell 7 words (lattice index from the band's corner, i | j << 16; four corner heights less
 * `heightOffset`, float32; corner weights as bytes a b c d; the centre's weight | (divisions - 1) << 8), then from word
 * `table` a word a piece (its cell | column << 22 | row << 27 in the cell's divisions), and the cover blocks (a table of
 * `blocks[0] * blocks[1]` block slots, then 32 row words per occupied block, bit i of row j for cell (i, j)).
 */
export function bandBuffers(
  band: Pick<CorridorBand, 'cells' | 'corners' | 'weights' | 'divisions' | 'pieces'>,
  heightOffset: number,
): { cells: Uint32Array; table: number; cover: Uint32Array; corner: [number, number]; blocks: [number, number] } {
  const n = band.cells.length / 2;
  let i0 = Infinity,
    j0 = Infinity,
    i1 = -Infinity,
    j1 = -Infinity;
  for (let c = 0; c < n; c++) {
    i0 = Math.min(i0, band.cells[2 * c]);
    i1 = Math.max(i1, band.cells[2 * c]);
    j0 = Math.min(j0, band.cells[2 * c + 1]);
    j1 = Math.max(j1, band.cells[2 * c + 1]);
  }
  if (!n) i0 = j0 = i1 = j1 = 0;
  if (i1 - i0 > 65535 || j1 - j0 > 65535 || n > 0x400000)
    throw new RangeError(
      'Corridor band too big to draw: at most 65,536 cells across each axis of its bounds and 4,194,304 cells.',
    );
  const cells = new Uint32Array(Math.max(1, n * 7 + band.pieces)),
    floats = new Float32Array(cells.buffer),
    bw = (n ? (i1 - i0) >> 5 : 0) + 1,
    bh = (n ? (j1 - j0) >> 5 : 0) + 1,
    table = new Uint32Array(bw * bh).fill(0xffffffff),
    rows: number[] = [];
  const byte = (w: number) => Math.round(Math.min(1, Math.max(0, w)) * 255);
  let piece = n * 7;
  for (let c = 0; c < n; c++) {
    const i = band.cells[2 * c] - i0,
      j = band.cells[2 * c + 1] - j0,
      w = band.weights;
    cells[7 * c] = (i | (j << 16)) >>> 0;
    for (let k = 0; k < 4; k++) floats[7 * c + 1 + k] = band.corners[4 * c + k] - heightOffset;
    cells[7 * c + 5] =
      (byte(w[5 * c]) | (byte(w[5 * c + 1]) << 8) | (byte(w[5 * c + 2]) << 16) | (byte(w[5 * c + 3]) << 24)) >>> 0;
    const d = band.divisions[c];
    cells[7 * c + 6] = byte(w[5 * c + 4]) | ((d - 1) << 8);
    for (let b = 0; b < d; b++) for (let a = 0; a < d; a++) cells[piece++] = (c | (a << 22) | (b << 27)) >>> 0;
    const slot = (j >> 5) * bw + (i >> 5);
    if (table[slot] === 0xffffffff) {
      table[slot] = rows.length / 32;
      for (let r = 0; r < 32; r++) rows.push(0);
    }
    rows[table[slot] * 32 + (j & 31)] = (rows[table[slot] * 32 + (j & 31)] | (1 << (i & 31))) >>> 0;
  }
  const cover = new Uint32Array(table.length + rows.length);
  cover.set(table);
  cover.set(rows, table.length);
  return { cells, table: n * 7, cover, corner: [i0, j0], blocks: [bw, bh] };
}

/**
 * Distance from (x, z) to the polyline `line`, from the segments listed in `near`'s bucket of the point: Infinity
 * when none is listed there (every segment is farther than the buckets' reach).
 */
function distance(
  line: readonly (readonly [number, number])[],
  near: (x: number, z: number) => readonly number[],
  x: number,
  z: number,
): number {
  let best = Infinity;
  for (const k of near(x, z)) {
    const [ax, az] = line[k],
      [bx, bz] = line[k + 1],
      dx = bx - ax,
      dz = bz - az,
      l = dx * dx + dz * dz,
      t = l > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

/**
 * Builds a corridor band over a source grid: its cells, a mesh at the grid's spacing and the stitch to the coarse
 * ground. Pure CPU; 28 bytes a cell as drawn (`bytes`).
 * @throws RangeError for a spacing, half-width or blend out of range, or neither a centreline nor a mask.
 */
export function corridorBand(options: CorridorBandOptions): CorridorBand {
  const { heights, spacing: s, origin = [0, 0], blend = 4, tolerance = 0.001 } = options ?? ({} as CorridorBandOptions);
  const { centreline, halfWidth, mask, bounds } = options ?? ({} as CorridorBandOptions);
  // The regions: `regions`, and the top-level centreline or mask as one more.
  const given: CorridorRegion[] = [...(options?.regions ?? [])];
  if (centreline || halfWidth !== undefined) given.push({ centreline: centreline!, halfWidth: halfWidth! });
  if (mask || bounds) given.push({ mask: mask!, bounds: bounds! });
  const finite = (p: readonly number[]) => p.every(Number.isFinite);
  const valid = (r: CorridorRegion) =>
    'points' in r
      ? Array.isArray(r.points) &&
        r.points.length >= 1 &&
        r.points.every((q) => q?.length === 2 && finite(q)) &&
        r.radius > 0 &&
        Number.isFinite(r.radius)
      : 'centreline' in r
        ? Array.isArray(r.centreline) &&
          r.centreline.length >= 1 &&
          r.centreline.every((q) => q?.length === 2 && finite(q)) &&
          r.halfWidth > 0 &&
          Number.isFinite(r.halfWidth)
        : typeof r.mask === 'function' &&
          r.bounds?.length === 4 &&
          finite(r.bounds) &&
          r.bounds[0] <= r.bounds[2] &&
          r.bounds[1] <= r.bounds[3];
  if (
    typeof heights !== 'function' ||
    !(s > 0 && Number.isFinite(s)) ||
    !Number.isInteger(blend) ||
    blend < 1 ||
    blend > 64 ||
    !(tolerance > 0 && Number.isFinite(tolerance)) ||
    !given.length ||
    !given.every((r) => r && valid(r))
  )
    throw new RangeError(
      'Invalid corridor band; pass heights(x, z), a spacing above 0, a blend of 1 to 64 cells, a tolerance above 0, and one or more regions: a centreline of [x, z] points (one point is a disc) with a halfWidth above 0, or a mask with bounds [x0, z0, x1, z1]',
    );
  const [ox, oz] = origin,
    margin = blend * s;
  // Each region's distance outside its core (0 inside it) in world units, Infinity past the blend, and its candidate cells.
  // A centreline's segments sit in square buckets as wide as the band's reach: a point reads only its bucket's segments,
  // and a segment is listed in every bucket within that reach of it, so the distance is exact up to the reach. A line
  // kilometres long tested every cell of its bounds against every segment (KB-CONTACT-CORRIDORBUILD1).
  const regions = given.map((r) => {
    if ('mask' in r) {
      const out = (x: number, z: number): number => {
        if (r.mask(x, z)) return 0;
        for (let k = 1; k <= blend; k++)
          for (let t = -k; t <= k; t++)
            for (const [a, b] of [
              [t, -k],
              [t, k],
              [-k, t],
              [k, t],
            ])
              if (r.mask(x + a * s, z + b * s)) return Math.hypot(a, b) * s;
        return Infinity;
      };
      const [x0, z0, x1, z1] = r.bounds;
      return { out, box: [x0, z0, x1, z1], segments: [] as number[][] };
    }
    // Discs are segments of no length, each point twice; a centreline's segments join its points.
    const discs = 'points' in r,
      line = discs
        ? r.points.flatMap((q) => [q, q])
        : r.centreline.length === 1
          ? [r.centreline[0], r.centreline[0]]
          : r.centreline,
      hw = discs ? r.radius : r.halfWidth,
      reach = hw + margin + s,
      buckets = new Map<string, number[]>(),
      none: number[] = [];
    const segments: number[][] = [];
    for (let k = 0; k + 1 < line.length; k += discs ? 2 : 1) {
      const [ax, az] = line[k],
        [bx, bz] = line[k + 1];
      segments.push([ax, az, bx, bz, hw]);
      for (
        let u = Math.floor((Math.min(ax, bx) - reach) / reach);
        u <= Math.floor((Math.max(ax, bx) + reach) / reach);
        u++
      )
        for (
          let v = Math.floor((Math.min(az, bz) - reach) / reach);
          v <= Math.floor((Math.max(az, bz) + reach) / reach);
          v++
        ) {
          const key = u + ',' + v,
            list = buckets.get(key);
          if (list) list.push(k);
          else buckets.set(key, [k]);
        }
    }
    const near = (x: number, z: number) => buckets.get(Math.floor(x / reach) + ',' + Math.floor(z / reach)) ?? none;
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, z] of line)
      [box[0], box[1], box[2], box[3]] = [
        Math.min(box[0], x - hw),
        Math.min(box[1], z - hw),
        Math.max(box[2], x + hw),
        Math.max(box[3], z + hw),
      ];
    return { out: (x: number, z: number) => Math.max(0, distance(line, near, x, z) - hw), box, segments };
  });
  const outside = (x: number, z: number) => regions.reduce((m, r) => (m > 0 ? Math.min(m, r.out(x, z)) : 0), Infinity);
  // In steps of 1/255: the weight the GPU reads (a byte a vertex), so heightAt is the height drawn.
  const weight = (x: number, z: number) => Math.round(smooth(1 - outside(x, z) / margin) * 255) / 255;
  // Candidate cells: the regions' bounds widened by the blend; with a centreline the cells near each segment, with a
  // mask every cell of its bounds.
  const x0 = Math.min(...regions.map((r) => r.box[0])),
    z0 = Math.min(...regions.map((r) => r.box[1])),
    x1 = Math.max(...regions.map((r) => r.box[2])),
    z1 = Math.max(...regions.map((r) => r.box[3]));
  const i0 = Math.floor((x0 - margin - ox) / s),
    j0 = Math.floor((z0 - margin - oz) / s),
    i1 = Math.ceil((x1 + margin - ox) / s),
    j1 = Math.ceil((z1 + margin - oz) / s);
  const cells: number[] = [],
    drawn = new Set<number>(),
    columns = i1 - i0 + 1,
    seen = new Set<number>();
  const sweep = (ax: number, az: number, bx: number, bz: number, cover: number) => {
    for (
      let j = Math.max(j0, Math.floor((Math.min(az, bz) - cover - oz) / s));
      j <= Math.min(j1 - 1, Math.ceil((Math.max(az, bz) + cover - oz) / s));
      j++
    )
      for (
        let i = Math.max(i0, Math.floor((Math.min(ax, bx) - cover - ox) / s));
        i <= Math.min(i1 - 1, Math.ceil((Math.max(ax, bx) + cover - ox) / s));
        i++
      )
        seen.add((j - j0) * columns + (i - i0));
  };
  for (const r of regions)
    if (r.segments.length) for (const [ax, az, bx, bz, hw] of r.segments) sweep(ax, az, bx, bz, hw + margin + s);
    else sweep(r.box[0], r.box[1], r.box[2], r.box[3], margin + s);
  const candidates = [...seen].sort((a, b) => a - b);
  // A cell is drawn when its centre is within the blend of the core and the grid has all four corners.
  for (const key of candidates) {
    const i = (key % columns) + i0,
      j = Math.floor(key / columns) + j0;
    const cx = ox + (i + 0.5) * s,
      cz = oz + (j + 0.5) * s;
    if (!(outside(cx, cz) < margin)) continue;
    if ([0, 1].some((a) => [0, 1].some((b) => heights(ox + (i + a) * s, oz + (j + b) * s) === undefined))) continue;
    cells.push(i, j);
    drawn.add((j - j0) * columns + (i - i0));
  }
  const n = cells.length / 2,
    corners = new Float32Array(n * 4),
    weights = new Float32Array(n * 5),
    divisions = new Uint8Array(n);
  let maxError = 0,
    pieces = 0;
  for (let c = 0; c < n; c++) {
    const i = cells[2 * c],
      j = cells[2 * c + 1],
      points = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [0.5, 0.5],
      ];
    const h = points.slice(0, 4).map(([a, b]) => heights(ox + (i + a) * s, oz + (j + b) * s)!);
    corners.set(h, 4 * c);
    points.forEach(([a, b], k) => (weights[5 * c + k] = weight(ox + (i + a) * s, oz + (j + b) * s)));
    // A core cell (every vertex at weight 1) in pieces enough to keep the bilinear surface within the tolerance.
    const twist = Math.abs(h[0] - h[1] - h[2] + h[3]) / 16,
      core = weights.subarray(5 * c, 5 * c + 5).every((w) => w >= 1),
      d = core ? Math.min(32, Math.max(1, Math.ceil(Math.sqrt(twist / tolerance) - 1e-9))) : 1;
    divisions[c] = d;
    pieces += d * d;
    if (core) maxError = Math.max(maxError, twist / (d * d));
  }
  const index = new Map<number, number>();
  for (let c = 0; c < n; c++) index.set((cells[2 * c + 1] - j0) * columns + (cells[2 * c] - i0), c);
  const cellOf = (x: number, z: number) => {
    const i = Math.floor((x - ox) / s),
      j = Math.floor((z - oz) / s);
    return i >= i0 && i < i1 && j >= j0 && j < j1 && drawn.has((j - j0) * columns + (i - i0)) ? [i, j] : undefined;
  };
  return {
    spacing: s,
    origin: [ox, oz],
    cells: Int32Array.from(cells),
    corners,
    weights,
    divisions,
    pieces,
    maxError,
    bytes: n * 28 + pieces * 4,
    bind(terrain) {
      return bindBand(this as CorridorBand, terrain);
    },
    contains: (x, z) => cellOf(x, z) !== undefined,
    weightAt: (x, z) => (cellOf(x, z) ? weight(x, z) : 0),
    heightAt(x, z, coarse) {
      const cell = cellOf(x, z);
      if (!cell) return undefined;
      const [i, j] = cell,
        c = index.get((j - j0) * columns + (i - i0))!,
        d = divisions[c],
        h = [0, 1, 2, 3].map((k) => heights(ox + (i + (k & 1)) * s, oz + (j + (k >> 1)) * s)!),
        cu = ((x - ox) / s - i) * d,
        cv = ((z - oz) / s - j) * d,
        pa = Math.min(d - 1, Math.floor(cu)),
        pb = Math.min(d - 1, Math.floor(cv)),
        u = cu - pa,
        v = cv - pb;
      // Each vertex of the piece's fan: on the cell's bilinear patch in the core, mixed toward the coarse ground's drawn
      // height in the blend (whose cells are one piece, with the corner and centre weights the GPU reads).
      const at = (a: number, b: number): number | undefined => {
        const fu = (pa + a) / d,
          fv = (pb + b) / d,
          g = (h[0] + (h[1] - h[0]) * fu) * (1 - fv) + (h[2] + (h[3] - h[2]) * fu) * fv;
        const px = ox + (i + fu) * s,
          pz = oz + (j + fv) * s,
          w = d > 1 ? 1 : weights[5 * c + (a === 0.5 ? 4 : a + 2 * b)];
        if (w >= 1) return g;
        const k = coarse(px, pz);
        return k === undefined ? undefined : k + (g - k) * w;
      };
      // The triangle of the fan over (u, v): bottom (v below both diagonals), right, top or left.
      const [p, q] =
        v <= u && v <= 1 - u
          ? [
              [0, 0],
              [1, 0],
            ]
          : v <= u
            ? [
                [1, 0],
                [1, 1],
              ]
            : v >= 1 - u
              ? [
                  [1, 1],
                  [0, 1],
                ]
              : [
                  [0, 1],
                  [0, 0],
                ];
      const hp = at(p[0], p[1]),
        hq = at(q[0], q[1]),
        he = at(0.5, 0.5);
      if (hp === undefined || hq === undefined || he === undefined) return undefined;
      // Barycentric weights in the triangle p, q, e (e at the centre).
      const det = (q[0] - p[0]) * (0.5 - p[1]) - (0.5 - p[0]) * (q[1] - p[1]),
        wq = ((u - p[0]) * (0.5 - p[1]) - (0.5 - p[0]) * (v - p[1])) / det,
        we = ((q[0] - p[0]) * (v - p[1]) - (u - p[0]) * (q[1] - p[1])) / det;
      return hp + (hq - hp) * wq + (he - hp) * we;
    },
  };
}

/** {@link CorridorBand.bind}: the band's buffers on a device and its terrain source. */
function bindBand(
  band: CorridorBand,
  terrain: { heightOffset: number; origin: () => readonly [number, number] },
): CorridorDraw {
  const data = bandBuffers(band, terrain.heightOffset),
    count = band.pieces,
    values = new Float32Array(36),
    words = new Uint32Array(values.buffer),
    s = band.spacing,
    cornerX = band.origin[0] + data.corner[0] * s,
    cornerZ = band.origin[1] + data.corner[1] * s;
  let buffers: GPUBuffer[] = [],
    device: GPUDevice | undefined;
  const release = () => {
    for (const buffer of buffers) buffer.destroy();
    buffers = [];
    device = undefined;
  };
  return {
    source(gpu) {
      release();
      device = gpu;
      const make = (array: Uint32Array | Float32Array, usage: number) => {
        const buffer = gpu.createBuffer({
          size: Math.max(16, array.byteLength),
          usage: usage | GPUBufferUsage.COPY_DST,
        });
        gpu.queue.writeBuffer(buffer, 0, array as Uint32Array<ArrayBuffer>);
        buffers.push(buffer);
        return buffer;
      };
      const uniform = make(values, GPUBufferUsage.UNIFORM),
        cells = make(data.cells, GPUBufferUsage.STORAGE),
        cover = make(data.cover, GPUBufferUsage.STORAGE);
      return {
        entries: (binding) => [
          { binding, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: binding + 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
          { binding: binding + 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
        ],
        resources: () => [{ buffer: uniform }, { buffer: cells }, { buffer: cover }],
        shader: bandShader,
        instances: () => count,
        prepare(clipmap: TerrainClipmap) {
          if (device !== gpu) return;
          const [ox, oz] = terrain.origin(),
            rings = clipmap.plan.length / 2;
          values.fill(0);
          values.set([
            cornerX - ox,
            cornerZ - oz,
            s,
            clipmap.cell,
            clipmap.resolution,
            rings,
            data.blocks[0],
            data.blocks[1],
          ]);
          for (let k = 0; k < Math.min(24, clipmap.plan.length); k++) values[8 + k] = clipmap.plan[k];
          words[32] = data.table;
          gpu.queue.writeBuffer(uniform, 0, values);
        },
      };
    },
    dispose: release,
  };
}
