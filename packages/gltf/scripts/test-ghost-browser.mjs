// @margoengine/gltf/ghost on a real GPU: a loaded model's parts fade from opaque to a see-through shell at run time.
// Quads stand in for a locomotive's body (the shell) over its machine room (a red part behind it). Checks: the fade
// shows exactly the share of what is behind; a part sharing the shell's material is untouched; the silhouette term
// matches the plain opacity it equals at the centre pixel; fade 0 and dispose() restore the frame and the shadow map
// byte for byte; the shell's shadow keeps the share of texels its opacity stops; two overlapping shells composite in
// correct depth order whatever the file order, and with @margoengine/oit identically in either order; repeat frames
// are identical.   node packages/gltf/scripts/test-ghost-browser.mjs
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openBrowser } from '../../../scripts/browser.js';
import { runSuite } from '../../../scripts/support/shutdown.mjs';

/** A glTF of unit quads facing +z: [name, material, translation, scale, rotation?] each; a material is a base colour or a glTF material. */
function quads(parts, materials) {
  const pos = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
    nor = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    idx = new Uint32Array([0, 1, 2, 0, 2, 3]),
    buffers = [pos, nor, idx];
  const doc = {
    asset: { version: '2.0' },
    buffers: buffers.map((b) => ({ byteLength: b.byteLength })),
    bufferViews: buffers.map((b, i) => ({ buffer: i, byteLength: b.byteLength })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: 6, type: 'SCALAR' },
    ],
    meshes: materials.map((_, material) => ({
      primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material }],
    })),
    materials: materials.map((m) =>
      Array.isArray(m)
        ? { pbrMetallicRoughness: { baseColorFactor: m, metallicFactor: 0, roughnessFactor: 1 }, doubleSided: true }
        : m,
    ),
    extensionsUsed: [...new Set(materials.flatMap((m) => Object.keys(m.extensions ?? {})))],
    nodes: parts.map(([name, mesh, translation, scale, rotation]) => ({
      name,
      mesh,
      translation,
      scale: [scale, scale, scale],
      ...(rotation ? { rotation } : {}),
    })),
    scenes: [{ nodes: parts.map((_, i) => i) }],
  };
  return { doc, buffers: buffers.map((b) => [...new Uint8Array(b.buffer)]) };
}
const RED = [1, 0, 0, 1],
  GREY = [0.8, 0.8, 0.8, 1],
  BLUE = [0.1, 0.2, 1, 1],
  GREEN = [0.1, 1, 0.2, 1];
