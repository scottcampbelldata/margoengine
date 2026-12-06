// A ship's displacement hull read off its model: the model's triangles cut at stations along the hull and at waterlines up
// its side give a table of offsets (half-breadths), the table a closed, outward-wound mesh in the body's frame, and the
// table the hull's hydrostatics: its displaced volume, centre of buoyancy and the waterplane's moments (Newman 1977,
// Marine Hydrodynamics, section 6.16; Faltinsen 1990, Sea Loads on Ships and Offshore Structures, chapter 3).
// The render model need not be closed or watertight: only the outer skin's widest point at each station and level is kept.

/** Three numbers. */
export type Vec3 = [number, number, number];

/** One triangle list of a model: positions every `stride` floats from `offset`, and a column-major world matrix. */
export interface RideModelPart {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** Floats a vertex (default 3; a `@margoengine/gltf/pbr` primitive's are 20). */
  readonly stride?: number;
  /** The part's 4 x 4 column-major matrix into the model's frame (default identity). */
  readonly matrix?: ArrayLike<number>;
}

/** What the hull is read from: triangle lists, or a loaded glTF model (`loadGLTF`'s `primitives`, read at bind time). */
export type RideModel =
  | readonly RideModelPart[]
  | {
      readonly primitives: readonly {
        readonly vertices: ArrayLike<number>;
        readonly indices: ArrayLike<number>;
        readonly node: { readonly matrix: ArrayLike<number>; readonly name?: string };
      }[];
    };

/** How the hull is read from the model. */
export interface HullReadOptions {
  /** The model's bow direction, a unit vector in its frame (default [1, 0, 0]). */
  readonly forward?: Vec3;
  /** The model's up, a unit vector in its frame (default [0, 1, 0]). */
  readonly up?: Vec3;
  /** The draught: the design waterline's height above the lowest point of the hull, m. */
  readonly draft: number;
  /** The mesh's height above the keel, m (default 1.5 x the draught, clipped to the model). */
  readonly depth?: number;
  /** Stations along the hull, 4..200 (default 32). */
  readonly stations?: number;
  /** Waterlines from keel to the design waterline, 2..64 (default 8); the same spacing carries on to `depth`. */
  readonly waterlines?: number;
  /** Keep only parts whose node name matches (a glTF model; default every part). */
  readonly parts?: RegExp;
}

/** The hull read from a model. */
export interface HullOffsets {
  /** Station positions along the body's x, m (bow +x), from aft to fore. */
  readonly x: Float64Array;
  /** Waterline heights in the body's frame, m (0 is the design waterline). */
  readonly y: Float64Array;
  /** Half-breadths, station-major: `b[i * y.length + j]`, m. */
  readonly b: Float64Array;
  /** Length overall, beam, draught, m. */
  readonly length: number;
  readonly beam: number;
  readonly draft: number;
  /** Where the body's origin (amidships, centreline, design waterline) sits in the model's frame. */
  readonly origin: Vec3;
  /** The model's frame as forward, up and starboard unit vectors (starboard is forward x up). */
  readonly axes: { readonly forward: Vec3; readonly up: Vec3; readonly starboard: Vec3 };
  /** The closed, outward-wound displacement mesh in the body's frame (x forward, y up, z starboard). */
  readonly mesh: { readonly vertices: Float64Array; readonly indices: Uint32Array };
  /** Hydrostatics at the design waterline (y = 0). */
  readonly hydrostatics: Hydrostatics;
}

/** A hull's hydrostatics at a waterline: volume m^3, centre of buoyancy (body frame), waterplane area and moments. */
export interface Hydrostatics {
  readonly volume: number;
  readonly buoyancy: Vec3;
  readonly waterplaneArea: number;
  /** Centre of flotation, x, m. */
  readonly flotation: number;
  /** Transverse and longitudinal second moments of the waterplane about its centre line and centre of flotation, m^4. */
  readonly transverse: number;
  readonly longitudinal: number;
  /** BM = I_T / volume and BM_L = I_L / volume, m. */
  readonly metacentricRadius: number;
  readonly longitudinalRadius: number;
}

const rideError = (message: string): RangeError => new RangeError(message);

const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unit = (v: ArrayLike<number> | undefined, fallback: Vec3, name: string): Vec3 => {
  const u: Vec3 = v ? [v[0]!, v[1]!, v[2]!] : [...fallback];
  const n = Math.hypot(...u);
  if (!(n > 0) || !Number.isFinite(n)) throw rideError(`The model's ${name} axis must be a non-zero vector [x, y, z].`);
  return [u[0] / n, u[1] / n, u[2] / n];
};

/** The triangles of a model, as model-frame corner triples. */
function triangles(model: RideModel, filter?: RegExp): Float64Array {
  const parts: RideModelPart[] = Array.isArray(model)
    ? (model as readonly RideModelPart[]).slice()
    : (model as Extract<RideModel, { primitives: unknown }>).primitives
        .filter((p) => !filter || filter.test(p.node.name ?? ''))
        .map((p) => ({ vertices: p.vertices, indices: p.indices, stride: 20, matrix: p.node.matrix }));
  let count = 0;
  for (const p of parts) count += Math.floor(p.indices.length / 3);
  if (!count) throw rideError('The ship model has no triangles to read a hull from; pass its hull meshes.');
  const out = new Float64Array(count * 9);
  let o = 0;
  for (const p of parts) {
    const s = p.stride ?? 3,
      m = p.matrix,
      v = p.vertices;
    if (!(Number.isInteger(s) && s >= 3)) throw rideError('A model part stride is a whole number of 3 or more floats.');
    for (let t = 0; t + 2 < p.indices.length; t += 3)
      for (let c = 0; c < 3; c++) {
        const k = p.indices[t + c]! * s,
          x = v[k]!,
          y = v[k + 1]!,
          z = v[k + 2]!;
        if (!Number.isFinite(x + y + z)) throw rideError('A model vertex is not finite; check the hull meshes.');
        if (m) {
          out[o++] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
          out[o++] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
          out[o++] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
        } else {
          out[o++] = x;
          out[o++] = y;
          out[o++] = z;
        }
      }
  }
  return out;
}

/**
 * Reads a ship's displacement hull from its model: offsets at `stations` stations and waterlines spaced draft /
 * `waterlines` from the keel to `depth`, the closed mesh they make, and the hydrostatics at the design waterline.
 */
export function readHull(model: RideModel, options: HullReadOptions): HullOffsets {
  const forward = unit(options.forward, [1, 0, 0], 'forward'),
    up = unit(options.up, [0, 1, 0], 'up');
  if (Math.abs(dot(forward, up)) > 1e-6) throw rideError("The model's forward and up axes must be at right angles.");
  const starboard: Vec3 = [
    forward[1] * up[2] - forward[2] * up[1],
    forward[2] * up[0] - forward[0] * up[2],
    forward[0] * up[1] - forward[1] * up[0],
  ];
  const draft = options.draft;
  if (!(draft > 0 && Number.isFinite(draft))) throw rideError('A ship needs its draught in metres, above 0.');
  const nx = options.stations ?? 32,
    nw = options.waterlines ?? 8;
  if (!(Number.isInteger(nx) && nx >= 4 && nx <= 200)) throw rideError('Stations are a whole number from 4 to 200.');
  if (!(Number.isInteger(nw) && nw >= 2 && nw <= 64)) throw rideError('Waterlines are a whole number from 2 to 64.');
  const tri = triangles(model, options.parts);
  // The hull in model axes: a along, h up, s to starboard.
  const n = tri.length / 3,
    a = new Float64Array(n),
    h = new Float64Array(n),
    s = new Float64Array(n);
  let a0 = Infinity,
    a1 = -Infinity,
    keel = Infinity,
    top = -Infinity,
    s0 = Infinity,
    s1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = [tri[i * 3]!, tri[i * 3 + 1]!, tri[i * 3 + 2]!];
    a[i] = dot(p, forward);
    h[i] = dot(p, up);
    s[i] = dot(p, starboard);
    a0 = Math.min(a0, a[i]!);
    a1 = Math.max(a1, a[i]!);
    keel = Math.min(keel, h[i]!);
    top = Math.max(top, h[i]!);
    s0 = Math.min(s0, s[i]!);
    s1 = Math.max(s1, s[i]!);
  }
  const depth = Math.min(options.depth ?? 1.5 * draft, top - keel);
  if (!(depth > draft))
    throw rideError('The hull must stand higher than its draught; pass a larger depth or a smaller draft.');
  const centre = (s0 + s1) / 2,
    mid = (a0 + a1) / 2,
    waterline = keel + draft,
    dy = draft / nw,
    ny = nw + 1 + Math.max(1, Math.ceil((depth - draft) / dy - 1e-9));
  const x = new Float64Array(nx),
    y = new Float64Array(ny),
    b = new Float64Array(nx * ny);
  const dx = (a1 - a0) / nx;
  for (let i = 0; i < nx; i++) x[i] = a0 + (i + 0.5) * dx - mid;
  for (let j = 0; j < ny; j++) y[j] = j === nw ? 0 : Math.min(-draft + j * dy, depth - draft);
  // The keel line itself is where the hull closes: read the section a hair above it.
  const level = (j: number) => waterline + y[j]! + (j === 0 ? 1e-4 * draft : 0);
  // Cut every triangle at every station it spans, and every cut at every waterline it spans.
  for (let t = 0; t < n; t += 3) {
    const ta = [a[t]!, a[t + 1]!, a[t + 2]!],
      lo = Math.min(...ta),
      hi = Math.max(...ta);
    const first = Math.max(0, Math.ceil((lo - mid - x[0]!) / dx - 1e-12)),
      last = Math.min(nx - 1, Math.floor((hi - mid - x[0]!) / dx + 1e-12));
    for (let i = first; i <= last; i++) {
      const plane = x[i]! + mid,
        cut: number[] = [];
      for (let e = 0; e < 3; e++) {
        const p = t + e,
          q = t + ((e + 1) % 3),
          da = a[q]! - a[p]!;
        if (da === 0) continue;
        const f = (plane - a[p]!) / da;
        if (f < 0 || f > 1) continue;
        cut.push(h[p]! + f * (h[q]! - h[p]!), s[p]! + f * (s[q]! - s[p]!));
      }
      if (cut.length < 4) continue;
      const [h0, w0, h1, w1] = cut as [number, number, number, number];
      for (let j = 0; j < ny; j++) {
        const yy = level(j);
        let w: number;
        if (h1 === h0) {
          if (Math.abs(yy - h0) > 1e-9 * draft) continue;
          w = Math.max(Math.abs(w0 - centre), Math.abs(w1 - centre));
        } else {
          const f = (yy - h0) / (h1 - h0);
          if (f < 0 || f > 1) continue;
          w = Math.abs(w0 + f * (w1 - w0) - centre);
        }
        const k = i * ny + j;
        if (w > b[k]!) b[k] = w;
      }
    }
  }
  // A level the skin's cut missed (a gap in a render mesh) takes the breadth of the level below it.
  for (let i = 0; i < nx; i++) for (let j = 1; j < ny; j++) if (b[i * ny + j] === 0) b[i * ny + j] = b[i * ny + j - 1]!;
  const offsets = { x, y, b };
  const mesh = offsetMesh(offsets);
  let beam = 0;
  for (let i = 0; i < nx; i++) beam = Math.max(beam, 2 * b[i * ny + nw]!);
  return {
    ...offsets,
    length: a1 - a0,
    beam,
    draft,
    origin: [
      forward[0] * mid + up[0] * waterline + starboard[0] * centre,
      forward[1] * mid + up[1] * waterline + starboard[1] * centre,
      forward[2] * mid + up[2] * waterline + starboard[2] * centre,
    ],
    axes: { forward, up, starboard },
    mesh,
    hydrostatics: hydrostatics(offsets, mesh),
  };
}

