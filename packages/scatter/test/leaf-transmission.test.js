// Light through leaves (2026-11-29, KB-SCATTER-LEAFLIGHT1): a tree's foliage lit from behind drew black, since nothing
// but grass blades passed any sunlight. Leaf cards now take a diffuse transmission lobe in core's direct light, so the
// sun's shadows apply to it, and the shadow lookup of a leaf lit from behind steps toward the sun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry, PbrMaterial } from '@margoengine/core';
import { Scatter } from '../dist/index.js';
import { GrassScatter } from '../dist/grass.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { wgsl } from '../../core/src/shaders.ts';

const card = new Geometry([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 1, 2]);
const textures = (alphaCutoff) => ({
  uvs: new Float32Array([0, 0, 1, 0, 0.5, 1]),
  baseColor: { width: 2, height: 2, data: new Uint8Array(16).fill(255) },
  ...(alphaCutoff ? { alphaCutoff } : {}),
});
// Core's shader as an attached Shadows leaves it.
const lookup = 'shadowLit(direct,i.position,i.normal*select(-1.0,1.0,facing))';
const shadowed = wgsl.replace('let linear=direct*', `let linear=${lookup}*`);

/** The lit module's text for a scatter of `options`, under a shader a Shadows patched unless another is given. */
function lit(options, Kind = Scatter, shader = shadowed) {
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = shader;
  h.context.bindings = [];
  const effect = Kind === Scatter ? new Scatter(card, { count: 4, ...options }) : new Kind({ count: 4, ...options });
  h.engine.use(effect);
  h.engine.frameGraph.execute(h.context);
  const code = h.pipelines.find((p) => p.fragment).vertex.module.code;
  effect.dispose();
  return code;
}
const leaves = { material: new PbrMaterial(), textures: textures(0.5) };
const lightSide = 'shadowLit(direct,i.position,i.normal*select(-1.0,1.0,dot(i.normal,l)>=0.0))';

test('leaf cards pass sunlight by default, inside the shadowed direct light', () => {
  const code = lit(leaves);
  assert.match(code, /let direct=scatterLeaf\(i\.position,v,l,surfColor,surfMetal\)\+/);
  assert.match(code, /vec3f\(1\.090900,1\.172600,0\.000000\)/, 'the measured green leaf');
  // The card's own face decides which side the sun is on: its shading normals lean out of the crown.
  assert.match(code, /let c=cross\(dpdx\(p\),dpdy\(p\)\);let face=c\*\(select\(-1\.0,1\.0,dot\(c,v\)>=0\.0\)/);
  assert.match(code, /let lobe=max\(-dot\(face,l\),0\.0\);/, 'only from the side away from the viewer');
  assert.match(code, /\*lobe\/3\.14159265\);\}/);
  assert.ok(code.includes(lightSide), 'the shadow lookup steps toward the sun');
  assert.equal(code.match(/let linear=([^;]+);/)[1].includes('scatterLeaf'), false, 'not added past the shadows');
});

test('solid, one-sided and uncut surfaces pass none unless asked; false turns it off', () => {
  for (const options of [
    { material: new PbrMaterial() },
    // A map without a stated cut-off (a bark): masked by the default, yet not taken for leaves.
    { material: new PbrMaterial(), textures: textures(0) },
    { material: new PbrMaterial({ doubleSided: false }), textures: textures(0.5) },
    { ...leaves, leafTransmission: false },
  ]) {
    const code = lit(options);
    assert.doesNotMatch(code, /scatterLeaf/);
    assert.ok(code.includes(lookup), 'the lookup as before');
  }
  assert.match(
    lit({ material: new PbrMaterial(), leafTransmission: true }),
    /scatterLeaf\(i\.position,v,l,i\.color,i\.material\.y\)/,
  );
  assert.match(lit({ ...leaves, leafTransmission: [0.5, 0.25, 0] }), /vec3f\(0\.500000,0\.250000,0\.000000\)/);
});