const tilt = [0, Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6)]; // 60 degrees about y: n.v = 0.5 at the centre
const yaw = (radians) => [0, Math.sin(radians / 2), 0, Math.cos(radians / 2)];
// Frosted glass as the Khronos CommercialRefrigerator's door: transmission, clearcoat, and a volume here too.
const GLASS = {
  name: 'Glass',
  doubleSided: true,
  pbrMetallicRoughness: { baseColorFactor: [0.9, 0.95, 1, 1], metallicFactor: 0, roughnessFactor: 0.75 },
  extensions: {
    KHR_materials_transmission: { transmissionFactor: 1 },
    KHR_materials_volume: { thicknessFactor: 0.1, attenuationColor: [0.6, 0.9, 0.7], attenuationDistance: 0.5 },
    KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatRoughnessFactor: 0 },
  },
};
// Light along [0.6, 0, 0.8]: a shell out of view, facing the light, shadows the middle of the red part.
const SUN = [0.6, 0, 0.8];
const payload = {
  fade: quads(
    [
      ['Inner', 0, [0, 0, -0.5], 1.6],
      ['Shell', 1, [0, 0, 0.5], 1],
      ['Sibling', 1, [1.3, 0, 0.5], 0.5],
    ],
    [RED, GREY],
  ),
  tilted: quads(
    [
      ['Inner', 0, [0, 0, -0.5], 1.6],
      ['Shell', 1, [0, 0, 0.5], 1, tilt],
    ],
    [RED, GREY],
  ),
  near: quads(
    [
      ['Inner', 0, [0, 0, -0.5], 1.6],
      ['ShellA', 1, [0, 0, 0.3], 1.2],
      ['ShellB', 2, [0, 0, 0.7], 1.2],
    ],
    [RED, BLUE, GREEN],
  ),
  glass: quads(
    [
      ['Inner', 0, [0, 0, -0.5], 1.6],
      ['Shell', 1, [0, 0, 0.5], 1],
    ],
    [RED, GLASS],
  ),
  black: quads([['Shell', 0, [0, 0, 0.5], 1, yaw((80 * Math.PI) / 180)]], [[0, 0, 0, 1]]),
  sun: quads(
    [
      ['Inner', 0, [0, 0, -0.5], 1.6],
      ['Shell', 1, [0, 0, -0.5].map((v, i) => v + 4 * SUN[i]), 1, yaw(Math.atan2(SUN[0], SUN[2]))],
    ],
    [RED, GREY],
  ),
  far: quads(
    [
      ['ShellB', 0, [0, 0, 0.7], 1.2],
      ['ShellA', 1, [0, 0, 0.3], 1.2],
      ['Inner', 2, [0, 0, -0.5], 1.6],
    ],
    [GREEN, BLUE, RED],
  ),
};