/**
 * The closed mesh of an offsets table: a ring a station, rings joined by quads, the end stations capped by fans.
 *
 * A half-breadth of 0 puts a station's starboard and port points on the centre plane together, so they are one vertex.
 * A station with no breadth from the keel up (a cut-up stern, an aperture, a raked stem) starts its section at its own
 * keel, the highest of those levels at or below the design waterline: the zero levels under it close to that one point,
 * as a lines plan's profile closes the section. Without it the two sides would meet in a line where they have no
 * breadth, and a station between two that are wider down there (a rudder aft of the aperture) would pinch the hull into
 * two bodies touching along that line, its edges shared by four faces. Faces left wholly on the centre plane are each
 * covered twice, by a side and its mirror wound the other way, and hold no volume, so neither is kept. What is left is
 * closed: every edge has two faces, wound opposite ways. No face crosses the design waterline (y = 0).
 */
export function offsetMesh(offsets: { x: Float64Array; y: Float64Array; b: Float64Array }): {
  vertices: Float64Array;
  indices: Uint32Array;
} {
  const { x, y, b } = offsets,
    nx = x.length,
    ny = y.length,
    ring = 2 * ny;
  // The highest level at or below the design waterline: a station's keel closes no higher, so no face crosses y = 0.
  let wet = -1;
  for (let j = 0; j < ny; j++) if (y[j]! <= 0) wet = j;
  // Ring k: starboard up from the keel (k = j), then port down to the keel (k = ny + (ny - 1 - j)). `at` maps a ring
  // vertex to the one that stands for it: a level with no breadth is its starboard vertex, a level of the station's
  // bottom run of zero breadth at or below its keel is the keel's.
  const vertices = new Float64Array((nx * ring + 2) * 3),
    at = new Uint32Array(nx * ring);
  for (let i = 0; i < nx; i++) {
    let run = 0;
    while (run < ny && b[i * ny + run] === 0) run++;
    const keel = Math.min(run - 1, wet);
    for (let j = 0; j < ny; j++) {
      const w = b[i * ny + j]!,
        sb = i * ring + j,
        pt = i * ring + ring - 1 - j,
        level = j <= keel ? keel : j;
      vertices.set([x[i]!, y[level]!, w], sb * 3);
      vertices.set([x[i]!, y[level]!, -w], pt * 3);
      at[sb] = w === 0 ? i * ring + level : sb;
      at[pt] = w === 0 ? i * ring + level : pt;
    }
  }
  // The caps' centres, on the design waterline (y = 0), so no cap triangle crosses it. An end station with no breadth
  // there (a raked stem, a counter) has its section wholly above, from the top of its run of zero breadth: that vertex
  // is the centre, so the cap closes the section and leaves the centre-plane line below it to the faces either side.
  const ym = 0,
    centre = (i: number, own: number) => {
      let run = 0;
      while (run < ny && b[i * ny + run] === 0) run++;
      return wet >= 0 && run > wet ? at[i * ring + run - 1]! : own;
    },
    aft = centre(0, nx * ring),
    fore = centre(nx - 1, nx * ring + 1);
  vertices.set([x[0]!, ym, 0], nx * ring * 3);
  vertices.set([x[nx - 1]!, ym, 0], (nx * ring + 1) * 3);
  const indices: number[] = [];
  const face = (p: number, q: number, r: number) => {
    if (p === q || q === r || r === p) return;
    // On the centre plane, a face and its mirror cover each other: keep neither.
    if (vertices[p * 3 + 2] === 0 && vertices[q * 3 + 2] === 0 && vertices[r * 3 + 2] === 0) return;
    indices.push(p, q, r);
  };
  for (let i = 0; i + 1 < nx; i++)
    for (let k = 0; k < ring; k++) {
      const p = at[i * ring + k]!,
        q = at[i * ring + ((k + 1) % ring)]!,
        p1 = at[(i + 1) * ring + k]!,
        q1 = at[(i + 1) * ring + ((k + 1) % ring)]!;
      face(p, q, q1);
      face(p, q1, p1);
    }
  for (let k = 0; k < ring; k++) {
    const k1 = (k + 1) % ring;
    face(aft, at[k1]!, at[k]!);
    face(fore, at[(nx - 1) * ring + k]!, at[(nx - 1) * ring + k1]!);
  }
  const ix = Uint32Array.from(indices);
  // Wind outward: the divergence theorem's volume comes out positive.
  let volume = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const [p, q, r] = [ix[t]! * 3, ix[t + 1]! * 3, ix[t + 2]! * 3];
    volume +=
      vertices[p]! * (vertices[q + 1]! * vertices[r + 2]! - vertices[q + 2]! * vertices[r + 1]!) -
      vertices[p + 1]! * (vertices[q]! * vertices[r + 2]! - vertices[q + 2]! * vertices[r]!) +
      vertices[p + 2]! * (vertices[q]! * vertices[r + 1]! - vertices[q + 1]! * vertices[r]!);
  }
  if (volume < 0)
    for (let t = 0; t < ix.length; t += 3) {
      const keep = ix[t + 1]!;
      ix[t + 1] = ix[t + 2]!;
      ix[t + 2] = keep;
    }
  return { vertices, indices: ix };
}

