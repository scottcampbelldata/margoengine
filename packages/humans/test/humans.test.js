// @margoengine/humans: addPerson picks the looks by material name, plays the clips through an Animator with
// cross-fades, seeks as a pure function of time and takes everything off again. The frame against the hand-wired one is
// test/person-still.mjs (GPU).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine, TransformStore } from '../../core/dist/extension.js';
import { GLTFAsset, PBRModel } from '../../gltf/dist/pbr.js';
import { addPerson, eyeLashFringe, eyeLidMargin, personEye, personMaterials } from '../dist/index.js';
import { figure } from './figure.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

test('the cast files get skin, eyes and strand hair on the materials named for them', () => {
  // Daniels' materials (blender-library station-daniels-v2.glb): no beard, a moustache, clothes that stay plain.
  const daniels = [
    'Brows',
    'EyeL',
    'EyeR',
    'Cap',
    'Teeth',
    'Tongue',
    'Skin',
    'Hair',
    'Lashes',
    'Moustache',
    'Shoes',
    'Suit',
    'Trousers',
  ];
  assert.deepEqual(personMaterials(daniels), {
    Skin: 'skin',
    EyeL: 'eyes',
    EyeR: 'eyes',
    Hair: 'hair',
    Brows: 'hair',
    Lashes: 'hair',
    Moustache: 'hair',
  });
  assert.deepEqual(personMaterials(daniels, { hair: false, eyes: false }), { Skin: 'skin' });
  assert.deepEqual(personMaterials(['Body_Skin', 'Iris'], { materials: { skin: ['Body_Skin'], eyes: ['Iris'] } }), {
    Body_Skin: 'skin',
    Iris: 'eyes',
  });
  assert.throws(() => personMaterials('Skin'), TypeError);
  assert.throws(() => personMaterials(['Skin'], { materials: { skin: 'Skin' } }), TypeError);
});

// A two-bone figure with one triangle and two clips (the Animator behaviour runs on a GPU in test/person-still.mjs).
async function scene(t, material) {
  // A named material installs looks, which need a WebGPU device: the recording mock stands in.
  const gpu = material ? optionalGPU() : undefined;
  if (gpu) t.after(() => gpu.cleanup());
  const store = await TransformStore.create(64),
    engine = new Engine({ width: 16, height: 16, clientWidth: 16, clientHeight: 16 }, store, {
      backend: gpu ? 'webgpu' : 'webgl2',
      ...(gpu ? { gpu: gpu.engine.gpu } : {}),
      add() {},
      remove() {},
      render() {},
      dispose() {},
    }),
    { doc, buffers } = figure();
  if (material) doc.materials[0] = material;
  const model = new PBRModel(engine, new GLTFAsset(doc, buffers));
  t.after(() => {
    model.dispose();
    engine.dispose();
  });
  return { engine, model };
}

test('addPerson checks its options before it changes anything', async (t) => {
  const { engine, model } = await scene(t);
  await assert.rejects(addPerson(engine, {}), TypeError);
  await assert.rejects(addPerson(engine, model, { clip: 'run' }), RangeError);
  await assert.rejects(addPerson(engine, model, { fade: -1 }), RangeError);
  await assert.rejects(addPerson(engine, model, { skinning: 'smooth' }), TypeError);
  await assert.rejects(addPerson(engine, model, { shadows: {} }), TypeError);
  await assert.rejects(addPerson(engine, model, { materials: { hair: 'Hair' } }), TypeError);
  await assert.rejects(addPerson(engine, model, { materials: { shells: 'Std_Cornea_L' } }), TypeError);
  await assert.rejects(addPerson(engine, model, { blink: 'often' }), TypeError);
  assert.equal(engine.plugins.size, 0, 'nothing was attached');
});