test('a receiver that looks up along the vertex normal turns to the light side too', () => {
  const plain = wgsl.replace('let linear=direct*', 'let linear=shadowLit(direct,i.position,i.normal)*');
  assert.ok(lit(leaves, Scatter, plain).includes(lightSide));
});

test('without shadows nothing says whether the sun reaches a leaf, and none passes', () => {
  for (const options of [leaves, { ...leaves, leafTransmission: true }])
    assert.doesNotMatch(lit(options, Scatter, wgsl), /scatterLeaf/);
});

test('leafTransmission is checked', () => {
  const material = new PbrMaterial();
  for (const leafTransmission of [[1, 1], [1, 1, 5], [-1, 0, 0], [NaN, 0, 0], 1])
    assert.throws(() => new Scatter(card, { material, leafTransmission }), {
      name: 'RangeError',
      message: /true, false or three numbers/,
    });
  for (const options of [{ leafTransmission: true }, { material, blades: {}, leafTransmission: true }])
    assert.throws(() => new Scatter(card, options), { name: 'RangeError', message: /needs a material; blades take/ });
});

// KB-SCATTER-LEAFBACKLIT1: with the sun behind a forest, the shadow map's texels were wider than a crown, so every
// leaf on a crown's near side glowed and the crowns flattened. crownLight takes the crown's own leaves into account.
const crown = { height: 6, radius: [5, 4], extinction: 0.2, mass: 1.7 };
test("a crown's own leaves between the sun and a leaf dim its leaf light, from the crown's material vectors", () => {
  const code = lit({ ...leaves, crownLight: crown });
  assert.match(
    code,
    /let direct=scatterLeaf\(i\.position,v,l,surfColor,surfMetal,i\.crownOut,i\.crownCard,i\.crownAt\)\+/,
  );
  // The envelope's path, then the card's own mass: the way out of it is the face mirrored about the blended normal.
  // Their product is the chance the card's line to the sun is open, per fragment so a large card takes its own point's.
  assert.match(code, /let out=2\.0\*dot\(n,side\)\*n-side;/);
  assert.match(code, /let lobe=max\(-dot\(face,l\),0\.0\)\*scatterCrownLit\(at,card,out,l\);/);
  assert.match(
    code,
    /let t=scatterCrownSun\(card\.xyz,at,material\[7\],m\.y\)\*exp\(-m\.x\*max\(-dot\(out,l\),0\.0\)\);/,
  );
  // KB-SCATTER-SUNFLECKSPECKLE1: a sunfleck per clump, lit or not while the clump spans 8 pixels, the chance itself by 2.
  assert.match(code, /let m=material\[8\];let px=m\.z\/max\(max\(length\(dpdx\(at\)\),length\(dpdy\(at\)\)\),1e-9\);/);
  assert.match(code, /return mix\(t,select\(0\.0,1\.0,card\.w<t\),smoothstep\(2\.0,8\.0,px\)\);/);
  // The clump's number comes from its cell in the crown and its instance's root, so it holds still frame to frame.
  assert.match(
    code,
    /o\.crownOut=scatterTurn\(n,crownC,crownS,crownUp\);o\.crownAt=p;o\.crownTurn=vec4f\(crownC,crownS,crownUp\.x,crownUp\.z\);o\.crownCard=vec4f\(scatterUnturn\(frame\.light\.xyz,crownC,crownS,crownUp\),scatterCrownHash\(bitcast<vec3u>\(vec3i\(floor\(p\/material\[8\]\.z\)\)\),bitcast<vec4u>\(data\.position\)\)\);return o;/,
  );
  assert.match(code, /material:array<vec4f,9>/);
  assert.match(
    code,
    /crownOut:vec3f,@location\(\d+\) @interpolate\(flat\) crownCard:vec4f,@location\(\d+\) crownAt:vec3f/,
  );
  // After the contact vectors: 9 of them with a skyOcclusion crown, so the crown light is 10 and 11.
  const contact = lit({
    ...leaves,
    crownLight: crown,
    skyOcclusion: { depth: 1, height: 3, crown: { depth: 1, radius: 2, top: 6 } },
  });
  assert.match(contact, /scatterCrownSun\(card\.xyz,at,material\[10\],m\.y\)/);
  assert.match(contact, /floor\(p\/material\[11\]\.z\)/);
  assert.match(contact, /material:array<vec4f,12>/);
  // A single leaf (no crownLight) keeps the lobe as it was.
  assert.doesNotMatch(lit(leaves), /crown/);
});

