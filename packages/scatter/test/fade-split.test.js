// KB-BIOMES-RINGPOP1: every part of a fading Scatter splits its rings into a solid share (no dither, no discard) and
// the fade band's share. Covered rings (cover, tip, body and their depth passes) take the band's slot list; veils and
// the compat route, which have no slot list of the frame, take the band's share marked in the vertex stage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, PbrMaterial } from '@margoengine/core';
import { GrassScatter } from '../dist/grass.js';
import { Scatter } from '../dist/index.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';
import { wgsl } from '../../core/src/shaders.ts';

const SOLID = 'if(data.rotation.w!=0.0){var hidden:Output;',
  MARK = 'if(data.rotation.w==0.0){var hidden:Output;',
  BAND = 'let data=instances[bandList[index]];',
  READ = 'let data=instances[index];';
const shareOf = (code) =>
  code.includes(BAND) ? 'band' : code.includes(SOLID) ? 'solid' : code.includes(MARK) ? 'mark' : 'all';
const lit = (vendor) => {
  const h = optionalGPU();
  if (vendor) h.engine.gpu.adapterInfo = { vendor };
  h.engine.lighting = {
    direction: new Float32Array([-1, 0.13, 0, 1]),
    radiance: new Float32Array([1, 0.8, 0.54, 0.18]),
  };
  h.context.shader = wgsl;
  h.context.bindings = [];
  return h;
};

test('a covered ring draws every stage and its depth in a solid share, then the band share through the slot list', () => {
  const draw = (lodFade) => {
    const h = lit(),
      grass = new GrassScatter({
        count: 64,
        material: new PbrMaterial(),
        ...(lodFade === undefined ? {} : { lodFade }),
      });
    h.engine.use(grass);
    h.engine.frameGraph.execute(h.context);
    const stages = h.pipelines.filter((p) => p.fragment).map((p) => p.vertex.module.code),
      indirect = h.counts.indirect;
    grass.dispose();
    return { stages, indirect };
  };
  const split = draw(),
    whole = draw(0),
    shares = split.stages.map(shareOf);
  assert.ok(!shares.includes('all'), `no stage draws every instance dithered: ${shares}`);
  assert.ok(!shares.includes('mark'), 'the colour pass has its slot list: no marked share');
  assert.equal(
    shares.filter((s) => s === 'solid').length,
    shares.filter((s) => s === 'band').length,
    'a band twin a stage',
  );
  // The band's twin reads every instance through the list: none of its reads is left on the plain index.
  for (const code of split.stages.filter((c) => shareOf(c) === 'band')) assert.ok(!code.includes(READ));
  // Every stage of the unsplit grass doubles: cover, tip, body and the covered depths.
  assert.ok(
    whole.stages.every((c) => shareOf(c) === 'all'),
    'lodFade 0 keeps one share',
  );
  assert.equal(split.stages.length, 2 * whole.stages.length);
  assert.equal(split.indirect, 2 * whole.indirect, 'each ring drawn once a share');
});

test("a veil draws a fading ring's solid share, then its band's marked in the vertex stage", () => {
  const h = lit(),
    grass = new GrassScatter({ count: 64, material: new PbrMaterial() });
  h.engine.use(grass);
  h.engine.frameGraph.execute(h.context);
  // The ambient replay of the same frame, view and depth as the last colour pass.
  Object.assign(grass['veiled'], { encoder: h.context.encoder, depth: h.context.depth, view: h.context.view });
  const before = h.pipelines.length,
    indirect = h.counts.indirect ?? 0;
  assert.ok(grass['veil'](h.context, 'rgba16float'), 'the veil drew');
  const made = h.pipelines.slice(before).map((p) => shareOf(p.vertex.module.code));
  assert.ok(made.length > 0 && made.length % 2 === 0, `solid and marked pairs: ${made}`);
  for (let i = 0; i < made.length; i += 2) assert.deepEqual(made.slice(i, i + 2), ['solid', 'mark']);
  const covered = [0, 1, 2].filter((i) => grass['coverRing'](i) !== 'opaque').length;
  assert.equal((h.counts.indirect ?? 0) - indirect, 2 * covered, 'each covered ring once a share');
  grass.dispose();
});

test('the compat route draws a fading ring solid, then marked, each from every instance (no compute, no slot list)', async () => {
  const h = lit('margo-webgl2'),
    scatter = new Scatter([box(), box(0.5), box(0.25)], { count: 16 });
  h.engine.use(scatter);
  await scatter.ready;
  assert.ok(scatter['route'], 'the route is in place');
  h.engine.frameGraph.execute(h.context);
  const shares = h.pipelines.filter((p) => p.fragment).map((p) => shareOf(p.vertex.module.code));
  assert.deepEqual([...new Set(shares)].sort(), ['mark', 'solid'], `${shares}`);
  assert.equal(h.counts.indirect ?? 0, 0, 'no indirect draws on the route');
  assert.equal(h.counts.indexed, 6, 'three rings, solid then marked');
  scatter.dispose();
});