test('hair finer than a pixel blends by its coverage; hair cards cut by sample coverage; dispose puts both back', async (t) => {
  // Scott's CC old man: Hair_Clap_Transparency (the scalp base) and Beard_Transparency (stubble) are MASK at 0.35, so a
  // cut drew a hard white cap at the hairline and the stubble as white specks.
  const stubble = await scene(t, { name: 'Beard_Transparency', alphaMode: 'MASK', alphaCutoff: 0.35 }),
    layer = stubble.model.primitives[0].material,
    person = await addPerson(stubble.engine, stubble.model);
  assert.equal(layer.settings[0], 2, 'the stubble blends');
  person.dispose();
  assert.deepEqual(layer.settings.slice(0, 2), [1, 0.35], 'dispose cuts it again at its own cutoff');
  const cards = await scene(t, { name: 'Hair_Transparency', alphaMode: 'MASK', alphaCutoff: 0.35 }),
    card = cards.model.primitives[0].material,
    levels = [],
    setAnisotropy = cards.model.setAnisotropy.bind(cards.model);
  // Edge-on cards drew as flat white slabs and stray pixels under trilinear filtering (face lane, 2026-11-29).
  cards.model.setAnisotropy = (m, level) => (levels.push([m, level]), setAnisotropy(m, level));
  const combed = await addPerson(cards.engine, cards.model);
  assert.deepEqual([card.settings[0], card.renderState?.alphaToCoverage], [1, true], 'cards keep the cut, by coverage');
  assert.deepEqual(levels, [[card, 16]], 'cards are read with 16x anisotropic filtering');
  combed.dispose();
  assert.equal(card.renderState, undefined);
  assert.deepEqual(levels.at(-1), [card, 1], 'dispose puts the asset filtering back');
  const own = await scene(t, { name: 'Hair_Clap_Transparency', alphaMode: 'MASK', alphaCutoff: 0.35 }),
    kept = await addPerson(own.engine, own.model, { materials: { layers: [] } });
  assert.deepEqual(own.model.primitives[0].material.renderState, { alphaToCoverage: true }, 'layers: [] keeps cuts');
  kept.dispose();
  await assert.rejects(addPerson(own.engine, own.model, { materials: { layers: 'Beard' } }), TypeError);
});

test('brow strands blend by their coverage by default, not cut', async (t) => {
  // Scott's CC old man: Brows_Hair_Transparency is MASK at 0.5; cut by four samples of coverage its strands, finer than
  // a pixel, drew as white sparkle over the brow.
  const brows = await scene(t, { name: 'Brows_Hair_Transparency', alphaMode: 'MASK', alphaCutoff: 0.5 }),
    strands = brows.model.primitives[0].material,
    person = await addPerson(brows.engine, brows.model);
  assert.equal(strands.settings[0], 2, 'the brow strands blend');
  assert.equal(strands.renderState?.alphaToCoverage, undefined);
  person.dispose();
  assert.deepEqual(strands.settings.slice(0, 2), [1, 0.5], 'dispose cuts them again at their own cutoff');
});

test("Character Creator's lash strands get the hair look, dark, blended by their coverage", async (t) => {
  // Scott's CC old man: Lash_Fine_Transparency and Lash_Thick_Transparency (white over their opacity, MASK 0.5) got no
  // look and drew as sparse white strands.
  const lashes = await scene(t, { name: 'Lash_Fine_Transparency', alphaMode: 'MASK', alphaCutoff: 0.5 }),
    strands = lashes.model.primitives[0].material,
    person = await addPerson(lashes.engine, lashes.model),
    look = strands.shading.features.find((f) => f.name === 'hair').serialization();
  assert.equal(strands.settings[0], 2, 'the lash strands blend');
  // The dark brown of CC's lash card, sRGB 58 29 21: Chiang et al.'s absorption, red least, blue most.
  const s = 5.969 - 0.215 * 0.3 + 2.532 * 0.09 - 10.73 * 0.027 + 5.574 * 0.0081 + 0.245 * 0.00243;
  [0.0423, 0.0123, 0.0075].forEach((c, k) => assert.ok(Math.abs(look.absorption[k] - (Math.log(c) / s) ** 2) < 1e-9));
  person.dispose();
  assert.deepEqual(strands.settings.slice(0, 2), [1, 0.5]);
  // An absorption of your own wins.
  const own = await scene(t, { name: 'Lash_Thick_Transparency', alphaMode: 'MASK', alphaCutoff: 0.5 }),
    fair = await addPerson(own.engine, own.model, { hair: { absorption: [0.1, 0.2, 0.3] } });
  const mine = own.model.primitives[0].material.shading.features.find((f) => f.name === 'hair').serialization();
  assert.deepEqual(mine.absorption, [0.1, 0.2, 0.3]);
  fair.dispose();
  assert.deepEqual(personMaterials(['Lash_Fine_Transparency', 'Lashes_Transparency']), {
    Lash_Fine_Transparency: 'hair',
    Lashes_Transparency: 'hair',
  });
});

