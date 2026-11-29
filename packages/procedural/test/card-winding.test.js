// KB-PROCEDURAL-WINDING2: every foliage card of the generators carries one winding, its front toward the normal it shades
// with, so a double-sided draw reads that normal from the front and core's flipped one from the back. Until 2026-11-29
// fir sprays and conifer needle sprays built both windings on one card's vertices and shrub leaves and leaf clumps a
// second card on the same points; the two tie on depth, the later one wins and the card shows its normal turned away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateShrubMesh, generateTreeMesh, generateTundraShrubMesh } from '../dist/index.js';
import { CONIFER_SPECIES_IDS, generateConiferMesh } from '../dist/conifers.js';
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
