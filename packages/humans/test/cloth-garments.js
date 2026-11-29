// Garments for the cloth tests and the cloth walk page: a split overcoat from the chest to the knees with Character
// Creator's even skirt weights, and trousers, both skinned to the bones of rigged-body.js, plus a walk clip for it.
import { BONES, quat } from './rigged-body.js';

const bone = (name) => BONES.indexOf(name);

/** A tube of `rows` x `cols` vertices (open ends), `ring(t, phi)` giving each point, `skin(point, t, phi)` its weights. */
export function tube(rows, cols, ring, skin, keep = () => true) {
  const positions = [],
    joints = [],
    weights = [],
    indices = [];
  for (let r = 0; r <= rows; r++)
    for (let k = 0; k < cols; k++) {
      const t = r / rows,
        phi = (k / cols) * 2 * Math.PI,
        p = ring(t, phi);
      positions.push(...p);
      const w = Object.entries(skin(p, t, phi)).filter(([, v]) => v > 0);
      const sum = w.reduce((a, [, v]) => a + v, 0);
      for (let i = 0; i < 4; i++) {
        joints.push(w[i] ? bone(w[i][0]) : 0);
        weights.push(w[i] ? w[i][1] / sum : 0);
      }
    }
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < cols; k++) {
      const a = r * cols + k,
        b = r * cols + ((k + 1) % cols),
        c = a + cols,
        d = b + cols;
      if (!keep((r + 0.5) / rows, ((k + 0.5) / cols) * 2 * Math.PI)) continue;
      indices.push(a, b, c, b, d, c);
    }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), joints, weights };
}

export const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
export const TOP = 1.4,
  HEM = 0.55;
/**
 * An overcoat from the chest to the knees, flared and open at the front below the waist, weighted as Character Creator weights a
 * coat skirt: at the hem about 0.28 right thigh, 0.27 left thigh, 0.24 waist and 0.21 pelvis, front, back and sides alike.
 */
export function overcoat() {
  const g = tube(
    28,
    40,
    (t, phi) => {
      // The skirt flares 7 cm from the waist to the hem, as an overcoat's does.
      const y = TOP + (HEM - TOP) * t,
        flare = 0.07 * smooth(0.95, 0.55, y);
      return [(0.2 + flare) * Math.cos(phi), y, (0.15 + flare) * Math.sin(phi)];
    },
    ([, y]) => {
      const skirt = smooth(1.02, 0.86, y);
      return {
        chest: (1 - skirt) * smooth(1.05, 1.25, y),
        spine: (1 - skirt) * (1 - smooth(1.05, 1.25, y)) + skirt * 0.24,
        hips: skirt * 0.21,
        leftUpperLeg: skirt * 0.27,
        rightUpperLeg: skirt * 0.28,
      };
    },
    // The front opening below the waist, 60 degrees wide.
    (t, phi) => !(TOP + (HEM - TOP) * t < 0.95 && Math.abs(phi - Math.PI / 2) < (30 * Math.PI) / 180),
  );
  return { name: 'Fauld Frieze Wool', ...g };
}
/** Trousers: a tube round each leg from the hip joints to the ankles. */
export function trousers() {
  const parts = ['left', 'right'].map((side) => {
    const s = side === 'left' ? 1 : -1;
    return tube(
      26,
      18,
      (t, phi) => {
        const y = 0.93 + (0.12 - 0.93) * t,
          r = 0.085 + (0.07 - 0.085) * t;
        return [s * 0.095 + r * Math.cos(phi), y, 0.005 + r * Math.sin(phi)];
      },
      ([, y]) => {
        const knee = smooth(0.58, 0.4, y),
          top = smooth(0.82, 0.93, y);
        return {
          hips: top * 0.5,
          [`${side}UpperLeg`]: (1 - top * 0.5) * (1 - knee),
          [`${side}LowerLeg`]: knee,
        };
      },
    );
  });
  const n = parts[0].positions.length / 3;
  return {
    name: 'TR_trousers_wool_dark',
    positions: new Float32Array([...parts[0].positions, ...parts[1].positions]),
    indices: new Uint32Array([...parts[0].indices, ...parts[1].indices.map((i) => i + n)]),
    joints: [...parts[0].joints, ...parts[1].joints],
    weights: [...parts[0].weights, ...parts[1].weights],
  };
}

/** Area-weighted vertex normals of a garment. */
export function normalsOf(g) {
  const n = new Float32Array(g.positions.length),
    p = g.positions;
  for (let t = 0; t < g.indices.length; t += 3) {
    const [a, b, c] = [3 * g.indices[t], 3 * g.indices[t + 1], 3 * g.indices[t + 2]],
      u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
      v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]],
      f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) n[i + k] += f[k];
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l;
    n[i + 1] /= l;
    n[i + 2] /= l;
  }
  return n;
}

/** A one second walk cycle for the code-built body: legs, knees and arms swinging. */
export function walkClip() {
  const keys = (a, b) => [0, 0.5, 1].map((t) => (t === 0.5 ? b : a));
  const swing = (name, a, b, axis = [1, 0, 0]) => ({
    bone: name,
    path: 'rotation',
    times: [0, 0.5, 1],
    values: keys(a, b).flatMap((d) => quat(axis, d)),
  });
  return {
    name: 'walk',
    channels: [
      swing('leftUpperLeg', -28, 18),
      swing('rightUpperLeg', 18, -28),
      swing('leftLowerLeg', 8, 45),
      swing('rightLowerLeg', 45, 8),
      swing('leftUpperArm', 15, -15),
      swing('rightUpperArm', -15, 15),
    ],
  };
}

/** The overcoat and trousers as addBody meshes (material names a Character Creator export uses), and the walk clip. */
export function testGarments() {
  const mesh = (g) => ({ name: g.name, material: g.name, ...g, normals: normalsOf(g) });
  return { meshes: [mesh(trousers()), mesh(overcoat())], clips: [walkClip()] };
}