test('hairParts colours scalp hair and beard apart from brows and lashes, the longer key winning', async (t) => {
  // Scott's CC old man: a whiter `hair.absorption` whitened the brows into a pale band and the lashes white too.
  const white = [0.0135, 0.0201, 0.0359],
    parts = { Hair: { absorption: white }, Hair_Clap: { roughness: 0.5 }, Beard: { absorption: white } },
    look = async (name, options) => {
      const s = await scene(t, { name, alphaMode: 'MASK', alphaCutoff: 0.5 }),
        person = await addPerson(s.engine, s.model, options),
        out = s.model.primitives[0].material.shading.features.find((f) => f.name === 'hair').serialization();
      person.dispose();
      return out;
    };
  for (const name of ['Hair_Transparency', 'Hair_Clap_Transparency', 'Beard_Transparency'])
    assert.deepEqual((await look(name, { hairParts: parts })).absorption, white, name);
  assert.equal((await look('Hair_Clap_Transparency', { hairParts: parts })).roughness, 0.5, 'Hair_Clap over Hair');
  assert.notEqual((await look('Hair_Transparency', { hairParts: parts })).roughness, 0.5);
  const brows = await look('Brows_Hair_Transparency', { hair: { absorption: [0.1, 0.2, 0.3] }, hairParts: parts });
  assert.deepEqual(brows.absorption, [0.1, 0.2, 0.3], 'brows keep hair');
  const lash = await look('Lash_Fine_Transparency', { hairParts: parts });
  assert.deepEqual(lash.absorption, (await look('Lash_Fine_Transparency', {})).absorption, 'lashes stay dark');
  await assert.rejects(look('Hair_Transparency', { hairParts: [] }), TypeError);
});

test('hair cards a file marks BLEND cut by sample coverage, so a scalp layer under them cannot cover them', async (t) => {
  // Scott's CC old man: Hair_Transparency (the cards) is BLEND and wrote no depth; the scalp base Hair_Clap, drawn after
  // it, laid its brown over the hair across the top of the head.
  const cards = await scene(t, { name: 'Hair_Transparency', alphaMode: 'BLEND' }),
    card = cards.model.primitives[0].material,
    person = await addPerson(cards.engine, cards.model);
  assert.deepEqual([card.settings[0], card.renderState?.alphaToCoverage], [1, true], 'cut by coverage, writing depth');
  person.dispose();
  assert.equal(card.settings[0], 2, 'dispose blends them again');
  assert.equal(card.renderState, undefined);
});

test("Character Creator's hair materials (<name>_Transparency) get the hair look", () => {
  // The material names of a CC5 GLB export (Fauld civ_gypsum_b): every hair mesh's material ends in _Transparency.
  const cc = [
    'Boots',
    'Brows_Hair_Transparency',
    'Brows_Base_Transparency',
    'Brows_Color_Transparency',
    'Std_Skin_Head',
    'Std_Eyelash',
    'TR_jumper',
    'Hair_Transparency',
    'Hair_Clap_Transparency',
    'Hairband_Opaque',
    'Std_Hair_Transparency_Mask',
  ];
  assert.deepEqual(personMaterials(cc), {
    Std_Skin_Head: 'skin',
    Brows_Hair_Transparency: 'hair',
    Brows_Base_Transparency: 'hair',
    Brows_Color_Transparency: 'hair',
    Hair_Transparency: 'hair',
    Hair_Clap_Transparency: 'hair',
  });
  assert.deepEqual(personMaterials(cc, { hair: false }), { Std_Skin_Head: 'skin' });
  // A hair list of your own covers its CC materials the same way, and leaves the defaults' names alone.
  assert.deepEqual(
    personMaterials(['Beard_Transparency', 'Hair_Transparency', 'Wig_Transparency'], { materials: { hair: ['Wig'] } }),
    {
      Wig_Transparency: 'hair',
    },
  );
});

