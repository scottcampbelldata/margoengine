// KB-PROCEDURAL-WINDING2: every foliage card of the generators carries one winding, its front toward the normal it shades
// with, so a double-sided draw reads that normal from the front and core's flipped one from the back. Until 2026-11-29
// fir sprays and conifer needle sprays built both windings on one card's vertices and shrub leaves and leaf clumps a
// second card on the same points; the two tie on depth, the later one wins and the card shows its normal turned away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateShrubMesh, generateTreeMesh, generateTundraShrubMesh } from '../dist/index.js';
import { CONIFER_SPECIES_IDS, generateConiferImposter, generateConiferMesh } from '../dist/conifers.js';
import { generateFirSprayLevels } from '../dist/fir-sprays.js';

/** Triangles whose three corner positions another triangle also has, wound the other way. */
function doubled({ positions: p, indices: i }) {
  const seen = new Set();
  let count = 0;
  const key = (k) => {
    let first = 0;
    for (let j = 1; j < 3; j++) if (k[j] < k[first]) first = j;
    return `${k[first]};${k[(first + 1) % 3]};${k[(first + 2) % 3]}`;
  };
  for (let t = 0; t < i.length; t += 3) {
    const k = [0, 1, 2].map((j) => `${p[i[t + j] * 3]},${p[i[t + j] * 3 + 1]},${p[i[t + j] * 3 + 2]}`);
    // A strip's degenerate tip triangle has no area and shows no side.
    if (new Set(k).size < 3) continue;
    if (seen.has(key([k[0], k[2], k[1]]))) count++;
    seen.add(key(k));
  }
  return count;
}

/** Triangles from index `start` on whose front (counter-clockwise) side faces away from their vertex normals. */
function away({ positions: p, normals: n, indices: i }, start = 0) {
  let count = 0;
  for (let t = start; t < i.length; t += 3) {
    const [a, b, c] = [i[t], i[t + 1], i[t + 2]],
      u = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]),
      v = [0, 1, 2].map((k) => p[c * 3 + k] - p[a * 3 + k]),
      face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
      dot = face.reduce((s, x, k) => s + x * (n[a * 3 + k] + n[b * 3 + k] + n[c * 3 + k]), 0);
    if (dot < 0) count++;
  }
  return count;
}

/** The defect: after each triangle from `start` on, the same corners wound the other way. */
function bothWindings(g, start = 0) {
  const indices = [...g.indices.slice(0, start)];
  for (let t = start; t < g.indices.length; t += 3) {
    const [a, b, c] = [g.indices[t], g.indices[t + 1], g.indices[t + 2]];
    indices.push(a, b, c, a, c, b);
  }
  return { ...g, indices };
}

function oneWinding(name, g, start = 0) {
  assert.ok(g.indices.length > start, `${name}: no cards`);
  assert.equal(doubled(g), 0, `${name}: cards with both windings`);
  assert.equal(away(g, start), 0, `${name}: cards whose front faces away from their normals`);
  const broken = bothWindings(g, start),
    cards = (g.indices.length - start) / 3;
  assert.ok(doubled(broken) > cards / 2, `${name}: the check misses a duplicate-winding build`);
  assert.ok(away(broken, start) > cards / 2, `${name}: the check misses the turned-away side`);
}

test('fir sprays carry one winding a card, front toward the normal (KB-PROCEDURAL-WINDING2)', () => {
  for (const crownNormals of [0, 1])
    generateFirSprayLevels({ height: 9, crownNormals }).forEach((g, ring) =>
      oneWinding(`fir ring ${ring}, crown ${crownNormals}`, g),
    );
});

test('shrub and tundra shrub leaves carry one winding (KB-PROCEDURAL-WINDING2)', () => {
  for (const detail of [0, 1, 2]) {
    oneWinding(`shrub ${detail}`, generateShrubMesh({ detail }));
    oneWinding(`tundra shrub ${detail}`, generateTundraShrubMesh({ detail }));
  }
});

test('broadleaf leaf clumps carry one winding, the closed lobes keep theirs (KB-PROCEDURAL-WINDING2)', () => {
  // The lobes come first: 15 of them (1,280 or 320 triangles each); the clump cards follow.
  for (const [detail, lobes] of [
    [2, 4800],
    [1, 2700],
  ]) {
    const { canopy } = generateTreeMesh('broadleaf', { detail });
    oneWinding(`broadleaf ${detail}`, canopy, lobes * 3);
  }
});

test('conifer needle sprays carry one winding, front toward the normal (KB-PROCEDURAL-WINDING2)', () => {
  for (const species of CONIFER_SPECIES_IDS)
    for (const detail of [0, 1, 2])
      oneWinding(`${species} ${detail}`, generateConiferMesh(species, { age: 'mature', detail }).canopy);
});

test('conifer imposter cards carry one winding, front toward the card normal, with a normal map of the crown', () => {
  // Until 2026-11-29 every imposter card carried both windings with normals out from the axis in the card's own plane:
  // no front faced them and a double-sided draw lit one side of each card with them turned inward.
  for (const species of CONIFER_SPECIES_IDS) {
    const imp = generateConiferImposter(generateConiferMesh(species, { age: 'mature' }), { size: 128 }),
      g = imp.geometry,
      n = g.normals;
    oneWinding(`${species} imposter`, g);
    // Every normal is its card's own perpendicular: horizontal, at right angles to the card's span.
    for (let k = 0; k < n.length; k += 3) {
      assert.ok(Math.abs(n[k + 1]) < 1e-6 && Math.abs(Math.hypot(n[k], n[k + 2]) - 1) < 1e-6);
      assert.ok(Math.abs(n[k] * g.positions[k] + n[k + 2] * g.positions[k + 2]) < 1e-4, `${species}: normal in plane`);
    }
    // The map holds the near tree's shading normals as its double-sided draw shows them from the card's front: every
    // covered texel a unit normal out of the card's front or along it (blue 0 or more), not the flat normal. A
    // tangent frame (u along the card, up, the face normal flipped on the back) turns it the same way in the world from
    // either side.
    const d = imp.normal.data,
      c = imp.image.data,
      S = 128,
      W = S / 2;
    let bent = 0,
      count = 0;
    for (let y = 0; y < S; y++)
      for (let x = 0; x < W; x++) {
        const o = (y * S + x) * 4;
        if (c[o + 3] < 128) continue;
        // A texel's length is the spread of the normals it averages (KB-PROCEDURAL-BOARDSPEC1): at most 1, its direction
        // never behind the card.
        const v = [0, 1, 2].map((j) => d[o + j] / 127.5 - 1),
          l = Math.hypot(...v);
        assert.ok(v[2] >= -0.01 && l < 1.02, `${species}: texel ${x},${y} ${v}`);
        if (l > 0 && v[2] / l < 0.9) bent++;
        count++;
      }
    assert.ok(count > 500 && bent > count / 2, `${species}: ${bent} of ${count} texels turned from the card's normal`);
    // The solid half, which the nearer rings sample, is flat.
    for (let y = 0; y < S; y += 9)
      assert.deepEqual([...d.subarray((y * S + 100) * 4, (y * S + 100) * 4 + 4)], [128, 128, 255, 255]);
  }
});
