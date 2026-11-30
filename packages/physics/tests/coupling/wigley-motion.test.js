import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../../dist/index.js';
import { GRAVITY, stillWaterline } from '../../dist/seakeeping.js';
import { towedHeadSea } from './towed-head-sea.js';

const LENGTH = 3;
const BEAM = 0.3;
const DRAFT = 0.1875;
const KG = 0.17;
const DENSITY = 1000;
const MASS = 0.078 * DENSITY;

function wigleyIII(stations = 32, rows = 12) {
  const vertices = [];
  const indices = [];
  const keys = new Map();
  function vertex(i, j, side) {
    if (i === 0 || i === stations || j === 0) side = 0;
    const key = `${i}:${j}:${side}`;
    const existing = keys.get(key);
    if (existing !== undefined) return existing;
    const x = (2 * i) / stations - 1;
    const fraction = Math.min(1, j / rows);
    const y = j <= rows ? DRAFT * (fraction - 1) : 0.05;
    // Published parabolic Wigley III shape, with a short vertical freeboard to cap the mesh.
    const z = (side * BEAM * (1 - (1 - fraction) ** 2) * (1 - x * x) * (1 + 0.2 * x * x)) / 2;
    const id = vertices.length / 3;
    vertices.push((x * LENGTH) / 2, y + DRAFT - KG, z);
    keys.set(key, id);
    return id;
  }
  function quad(a, b, c, d) {
    if (a !== b && b !== c && c !== a) indices.push(a, b, c);
    if (a !== c && c !== d && d !== a) indices.push(a, c, d);
  }
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j <= rows; j++) {
      quad(vertex(i, j, 1), vertex(i + 1, j, 1), vertex(i + 1, j + 1, 1), vertex(i, j + 1, 1));
      quad(vertex(i, j, -1), vertex(i, j + 1, -1), vertex(i + 1, j + 1, -1), vertex(i + 1, j, -1));
    }
    quad(vertex(i, rows + 1, 1), vertex(i + 1, rows + 1, 1), vertex(i + 1, rows + 1, -1), vertex(i, rows + 1, -1));
  }
  return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
}

await Physics.load();

test('Wigley III measured head-sea heave and pitch at 1.25 lengths match the published RANS prediction', (context) => {
  // Sigmund (2018), Fig. 34 on p. 80. Read the experimental and computed symbols from
  // the PDF vector coordinates. Equations 2.5 and 2.6 divide by wave slope and elevation.
  // His wave-conditions table gives a 1.01 m computed wave height at the 100 m scale.
  const mesh = wigleyIII();
  const waterline = stillWaterline(mesh, MASS, DENSITY);
  const { heave, pitch } = towedHeadSea({
    omega: Math.sqrt((2 * Math.PI * GRAVITY) / (1.25 * LENGTH)),
    mesh,
    waterline,
    length: LENGTH,
    beam: BEAM,
    draft: DRAFT,
    pitchRadius: 0.75,
    mass: MASS,
    speed: 0.3 * Math.sqrt(GRAVITY * LENGTH),
    amplitude: (1.01 * LENGTH) / (2 * 100),
    depth: 12,
    density: DENSITY,
  });
  const values = [
    ['heave', heave, 1.379, 1.819],
    ['pitch', pitch, 1.749, 2.018],
  ];
  for (const [axis, actual, measured, published] of values) {
    const message = `${axis}: Margo ${actual.toFixed(3)}, measured ${measured}, RANS ${published}`;
    context.diagnostic(message);
    assert.ok(Math.abs(actual - measured) <= Math.abs(published - measured), message);
  }
});