test('Character Creator names get their looks, and a skinned CC eyeball is fitted and follows its joint', async (t) => {
  const cc = [
    'Std_Skin_Head',
    'Std_Skin_Body',
    'Std_Eye_R',
    'Std_Cornea_R',
    'Std_Tearline_R',
    'Std_Eye_Occlusion_R',
    'Boxers',
  ];
  assert.deepEqual(personMaterials(cc), {
    Std_Skin_Head: 'skin',
    Std_Skin_Body: 'skin',
    Std_Eye_R: 'eyes',
  });
  assert.deepEqual(personMaterials(cc, { eyes: false }), { Std_Skin_Head: 'skin', Std_Skin_Body: 'skin' });
  // A CC-like eyeball: a UV sphere of radius 0.012 m at (0.03, 1.6, 0.07), its map's middle at the front (+z), the
  // iris rim 0.123 from the middle at 25 degrees off the axis, every vertex weighted to the 'eye' joint (node 1).
  const centre = [0.03, 1.6, 0.07],
    radius = 0.012,
    positions = [],
    uvs = [],
    indices = [];
  const rings = 18,
    segments = 24,
    // Polar angle to map radius, as CC lays it out: 25 degrees reaches 0.123, 90 degrees reaches 0.5.
    rho = (a) => (a <= 25 ? (0.123 * a) / 25 : 0.123 + ((0.5 - 0.123) * (a - 25)) / 155);
  for (let r = 0; r <= rings; r++) {
    const a = (180 * r) / rings;
    for (let s = 0; s <= segments; s++) {
      const b = (2 * Math.PI * s) / segments,
        th = (a * Math.PI) / 180;
      positions.push(
        centre[0] + radius * Math.sin(th) * Math.cos(b),
        centre[1] + radius * Math.sin(th) * Math.sin(b),
        centre[2] + radius * Math.cos(th),
      );
      uvs.push(0.5 + rho(a) * Math.cos(b), 0.5 + rho(a) * Math.sin(b));
    }
  }
  // A ring at exactly 25 degrees so the fit sees the rim.
  for (let s = 0; s < segments; s++) {
    const b = (2 * Math.PI * s) / segments,
      th = (25 * Math.PI) / 180;
    positions.push(
      centre[0] + radius * Math.sin(th) * Math.cos(b),
      centre[1] + radius * Math.sin(th) * Math.sin(b),
      centre[2] + radius * Math.cos(th),
    );
    uvs.push(0.5 + 0.123 * Math.cos(b), 0.5 + 0.123 * Math.sin(b));
  }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s;
      indices.push(a, a + segments + 1, a + 1, a + 1, a + segments + 1, a + segments + 2);
    }
  const count = positions.length / 3,
    buffers = [],
    bufferViews = [],
    accessors = [];
  const add = (data, type, componentType = 5126, extra = {}) => {
    buffers.push(new Uint8Array(data.buffer));
    bufferViews.push({ buffer: buffers.length - 1, byteLength: data.byteLength });
    accessors.push({
      bufferView: buffers.length - 1,
      componentType,
      count: data.length / { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type],
      type,
      ...extra,
    });
    return accessors.length - 1;
  };
  const low = [0, 1, 2].map((i) => centre[i] - radius),
    high = [0, 1, 2].map((i) => centre[i] + radius);
  const attributes = {
    POSITION: add(new Float32Array(positions), 'VEC3', 5126, { min: low, max: high }),
    TEXCOORD_0: add(new Float32Array(uvs), 'VEC2'),
    JOINTS_0: add(
      new Uint16Array(count * 4).map((_, k) => (k % 4 ? 0 : 1)),
      'VEC4',
      5123,
    ),
    WEIGHTS_0: add(
      new Float32Array(count * 4).map((_, k) => (k % 4 ? 0 : 1)),
      'VEC4',
    ),
  };
  // The eye joint sits at the eyeball's centre; its inverse bind matrix undoes that.
  const ibm = add(
    new Float32Array([
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
      0,
      -centre[0],
      -centre[1],
      -centre[2],
      1,
    ]),
    'MAT4',
  );
  const doc = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 3] }],
    nodes: [
      { name: 'root' },
      { name: 'CC_Base_R_Eye', translation: centre, children: [] },
      {},
      { name: 'CC_Base_Eye', mesh: 0, skin: 0 },
    ],
    skins: [{ joints: [0, 1], inverseBindMatrices: ibm }],
    meshes: [{ primitives: [{ attributes, indices: add(new Uint32Array(indices), 'SCALAR', 5125), material: 0 }] }],
    materials: [{ name: 'Std_Eye_R' }],
    accessors,
    bufferViews,
    buffers: buffers.map((b) => ({ byteLength: b.byteLength })),
  };
  const store = await TransformStore.create(64),
    engine = new Engine({ width: 16, height: 16, clientWidth: 16, clientHeight: 16 }, store, {
      backend: 'webgl2',
      add() {},
      remove() {},
      render() {},
      dispose() {},
    }),
    model = new PBRModel(engine, new GLTFAsset(doc, buffers));
  t.after(() => {
    model.dispose();
    engine.dispose();
  });
  const fit = await personEye(model, model.primitives[0]);
  fit.center.forEach((v, i) => assert.ok(Math.abs(v - centre[i]) < 1e-6, `centre ${fit.center}`));
  fit.axis.forEach((v, i) => assert.ok(Math.abs(v - [0, 0, 1][i]) < 1e-6, `axis ${fit.axis}`));
  assert.ok(Math.abs(fit.irisRadius - Math.sin((25 * Math.PI) / 180)) < 0.02, `iris radius ${fit.irisRadius}`);
  // At rest the joint's skin matrix is the identity; turned 90 degrees about y and lifted, it carries the eye along.
  engine.store.tick(false);
  const rest = fit.follow();
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].forEach((v, i) =>
    assert.ok(Math.abs(rest[i] - v) < 1e-6, `rest ${[...rest]}`),
  );
  const joint = model.nodes[1];
  joint.rotation.set(0, Math.PI / 2, 0);
  joint.position.set(centre[0], centre[1] + 0.05, centre[2]);
  engine.store.tick(false);
  const m = fit.follow(),
    at = [0, 1, 2].map((r) => m[r] * centre[0] + m[4 + r] * centre[1] + m[8 + r] * centre[2] + m[12 + r]),
    look = [0, 1, 2].map((r) => m[8 + r]);
  at.forEach((v, i) =>
    assert.ok(Math.abs(v - [centre[0], centre[1] + 0.05, centre[2]][i]) < 1e-6, `moved centre ${at}`),
  );
  look.forEach((v, i) => assert.ok(Math.abs(v - [1, 0, 0][i]) < 1e-6, `turned axis ${look}`));
  await assert.rejects(personEye(model, {}), TypeError);
});