const browser = await openBrowser({ startPath: '/tests/modern-extension.html', port: 'free' });
await runSuite(
  async () => {
    const result = await browser.page.evaluate(async (payload) => {
      const { EngineKernel } = await import('/packages/core/dist/index.js'),
        { engineRuntime } = await import('/packages/core/dist/extension.js'),
        { parseGLTF, parseGLTFAsync } = await import('/packages/gltf/dist/pbr.js'),
        { ghost, XRAY } = await import('/packages/gltf/dist/ghost.js'),
        { Shadows } = await import('/packages/shadows/dist/index.js'),
        { OIT } = await import('/packages/oit/dist/index.js');
      const size = 128,
        canvas = document.createElement('canvas');
      canvas.style.cssText = `width:${size}px;height:${size}px`;
      document.body.append(canvas);
      const instance = await EngineKernel.create(canvas, {
          backend: 'webgpu',
          capacity: 64,
          exactSize: [size, size],
          camera: { position: [0, 0, 4], target: [0, 0, 0], fov: 50, near: 0.1, far: 40 },
        }),
        engine = engineRuntime(instance),
        validation = [];
      engine.gpu.addEventListener('uncapturederror', (event) => validation.push(event.error.message));
      engine.lighting.direction.set([0.2, 0.3, 1, 1]);
      const device = engine.gpu,
        context = canvas.getContext('webgpu');
      context.configure({
        device,
        format: navigator.gpu.getPreferredCanvasFormat(),
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const readTexture = async (texture, bytes, aspect) => {
        const row = Math.ceil((texture.width * bytes) / 256) * 256,
          read = device.createBuffer({
            size: row * texture.height,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          });
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture, ...(aspect ? { aspect } : {}) }, { buffer: read, bytesPerRow: row }, [
          texture.width,
          texture.height,
          1,
        ]);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const all = new Uint8Array(read.getMappedRange()).slice(),
          out = new Uint8Array(texture.width * texture.height * bytes);
        for (let y = 0; y < texture.height; y++)
          out.set(all.subarray(y * row, y * row + texture.width * bytes), y * texture.width * bytes);
        read.unmap();
        read.destroy();
        return out;
      };
      const frame = async () => {
        let texture;
        const original = context.getCurrentTexture.bind(context);
        context.getCurrentTexture = () => (texture = original());
        try {
          instance.render({ culling: false });
        } finally {
          context.getCurrentTexture = original;
        }
        return readTexture(texture, 4);
      };
      // Render until two frames agree (pipelines compile, shadow maps settle).
      const settled = async () => {
        let pixels = await frame();
        for (let t = 0; t < 20; t++) {
          const next = await frame();
          if (next.every((v, i) => v === pixels[i])) return next;
          pixels = next;
        }
        throw new Error('frames did not settle in 20 renders');
      };
      const bgr = navigator.gpu.getPreferredCanvasFormat() === 'bgra8unorm';
      const at = (pixels, x, y) => {
        const i = (y * size + x) * 4,
          c = [pixels[i], pixels[i + 1], pixels[i + 2]];
        return bgr ? [c[2], c[1], c[0]] : c;
      };
      const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      const load = async (name) => {
        const fixture = payload[name],
          bytes = fixture.buffers.map((b) => new Uint8Array(b)),
          // The default decoders: glass gets the extended materials and the screen-space transmission pass.
          model = fixture.doc.extensionsUsed.length
            ? await parseGLTFAsync(instance, fixture.doc, bytes, [])
            : await parseGLTF(instance, fixture.doc, bytes, []);
        await model.compile();
        return model;
      };
      const node = (model, name) => model.nodes.find((n) => n.name === name);
      const out = {};

      // 1. The fade over a part sharing its material with an untouched sibling; then exact restore.
      {
        const model = await load('fade'),
          shell = node(model, 'Shell'),
          own = model.primitives.find((p) => p.node === shell).material,
          snapshot = JSON.stringify(own, (k, v) => (typeof v === 'function' || k === 'maps' ? undefined : v));
        const before = await settled();
        shell.visible = false;
        const hidden = await settled();
        shell.visible = true;
        const g = ghost(model, [shell], { opacity: 0, fade: 1 });
        const gone = await settled();
        g.fade = 0.5;
        const half = await settled(),
          halfAgain = await settled();
        g.fade = 0;
        const zero = await settled();
        g.set({ fade: 0.5 });
        const reapplied = await settled();
        g.dispose();
        const restored = await settled();
        const centre = [64, 64],
          sibling = [115, 64];
        out.fade = {
          before: at(before, ...centre),
          hidden: at(hidden, ...centre),
          gone: at(gone, ...centre),
          half: at(half, ...centre),
          siblingBefore: at(before, ...sibling),
          siblingGhosted: at(gone, ...sibling),
          deterministic: same(half, halfAgain) && same(half, reapplied),
          zeroRestores: same(zero, before),
          disposeRestores: same(restored, before),
          materialBack: model.primitives.find((p) => p.node === shell).material === own,
          materialUntouched:
            snapshot === JSON.stringify(own, (k, v) => (typeof v === 'function' || k === 'maps' ? undefined : v)),
          siblingMaterial: model.primitives.find((p) => p.node.name === 'Sibling').material === own,
        };
        let thrown = 0;
        for (const bad of [{ fade: 2 }, { opacity: -0.1 }, { power: 0 }, { color: [1, 1] }, { side: 'up' }])
          try {
            ghost(model, [shell], bad);
          } catch (error) {
            if (error instanceof RangeError) thrown++;
          }
        out.fade.rejected = thrown;
        model.dispose();
      }

      // 2. The silhouette term: opacity 0 face on, 1 at the edge, power 1 gives 0.5 where n.v = 0.5, as opacity 0.5 does.
      {
        const model = await load('tilted'),
          shell = node(model, 'Shell');
        const g = ghost(model, [shell], { opacity: 0, edge: 1, power: 1 });
        const fresnel = await settled();
        g.set({ opacity: 0.5, edge: 0.5 });
        const flat = await settled();
        g.set({ ...XRAY });
        const xray = await settled();
        g.dispose();
        out.tilted = { fresnel: at(fresnel, 64, 64), flat: at(flat, 64, 64), xray: at(xray, 64, 64) };
        model.dispose();
      }

      // 3. Shadows: the shell's caster keeps the share of texels its face-on opacity stops, and comes back exactly.
      {
        const shadows = Shadows.attach(instance, { resolution: 256, distance: 12 }),
          model = await load('fade'),
          shell = node(model, 'Shell'),
          removeCaster = shadows.add(model);
        const map = async () => {
          await settled();
          return new Float32Array((await readTexture(shadows.depthTexture, 4, 'depth-only')).buffer);
        };
        const before = await map();
        shell.visible = false;
        const hidden = await map();
        shell.visible = true;
        const g = ghost(model, [shell], { opacity: 0.3 });
        const ghosted = await map(),
          record = model.shadowPrimitives.find((r) => r.node === shell);
        g.set({ opacity: 0 });
        const clear = await map(),
          absent = !model.shadowPrimitives.some((r) => r.node === shell);
        g.dispose();
        const restored = await map();
        let texels = 0,
          kept = 0,
          keptClear = 0;
        for (let i = 0; i < before.length; i++)
          if (before[i] !== hidden[i]) {
            texels++;
            // The hashed caster is another pipeline: its depth may differ from the opaque one's in the last bit.
            if (Math.abs(ghosted[i] - before[i]) < 1e-5) kept++;
            if (Math.abs(clear[i] - before[i]) < 1e-5) keptClear++;
          }
        out.shadow = {
          texels,
          share: kept / texels,
          clearShare: keptClear / texels,
          hashed: typeof record?.hashed === 'function',
          alpha: record?.alpha,
          absent,
          notTinted: !model.tintPrimitives.some((r) => r.node === shell),
          restores: same(new Uint8Array(restored.buffer), new Uint8Array(before.buffer)),
        };
        removeCaster();
        model.dispose();
        shadows.dispose();
      }

      // 4. Two overlapping shells at half opacity: sorted far to near in either file order; with OIT, order-free.
      {
        const lit = {};
        for (const name of ['near', 'far']) {
          const model = await load(name),
            [a, b] = [node(model, 'ShellA'), node(model, 'ShellB')];
          b.visible = false;
          lit[name + 'Blue'] = at(await settled(), 64, 64);
          b.visible = true;
          lit[name + 'Green'] = at(await settled(), 64, 64);
          a.visible = b.visible = false;
          lit[name + 'Red'] = at(await settled(), 64, 64);
          a.visible = b.visible = true;
          const g = ghost(model, (p) => p.node.name.startsWith('Shell'), { opacity: 0.5 });
          lit[name + 'Sorted'] = at(await settled(), 64, 64);
          const oit = OIT.attach(instance),
            remove = oit.add(model);
          lit[name + 'Oit'] = at(await settled(), 64, 64);
          remove();
          oit.dispose();
          g.dispose();
          model.dispose();
        }
        out.overlap = lit;
      }
      // 5. Glass (transmission, volume, clearcoat) ghosts as any material: at opacity 0 it shows exactly what is behind.
      {
        const model = await load('glass'),
          shell = node(model, 'Shell');
        const before = await settled();
        shell.visible = false;
        const hidden = await settled();
        shell.visible = true;
        const g = ghost(model, [shell], { opacity: 0 });
        const gone = await settled();
        g.set({ ...XRAY });
        const xray = await settled();
        g.dispose();
        const restored = await settled();
        out.glass = {
          before: at(before, 64, 64),
          hidden: at(hidden, 64, 64),
          gone: at(gone, 64, 64),
          xray: at(xray, 64, 64),
          transmissive: !!model.primitives.find((p) => p.node === shell).material.tint,
          restores: same(restored, before),
        };
        model.dispose();
      }

      // 6. A black shell nearly edge on (n.v = 0.17): the rim shows its outline whatever the paint.
      {
        const model = await load('black'),
          shell = node(model, 'Shell');
        const g = ghost(model, [shell], { opacity: 1, edge: 1, power: 1, color: [1, 1, 1], rim: 0 });
        const plain = at(await settled(), 64, 64);
        g.set({ rim: 1 });
        const rim = at(await settled(), 64, 64);
        g.set({ ...XRAY, rim: 0 });
        const xrayNoRim = at(await settled(), 64, 64);
        g.set({ ...XRAY });
        const xray = at(await settled(), 64, 64);
        g.dispose();
        out.black = { plain, rim, xrayNoRim, xray };
        model.dispose();
      }

      // 7. The shadow of a fading shell: smooth in a coloured map, hashed grain in a plain one.
      {
        engine.lighting.direction.set([0.6, 0, 0.8, 1]);
        const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const patch = (pixels) => {
          let sum = 0,
            square = 0,
            n = 0;
          for (let y = 58; y < 70; y++)
            for (let x = 58; x < 70; x++) {
              const v = lin(at(pixels, x, y)[0]);
              sum += v;
              square += v * v;
              n++;
            }
          const mean = sum / n;
          return { mean, std: Math.sqrt(Math.max(0, square / n - mean * mean)) };
        };
        const run = async (colored) => {
          const shadows = Shadows.attach(instance, { resolution: 512, distance: 12, colored }),
            model = await load('sun'),
            shell = node(model, 'Shell'),
            remove = shadows.add(model);
          shell.visible = false;
          const lit = patch(await settled());
          shell.visible = true;
          const full = patch(await settled());
          const g = ghost(model, [shell], { opacity: 0.3 });
          const ghosted = patch(await settled());
          g.set({ opacity: 1 });
          const opaque = patch(await settled());
          g.dispose();
          remove();
          model.dispose();
          shadows.dispose();
          return { lit, full, ghosted, opaque };
        };
        out.sun = { colored: await run(true), plain: await run(false) };
        engine.lighting.direction.set([0.2, 0.3, 1, 1]);
      }
      return { validation, ...out };
    }, payload);
    console.log(JSON.stringify(result));
    const near = (a, b, tolerance, message) =>
      assert.ok(
        a.every((v, i) => Math.abs(v - b[i]) <= tolerance),
        `${message}: ${a} against ${b}`,
      );
    assert.deepEqual(result.validation, []);
    const { fade, tilted, shadow, overlap } = result;
    // Fully faded, the shell shows exactly what is behind it; half faded, the mean of the two (display-space blend).
    assert.notDeepEqual(fade.before, fade.hidden, 'the shell covers the inner part');
    near(fade.gone, fade.hidden, 1, 'fade 1, opacity 0 shows the part behind');
    near(
      fade.half,
      fade.before.map((v, i) => (v + fade.hidden[i]) / 2),
      2,
      'fade 0.5 is half the shell',
    );
    assert.deepEqual(fade.siblingGhosted, fade.siblingBefore, 'a part sharing the material is untouched');
    assert.ok(fade.deterministic, 'the same fade draws the same frame, re-applied too');
    assert.ok(fade.zeroRestores, 'fade 0 draws the frame as loaded, byte for byte');
    assert.ok(fade.disposeRestores, 'dispose draws the frame as loaded, byte for byte');
    assert.ok(
      fade.materialBack && fade.materialUntouched && fade.siblingMaterial,
      'the own material is back, unwritten',
    );
    assert.equal(fade.rejected, 5, 'invalid options throw RangeError');
    // The silhouette term at n.v = 0.5, power 1: (opacity 0 .. edge 1) gives the same pixel as a flat 0.5.
    near(tilted.fresnel, tilted.flat, 2, 'opacity runs from face to edge along (1 - |n.v|)^power');
    assert.notDeepEqual(tilted.xray, tilted.flat, 'the x-ray look tints and desaturates the shell');
    // Shadows: opacity 0.3 keeps about 30% of the shell's caster texels; opacity 0 none, and the record leaves.
    assert.ok(shadow.texels > 500, `the shell casts: ${shadow.texels} texels`);
    assert.ok(shadow.hashed && Math.abs(shadow.alpha - 0.3) < 1e-6, 'a hashed caster at the face-on opacity');
    assert.ok(Math.abs(shadow.share - 0.3) < 0.08, `shadow share ${shadow.share} at opacity 0.3`);
    assert.equal(shadow.clearShare, 0, 'opacity 0 casts nothing');
    assert.ok(shadow.absent && shadow.notTinted, 'a clear shell leaves the casters; a hashed one is not also tinted');
    assert.ok(shadow.restores, 'dispose restores the shadow map byte for byte');
    // Two shells over red, each half opaque, green nearest: 0.5 G + 0.25 B + 0.25 R in either file order.
    for (const name of ['near', 'far']) {
      const [r, b, g] = [overlap[name + 'Red'], overlap[name + 'Blue'], overlap[name + 'Green']];
      near(
        overlap[name + 'Sorted'],
        g.map((v, i) => 0.5 * v + 0.25 * b[i] + 0.25 * r[i]),
        3,
        `sorted (${name} file order)`,
      );
    }
    near(overlap.nearOit, overlap.farOit, 1, 'OIT draws the overlapping shells the same in either order');
    // Glass: loaded on the transmission path, ghosted to a plain blended surface that shows exactly what is behind.
    const { glass, black, sun } = result;
    assert.ok(glass.transmissive, 'the fixture is transmissive glass');
    assert.notDeepEqual(glass.before, glass.hidden, 'the frosted glass changes what is behind it');
    near(glass.gone, glass.hidden, 1, 'ghosted glass at opacity 0 shows what is behind exactly');
    assert.notDeepEqual(glass.xray, glass.hidden, 'XRAY draws the glass as a shell');
    assert.ok(glass.restores, 'glass comes back exactly');
    // Black paint: no rim, black; rim 1 at (1 - |n.v|) = 0.83 adds that much white light; XRAY's rim reads on black.
    assert.ok(
      black.plain.every((v) => v < 20),
      `black without rim: ${black.plain}`,
    );
    assert.ok(
      black.rim.every((v, i) => v - black.plain[i] > 150),
      `the rim lights a black edge: ${black.rim}`,
    );
    assert.ok(
      black.xray[2] - black.xrayNoRim[2] > 40,
      `XRAY outlines black paint: ${black.xray} against ${black.xrayNoRim}`,
    );
    // Shadow: a ghost at opacity 0.3 lets 70% of the direct light through; in a coloured map with no grain.
    const { colored, plain } = sun;
    assert.ok(colored.lit.mean - colored.full.mean > 0.05, `the shell shadows the patch: ${JSON.stringify(colored)}`);
    const expected = colored.full.mean + 0.7 * (colored.lit.mean - colored.full.mean);
    assert.ok(
      Math.abs(colored.ghosted.mean - expected) < 0.02,
      `smooth share: ${colored.ghosted.mean} against ${expected}`,
    );
    assert.ok(
      colored.ghosted.std <= colored.full.std + 0.004,
      `no grain in a coloured map: ${JSON.stringify(colored)}`,
    );
    assert.ok(Math.abs(colored.opaque.mean - colored.full.mean) < 0.01, 'opacity 1 shadows as the opaque shell');
    assert.ok(plain.ghosted.std > colored.ghosted.std, `a plain map hashes: ${JSON.stringify(plain)}`);
    assert.ok(plain.ghosted.mean > plain.full.mean && plain.ghosted.mean < plain.lit.mean, 'a plain map still fades');
    assert.notDeepEqual(overlap.nearOit, overlap.nearRed, 'OIT draws the shells');
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/gltf-ghost.json', JSON.stringify({ hardware: browser.hardware, ...result }, null, 2));
  },
  () => browser.close(),
);