/**
 * The hydrostatics of a mesh made by {@link offsetMesh} at its design waterline (y = 0): the volume and centre of
 * buoyancy from the signed tetrahedra of the triangles under the waterline on a point of the waterplane (exact for the
 * mesh: the lid adds nothing), and the waterplane's area and moments by Simpson's rule over its straight segments between
 * stations (exact: the half-breadth is linear between stations).
 */
export function hydrostatics(
  offsets: { x: Float64Array; y: Float64Array; b: Float64Array },
  mesh: { vertices: Float64Array; indices: Uint32Array },
): Hydrostatics {
  const { x, y, b } = offsets,
    nx = x.length,
    ny = y.length,
    wl = y.findIndex((v) => v === 0),
    { vertices: v, indices: ix } = mesh;
  if (wl < 0) throw rideError('The offsets hold no waterline at y = 0.');
  let V = 0,
    Vx = 0,
    Vy = 0,
    Vz = 0;
  const eps = 1e-9 * Math.max(1, -y[0]!);
  for (let t = 0; t < ix.length; t += 3) {
    const p = ix[t]! * 3,
      q = ix[t + 1]! * 3,
      r = ix[t + 2]! * 3;
    if (v[p + 1]! > eps || v[q + 1]! > eps || v[r + 1]! > eps) continue;
    const d =
      (v[p]! * (v[q + 1]! * v[r + 2]! - v[q + 2]! * v[r + 1]!) -
        v[p + 1]! * (v[q]! * v[r + 2]! - v[q + 2]! * v[r]!) +
        v[p + 2]! * (v[q]! * v[r + 1]! - v[q + 1]! * v[r]!)) /
      6;
    V += d;
    Vx += (d * (v[p]! + v[q]! + v[r]!)) / 4;
    Vy += (d * (v[p + 1]! + v[q + 1]! + v[r + 1]!)) / 4;
    Vz += (d * (v[p + 2]! + v[q + 2]! + v[r + 2]!)) / 4;
  }
  if (!(V > 0)) throw rideError('The hull displaces no water at its draught; check the draft and the model axes.');
  let Aw = 0,
    Ax = 0,
    Axx = 0,
    It = 0;
  for (let i = 0; i + 1 < nx; i++) {
    const x0 = x[i]!,
      x1 = x[i + 1]!,
      xm = (x0 + x1) / 2,
      b0 = b[i * ny + wl]!,
      b1 = b[(i + 1) * ny + wl]!,
      bm = (b0 + b1) / 2,
      w = (x1 - x0) / 6;
    const simpson = (f: (xx: number, bb: number) => number) => w * (f(x0, b0) + 4 * f(xm, bm) + f(x1, b1));
    Aw += simpson((_, bb) => 2 * bb);
    Ax += simpson((xx, bb) => 2 * bb * xx);
    Axx += simpson((xx, bb) => 2 * bb * xx * xx);
    It += simpson((_, bb) => (2 / 3) * bb ** 3);
  }
  const xf = Ax / Aw,
    IL = Axx - Aw * xf * xf;
  return {
    volume: V,
    buoyancy: [Vx / V, Vy / V, Vz / V],
    waterplaneArea: Aw,
    flotation: xf,
    transverse: It,
    longitudinal: IL,
    metacentricRadius: It / V,
    longitudinalRadius: IL / V,
  };
}