// The upper lid's margin over an eye, measured on the head's skin seen along the eye's axis: a sheet of skin in front of
// a ball of radius 2 at (1, 2, 3), open below the arc 0.2 + 0.1 s - 0.4 s^2 radii (s radii toward the eye's right, x).
test('eyeLidMargin finds the upper lid margin a head skin leaves over an eye', () => {
  const center = [1, 2, 3],
    radius = 2,
    arc = (s) => 0.2 + 0.1 * s - 0.4 * s * s,
    positions = [],
    indices = [];
  for (let k = 0; k < 160; k++) {
    const s0 = -1 + k / 80,
      s1 = -1 + (k + 1) / 80,
      base = positions.length / 3;
    // A column of skin from the arc up to two radii above the centre, 1.2 radii in front of it.
    for (const [s, h] of [
      [s0, arc(s0)],
      [s1, arc(s1)],
      [s1, 2],
      [s0, 2],
    ])
      positions.push(center[0] + radius * s, center[1] + radius * h, center[2] + 1.2 * radius);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const lid = eyeLidMargin({ center, axis: [0, 0, 1], radius }, { positions, indices });
  // Nine columns from -0.6 to 0.6; at -0.6 the arc is below the axis (the skin hides the axis point), so that one is left out.
  assert.equal(lid.columns, 8);
  assert.ok(
    Math.abs(lid.height - 0.2) < 0.002 && Math.abs(lid.tilt - 0.1) < 0.002 && Math.abs(lid.curve + 0.4) < 0.005,
    JSON.stringify(lid),
  );
  // No skin in front: no lid.
  assert.equal(eyeLidMargin({ center, axis: [0, 0, 1], radius }, { positions: [], indices: [] }), undefined);
});

// The eye's lash fringe is measured on the person's own lash meshes: Scott's CC old man's short lashes stand 0.45 radii
// out along the axis from the margin's point on the ball, level with the margin.
test('eyeLashFringe measures the upper lash tips past the margin, and ignores the lower lashes and the other eye', () => {
  const center = [0.03, 1.6, 0.05],
    radius = 0.0125,
    margin = 0.3,
    on = Math.sqrt(1 - margin * margin),
    at = (side, up, out) => [center[0] + side * radius, center[1] + up * radius, center[2] + out * radius],
    positions = [
      // An upper lash from the margin out and slightly down, the furthest tip 0.45 radii past the ball.
      ...at(0, margin, on),
      ...at(0.05, margin - 0.01, on + 0.3),
      ...at(-0.1, margin - 0.02, on + 0.45),
      // A lower lash, the other eye and a lash beyond the corner reach further but are not this eye's upper fringe.
      ...at(0, -0.4, on + 0.9),
      ...at(2.5, margin, on + 0.9),
      ...at(0.6, margin, on + 0.9),
    ],
    fringe = eyeLashFringe({ center, axis: [0, 0, 1], radius }, positions, margin);
  assert.ok(Math.abs(fringe.reach - 0.45) < 1e-9, `reach ${fringe.reach}`);
  assert.ok(Math.abs(fringe.lift + 0.02) < 1e-9, `lift ${fringe.lift}`);
  assert.equal(eyeLashFringe({ center, axis: [0, 0, 1], radius }, [], margin), undefined);
  assert.equal(eyeLashFringe({ center, axis: [0, 0, 1], radius }, at(0, -0.4, on + 0.9), margin), undefined);
});

test('eyeLidMargin finds the lower lid margin under the eye the same way', () => {
  const center = [1, 2, 3],
    radius = 2,
    upperArc = (s) => 0.2 - 0.4 * s * s,
    lowerArc = (s) => -0.42 - 0.05 * s + 0.3 * s * s,
    positions = [],
    indices = [];
  for (let k = 0; k < 160; k++) {
    const s0 = -1 + k / 80,
      s1 = -1 + (k + 1) / 80;
    // Skin above the upper arc and below the lower one, 1.2 radii in front of the centre.
    for (const quad of [
      [
        [s0, upperArc(s0)],
        [s1, upperArc(s1)],
        [s1, 2],
        [s0, 2],
      ],
      [
        [s0, -2],
        [s1, -2],
        [s1, lowerArc(s1)],
        [s0, lowerArc(s0)],
      ],
    ]) {
      const base = positions.length / 3;
      for (const [s, h] of quad)
        positions.push(center[0] + radius * s, center[1] + radius * h, center[2] + 1.2 * radius);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const lid = eyeLidMargin({ center, axis: [0, 0, 1], radius }, { positions, indices });
  assert.ok(Math.abs(lid.height - 0.2) < 0.002 && Math.abs(lid.curve + 0.4) < 0.005, JSON.stringify(lid));
  const { lower } = lid;
  assert.equal(lower.columns, 9);
  assert.ok(
    Math.abs(lower.height + 0.42) < 0.002 && Math.abs(lower.tilt + 0.05) < 0.002 && Math.abs(lower.curve - 0.3) < 0.005,
    JSON.stringify(lower),
  );
});