test('a crown card seen from behind shades with its seen face blended with its way out, not into its mass (KB-SCATTER-CROWNBACK1)', () => {
  // Measured 2026-11-29 on the temperate meadow's 5 degree telephoto of open-grown oaks (sun behind the camera): with
  // the double-sided flip, a card seen from behind shaded with -(face + out), turned into its mass; the near crown's
  // median over the grey ball's sunlit pole rose from 0.0218 to 0.0242 and its p90 over the sky from 0.147 to 0.157.
  const code = lit({ ...leaves, crownLight: crown });
  assert.match(code, /let n=scatterPerturb\(scatterCrownSide\(i\.position,frame\.eye\.xyz,i\.normal\),/);
  assert.doesNotMatch(code, /let n=scatterPerturb\(normalize\(i\.normal\)\*select\(-1\.0,1\.0,facing\),/);
  assert.match(
    code,
    /let b=face\+2\.0\*dot\(n,side\)\*n-side;\n return select\(face,normalize\(b\),dot\(b,b\)>1e-6\);/,
  );
  // Leaf cards without a crown keep core's flip.
  assert.match(lit(leaves), /normalize\(i\.normal\)\*select\(-1\.0,1\.0,facing\)/);
  // The same sums on the CPU: a card's stored normal n = (front + out) / |front + out|. From the front the result is n;
  // from behind it leans out of the mass where the flip leaned in, for cards of every turn against their way out.
  const add = (a, b, k = 1) => a.map((v, j) => v + k * b[j]),
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    unit = (a) => a.map((v) => v / Math.hypot(...a)),
    side = (face, n) => {
      const s = dot(face, n) >= 0 ? face : face.map((v) => -v),
        b = add(
          face,
          add(
            n.map((v) => 2 * dot(n, s) * v),
            s,
            -1,
          ),
        );
      return dot(b, b) > 1e-6 ? unit(b) : face;
    };
  for (let k = 0; k < 64; k++) {
    const a = (k * 2.399963) % (2 * Math.PI),
      out = unit([Math.cos(a), 0.3 * Math.sin(3 * a), Math.sin(a)]),
      front = unit([Math.cos(a + 1.3 + k / 40), 0.6 - k / 64, Math.sin(a + 1.3 + k / 40)]),
      f = dot(front, out) >= 0 ? front : front.map((v) => -v),
      n = unit(add(f, out)),
      back = f.map((v) => -v);
    assert.ok(Math.hypot(...add(side(f, n), n, -1)) < 1e-9, `card ${k}: the front keeps its normal`);
    const seen = side(back, n);
    assert.ok(dot(seen, out) >= -1e-9 && dot(seen, back) >= -1e-9, `card ${k}: the back leans out, toward its viewer`);
    if (dot(f, out) < 0.999)
      assert.ok(
        dot(
          n.map((v) => -v),
          out,
        ) < 0,
        `card ${k}: the old flip leaned into the mass`,
      );
  }
});

test("a ring whose normal map is baked about its boards bends the face drawn, not the crown's blend (KB-PROCEDURAL-BOARDSPEC1)", () => {
  // Measured 2026-11-30 on the GPU (tele3 frames, alder at radius 250): the far boards bent scatterCrownSide's blend by
  // their baked texel normals, which already hold that blend about the board's plane, so 30 percent of board pixels
  // shaded facing away (n . v 0.234 against the near cards' 0.587) and mirrored 1.3 times the near crown's sky. Sided
  // by the face drawn they average 0.567, the near crown's; the near cards sided that way drop to 0.459, so only the
  // board ring changes.
  const flat = {
    width: 2,
    height: 2,
    data: new Uint8Array(16).fill(128).map((v, i) => (i % 4 === 3 ? 255 : i % 4 === 2 ? 255 : v)),
  };
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = shadowed;
  h.context.bindings = [];
  const effect = new Scatter(card, {
    count: 4,
    material: new PbrMaterial(),
    textures: { ...textures(0.5), normal: flat, bakedNormals: [false, false, true] },
    crownLight: crown,
  });
  h.engine.use(effect);
  h.engine.frameGraph.execute(h.context);
  const codes = h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
  effect.dispose();
  const crownSided = /let n=scatterPerturb\(scatterCrownSide\(i\.position,frame\.eye\.xyz,i\.normal\),/,
    faceSided = /let n=scatterPerturb\(normalize\(i\.normal\)\*select\(-1\.0,1\.0,facing\),/;
  assert.ok(
    codes.some((c) => crownSided.test(c)),
    'the near and middle cards keep the crown blend',
  );
  const board = codes.filter((c) => faceSided.test(c));
  assert.equal(board.length, 1, 'the far ring draws its own stage, its base the face drawn');
  // The board keeps the rest of the crown light: its leaf light and the crown's sun.
  assert.match(board[0], /scatterLeaf\(i\.position,v,l,surfColor,surfMetal,i\.crownOut,i\.crownCard,i\.crownAt\)/);
  // Checked: three booleans, on a ring with a normal map.
  for (const bakedNormals of [true, [true, false], [1, 0, 0]])
    assert.throws(() => new Scatter(card, { ...leaves, textures: { ...textures(0.5), normal: flat, bakedNormals } }), {
      name: 'TypeError',
      message: /bakedNormals must be three booleans/,
    });
  assert.throws(
    () => new Scatter(card, { ...leaves, textures: { ...textures(0.5), bakedNormals: [false, false, true] } }),
    {
      name: 'TypeError',
      message: /bakedNormals names rings whose normal map is baked/,
    },
  );
});

test("a baked ring reads Sky's reflection through its texels' spread, its BRDF at their roughness (KB-PROCEDURAL-BOARDSPEC1)", () => {
  // Measured 2026-11-30 on the GPU (tele3 frames, alder at radius 250, n . v and roughness matched): the far boards'
  // sky reflection was 1.19 times the near crown's. Each board texel stored its samples' mean normal at unit length,
  // so the leaves' spread under it was lost (board n_y spread 0.33 against the near cards' 0.43) and its reflections
  // bunched in the bright band above the horizon (41 percent against 31). The texel's length is now that spread
  // (mean resultant length 0.91 on the alder); widening the whole roughness by it took the BRDF's masking down 30
  // percent (0.78 times the near sky); widening the sky's lobe alone gives 1.10.
  const flat = {
    width: 2,
    height: 2,
    data: new Uint8Array(16).fill(128).map((v, i) => (i % 4 === 3 ? 255 : i % 4 === 2 ? 255 : v)),
  };
  const sky = 'let margoAmbient=skyLighting(n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0);';
  const shader =
    'fn skyRadiance(r:vec3f,rough:f32)->vec3f {return vec3f(1.0);}\n' +
    shadowed.replace('let linear=', sky + 'let linear=');
  const draw = (crownLight) => {
    const h = optionalGPU();
    h.engine.lighting = {
      direction: new Float32Array([-1, 0.13, 0, 1]),
      radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
    };
    h.context.shader = shader;
    h.context.bindings = [];
    const effect = new Scatter(card, {
      count: 4,
      material: new PbrMaterial(),
      textures: { ...textures(0.5), normal: flat, bakedNormals: [false, false, true] },
      ...(crownLight ? { crownLight } : {}),
    });
    h.engine.use(effect);
    h.engine.frameGraph.execute(h.context);
    const codes = h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
    effect.dispose();
    return codes;
  };
  const lobe = /let surfR=min\(length\(surfMap\)\+0\.0067924,1\.0\);let surfA=surfRough\*surfRough;let surfLobe=/;
  for (const crownLight of [crown, undefined]) {
    const codes = draw(crownLight),
      board = codes.filter((c) => c.includes('fn scatterSkyLobe('));
    assert.equal(board.length, 1, `the far ring draws its own stage${crownLight ? '' : ' without crownLight too'}`);
    assert.match(board[0], lobe);
    // The BRDF keeps the texel's roughness; only the sky's blur reads the lobe.
    assert.match(board[0], /skyRadiance\(r,lobe\)\/max\(skyRadiance\(r,clamp\(rough,0\.0,1\.0\)\),vec3f\(1e-6\)\)/);
    assert.ok(!/;surfRough=/.test(board[0]), 'surfRough is not widened');
    // The sun's highlight reads the widened lobe in its D alone; masking keeps the texel's alpha^2.
    assert.ok(
      board[0].includes(
        'let surfLa2=surfLobe*surfLobe*surfLobe*surfLobe;let q=max(dot(k,k),step(nh,0.0))+surfLa2*nh*nh;let d=surfLa2/(3.14159265*q*q);',
      ),
      "the board's direct GGX D is widened by the spread (KB-PROCEDURAL-BOARDSPEC1, the sun)",
    );
    assert.match(board[0], /let g=2\.0\*nl\*nv\/max\(nl\*sqrt\(a2\+/);
    for (const near of codes.filter((c) => !c.includes('fn scatterSkyLobe(') && c.includes('let d=')))
      assert.ok(!near.includes('surfLa2'), 'a ring without baked normals keeps its D');
    assert.ok(
      board[0].includes(
        crownLight
          ? 'let margoAmbient=scatterSkyLobe(surfLobe,n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0)' +
              '-scatterSkyLobe(surfLobe,n,v,vec3f(0.0),0.0,surfRough,vec3f(0.04),1.0)' +
              '*(1.0-scatterCrownSees(i.crownAt,i.crownTurn,reflect(-v,n)));'
          : 'let margoAmbient=scatterSkyLobe(surfLobe,n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0);',
      ),
      'the crown still dims the widened reflection along reflect(-v, n)',
    );
    assert.ok(
      codes.some((c) => c.includes(sky.slice(0, -1)) && !c.includes('surfLobe')),
      'the near cards keep the plain sky',
    );
  }
});

test("a crown leaf's sky reflection is dimmed along its reflected ray through the crown (KB-SCATTER-LEAFSKYSPEC1)", () => {
  // Under an attached Sky, the ambient is its split sum. A shaded leaf inside a crown mirrored the open sky its own
  // crown hides (the contact stage's factor is the hemisphere's mean, not the reflected ray's), so shaded oak leaves
  // read steel blue. The specular part now loses what the crown keeps off the reflected ray.
  const sky = 'let margoAmbient=skyLighting(n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0);';
  const shader = shadowed.replace('let linear=', sky + 'let linear=');
  const code = lit({ ...leaves, crownLight: crown }, Scatter, shader);
  assert.ok(
    code.includes(
      'let margoAmbient=skyLighting(n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0)' +
        '-skyLighting(n,v,vec3f(0.0),0.0,surfRough,vec3f(0.04),1.0)' +
        '*(1.0-scatterCrownSees(i.crownAt,i.crownTurn,reflect(-v,n)));',
    ),
    'the specular sky term is occluded along reflect(-v, n)',
  );
  // The ray's chance through the crown is the sun's path through the envelope (KB-PROCEDURAL-BAKEBACK1: not the card's
  // own mass, which the ray never enters).
  assert.match(
    code,
    /return scatterCrownSun\(scatterUnturn\(r,turn\.x,turn\.y,up\),at,material\[7\],material\[8\]\.y\);/,
  );
  assert.match(code, /@location\(\d+\) @interpolate\(flat\) crownTurn:vec4f/);
  // A single leaf (no crownLight) keeps the sky's line as it was.
  const single = lit(leaves, Scatter, shader);
  assert.ok(single.includes(sky) && !single.includes('scatterCrownSees'));
});

test("a crown leaf's reflected ray leaves its own mass, near card or far board alike (KB-PROCEDURAL-BAKEBACK1)", () => {
  // The sky's reflection was dimmed by the card's own mass along reflect(-v, n), the way out taken as the stored
  // normal mirrored about the face. Shaded with the seen face blended with that way out, a near card's ray never enters
  // its mass (out . r = v . face >= 0), but a far board's way out was its own plane, so its baked texel normals lost
  // about 0.4 of the sky the near cards keep. The term is gone: only the envelope's path dims the ray.
  const norm = (a) => {
      const l = Math.hypot(...a);
      return a.map((v) => v / l);
    },
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    mirror = (a, n) => a.map((v, i) => 2 * dot(a, n) * n[i] - v),
    reflect = (v, n) => n.map((x, i) => 2 * dot(v, n) * x - v[i]);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  let board = 0;
  for (let k = 0; k < 2000; k++) {
    const face = norm([rand(), rand(), rand()]),
      out = norm([rand(), rand(), rand()]),
      v = norm([rand(), rand(), rand()]),
      seen = dot(face, v) >= 0 ? face : face.map((x) => -x);
    if (dot(seen, out) < -0.99) continue;
    // The near card: the shading normal bisects the seen face and the way out (scatterCrownSide).
    const n = norm(seen.map((x, i) => x + out[i])),
      r = reflect(v, n);
    assert.ok(dot(mirror(seen, n), r) >= dot(v, seen) - 1e-9 && dot(out, r) >= -1e-9, `card ${k}`);
    // The far board seen face on: its plane as the way out, its texel normal n.
    if (dot([0, 0, 1], reflect([0, 0, 1], n)) < 0) board++;
  }
  assert.ok(board > 200, `a board's plane took ${board} rays into a mass`);
  const code = lit(
    { ...leaves, crownLight: crown },
    Scatter,
    shadowed.replace(
      'let linear=',
      'let margoAmbient=skyLighting(n,v,surfColor,surfMetal,surfRough,vec3f(0.04),1.0);let linear=',
    ),
  );
  assert.ok(!/fn scatterCrownSees[^}]*dot\(out,r\)/.test(code), 'no own-mass term on the sky ray');
  assert.ok(!code.includes('scatterCrownSees(i.position,v,i.crownOut'), 'the sky ray does not read the stored way out');
});

test('crownLight is checked and needs the leaf light', () => {
  const material = new PbrMaterial();
  for (const crownLight of [
    { ...crown, height: -1 },
    { ...crown, radius: [5] },
    { ...crown, radius: [0, 4] },
    { ...crown, extinction: 101 },
    { ...crown, mass: 21 },
    { ...crown, extinction: NaN },
    { ...crown, shape: 'box' },
    { ...crown, clump: 0 },
    { ...crown, tip: 0.5 },
    { ...crown, shape: 'cone', tip: 1.1 },
  ])
    assert.throws(() => new Scatter(card, { ...leaves, crownLight }), {
      name: 'RangeError',
      message: /crownLight needs/,
    });
  assert.throws(() => new Scatter(card, { ...leaves, crownLight: 1 }), { name: 'TypeError' });
  for (const options of [{ material }, { ...leaves, leafTransmission: false }])
    assert.throws(() => new Scatter(card, { ...options, crownLight: crown }), {
      name: 'RangeError',
      message: /needs leafTransmission on/,
    });
});

// KB-SCATTER-CONIFERBACKLIT1: a conifer's crown is a cone, its tip radius[1] over the height and its base as far below.
test("crownLight's material vectors hold the shape, the tip and the clump, a third of the radius by default", () => {
  const values = (crownLight) => {
    const h = optionalGPU(),
      s = new Scatter(card, { count: 4, ...leaves, crownLight });
    h.engine.lighting = {
      direction: new Float32Array([-1, 0.13, 0, 1]),
      radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
    };
    h.context.shader = shadowed;
    h.context.bindings = [];
    h.engine.use(s);
    h.engine.frameGraph.execute(h.context);
    // The material uniform's crown vectors, after the 7 of the material and wind.
    const v = Array.from(s.materialValues.slice(28, 36));
    s.dispose();
    return v;
  };
  // The shape: -1 an ellipsoid, else the cone's tip.
  assert.deepEqual(values(crown), [6, 5, 4, 0.2, 1.7, -1, 5 / 3, 0].map(Math.fround));
  assert.deepEqual(values({ ...crown, shape: 'cone', clump: 0.4 }), [6, 5, 4, 0.2, 1.7, 0, 0.4, 0].map(Math.fround));
  assert.deepEqual(values({ ...crown, shape: 'cone', tip: 0.3 }), [6, 5, 4, 0.2, 1.7, 0.3, 5 / 3, 0].map(Math.fround));
});

test('light through grass blades is in the shadowed direct light too', () => {
  const code = lit({ material: new PbrMaterial(), blades: { translucency: 0.6 } }, GrassScatter);
  assert.match(code, /let direct=foliageTranslucency\([^;]+i\.transl\)\*vec3f\(1\.0909,1\.1726,0\.0\)\*i\.color\+/);
  assert.ok(code.includes(lightSide));
  assert.equal(code.match(/let linear=([^;]+);/)[1].includes('foliageTranslucency'), false);
});

test("a baked ring's boards pass the light through the leaves they stand for, not through their own face (KB-SCATTER-BAKEDLEAF1)", () => {
  // Measured 2026-11-30 on the GPU (tele3 frames, sun behind the camera, pole Douglas-firs at radius 250): the far
  // conifer cards, vertical planes about the axis, part the eye and the sun only within the 17 degrees between them, so
  // judged by their own face they passed no light (DBG=tr 0) where the near ring's needles passed 0.003. A board's
  // leaves face every way: the mean of max(-f . l, 0) over leaves facing the viewer is (1 - v . l) / 4.
  const flat = {
    width: 2,
    height: 2,
    data: new Uint8Array(16).fill(128).map((v, i) => (i % 4 === 3 ? 255 : i % 4 === 2 ? 255 : v)),
  };
  const h = optionalGPU();
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = shadowed;
  h.context.bindings = [];
  const effect = new Scatter(card, {
    count: 4,
    material: new PbrMaterial(),
    textures: { ...textures(0.5), normal: flat, bakedNormals: [false, false, true] },
    crownLight: crown,
  });
  h.engine.use(effect);
  h.engine.frameGraph.execute(h.context);
  const codes = h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code);
  effect.dispose();
  const faceSided = /let n=scatterPerturb\(normalize\(i\.normal\)\*select\(-1\.0,1\.0,facing\),/,
    board = codes.filter((c) => faceSided.test(c)),
    cards = codes.filter((c) => c.includes('fn scatterLeaf(') && !faceSided.test(c));
  assert.equal(board.length, 1);
  assert.ok(cards.length > 0);
  assert.match(board[0], /let lobe=\(1\.0-dot\(v,l\)\)\*0\.25\*scatterCrownLit\(at,card,out,l\);/);
  for (const c of cards) assert.match(c, /let lobe=max\(-dot\(face,l\),0\.0\)\*scatterCrownLit\(at,card,out,l\);/);
  // The mean itself, over leaves facing the viewer at every angle (spherical), against the closed form.
  let s = 0,
    seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    th = 0.7,
    l = [Math.sin(th), 0, Math.cos(th)],
    N = 200000;
  for (let k = 0; k < N; k++) {
    const z = 2 * rnd() - 1,
      p = 2 * Math.PI * rnd(),
      r = Math.sqrt(1 - z * z),
      f = (z >= 0 ? 1 : -1) * (r * Math.cos(p) * l[0] + z * l[2]);
    s += Math.max(-f, 0);
  }
  assert.ok(Math.abs(s / N - (1 - Math.cos(th)) / 4) < 0.002, `${s / N} against ${(1 - Math.cos(th)) / 4}`);
});
