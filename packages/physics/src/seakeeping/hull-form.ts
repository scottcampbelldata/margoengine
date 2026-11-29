// A hull mesh read as offsets for the panel tier (SEA-04 piece 1c): its waterline length and centre, and its
// half-breadth and keel depth at any station, by cutting the triangles with the station's plane.
import type { HullForm } from '../ship-waves/steady.js';
import type { HullMesh } from './wetted.js';

/** The mesh as a {@link HullForm} about its waterline centre `centre` (body x), the stem forward (+x). */
export interface MeshHullForm {
  readonly form: HullForm;
  readonly centre: number;
}

/** Cuts `mesh` with the plane x = X: the (y, z) segments of the section, four numbers each. */
function section(mesh: HullMesh, X: number): number[] {
  const { vertices: v, indices: f } = mesh;
  const out: number[] = [];
  const hit: number[] = [];
  for (let t = 0; t + 2 < f.length; t += 3) {
    hit.length = 0;
    for (let e = 0; e < 3; e++) {
      const a = 3 * f[t + e]!,
        b = 3 * f[t + ((e + 1) % 3)]!;
      const xa = v[a]! - X,
        xb = v[b]! - X;
      if ((xa < 0 && xb < 0) || (xa > 0 && xb > 0) || xa === xb) continue;
      const s = xa / (xa - xb);
      hit.push(v[a + 1]! + s * (v[b + 1]! - v[a + 1]!), v[a + 2]! + s * (v[b + 2]! - v[a + 2]!));
    }
    if (hit.length >= 4) out.push(hit[0]!, hit[1]!, hit[2]!, hit[3]!);
  }
  return out;
}

/**
 * Reads `mesh` (body frame, y up, floating at body height `waterline`) as offsets: the waterline's fore and aft ends
 * set the length and centre; the half-breadth at a depth is half the section's width there.
 */
export function meshHullForm(mesh: HullMesh, waterline: number): MeshHullForm {
  const v = mesh.vertices;
  let lo = Infinity,
    hi = -Infinity;
  // The waterline's ends: where the triangles cross the still level.
  const f = mesh.indices;
  for (let t = 0; t + 2 < f.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = 3 * f[t + e]!,
        b = 3 * f[t + ((e + 1) % 3)]!;
      const ya = v[a + 1]! - waterline,
        yb = v[b + 1]! - waterline;
      if ((ya < 0 && yb < 0) || (ya > 0 && yb > 0) || ya === yb) continue;
      const x = v[a]! + (ya / (ya - yb)) * (v[b]! - v[a]!);
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  const length = hi - lo,
    centre = (lo + hi) / 2;
  const cache = new Map<number, number[]>();
  const cut = (x: number) => {
    let s = cache.get(x);
    if (!s) cache.set(x, (s = section(mesh, centre + x)));
    return s;
  };
  return {
    centre,
    form: {
      length,
      draft: (x: number) => {
        let keel = waterline;
        const s = cut(x);
        for (let i = 0; i < s.length; i += 2) keel = Math.min(keel, s[i]!);
        return waterline - keel;
      },
      halfBreadth: (x: number, depth: number) => {
        const y = waterline - depth,
          s = cut(x);
        let zlo = Infinity,
          zhi = -Infinity;
        for (let i = 0; i < s.length; i += 4) {
          const ya = s[i]! - y,
            yb = s[i + 2]! - y;
          if ((ya < 0 && yb < 0) || (ya > 0 && yb > 0)) continue;
          const z = ya === yb ? Math.max(s[i + 1]!, s[i + 3]!) : s[i + 1]! + (ya / (ya - yb)) * (s[i + 3]! - s[i + 1]!);
          const z2 = ya === yb ? Math.min(s[i + 1]!, s[i + 3]!) : z;
          zlo = Math.min(zlo, z2);
          zhi = Math.max(zhi, z);
        }
        return zhi > zlo ? (zhi - zlo) / 2 : 0;
      },
    },
  };
}
