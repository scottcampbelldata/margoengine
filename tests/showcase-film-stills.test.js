// Faults found on the showcase films' stills and traced to how a film uses its packages. Plain data: no browser.
// - Above the Treeline drew its sky with the Preetham fit, whose horizon at the film's 21 degree sun is warm grey at
//   every azimuth, so a taupe band showed between the clouds (KB-FILMS-TREELINESTILLS1, KB-SKY-PREETHAMHORIZON1).
// - The Solar Field drew its hero trackers with the textured module and its field trackers with one flat dark box per
//   module, so the hero rows stood out as a lighter island with a cell grid (KB-FILMS-SOLARSTILLS1).
// - The Solar Field placed its drive heads unturned, so the controller box (the model's +x face) sat on the post's far
//   face from the `drive` camera, which looks at the hero drive from world -x (KB-FILMS-SOLARSTILLS1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const film = (name) => readFileSync(resolve(import.meta.dirname, '../examples/showcase-films', name), 'utf8');

/** The argument text of every `Sky.attach(...)` call in `source`. */
function skyCalls(source) {
  return [...source.matchAll(/\bSky\.attach\(/g)].map(({ index }) => {
    const from = source.indexOf('(', index);
    let depth = 0;
    for (let i = from; i < source.length; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')' && --depth === 0) return source.slice(from, i + 1);
    }
    throw new Error('an unclosed Sky.attach call');
  });
}

test('Above the Treeline draws its sky with the physical model', () => {
  const calls = skyCalls(film('above-the-treeline.js'));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\bmodel\s*:\s*'bruneton'/, 'the Treeline sky is back on the Preetham fit');
});

test("the Solar Field's field trackers carry the hero trackers' module materials", () => {
  const source = film('the-solar-field.js');
  const hero = /box\(\[2\.17, 0\.018, 1\.077\], (\w+),/.exec(source),
    field = /\[modules\(\[2\.17, 0\.018, 1\.077\], 0\.115\), (\w+)\]/.exec(source);
  assert.ok(hero && field, 'the module glass is no longer found in the film');
  assert.equal(field[1], hero[1], 'the field rows draw their glass with a material of their own');
  for (const layer of ['\\[2\\.224, 0\\.05, 1\\.124\\]', '\\[2\\.176, 0\\.008, 1\\.081\\]']) {
    const h = new RegExp(`box\\(${layer}, (\\w+),`).exec(source),
      f = new RegExp(`\\[modules\\(${layer}, [\\d.]+\\), (\\w+)\\]`).exec(source);
    assert.ok(h && f && h[1] === f[1], `the field rows' module layer ${layer} differs from the hero rows'`);
  }
});

test("the Solar Field turns each drive head so its controller box faces the drive camera's aisle", () => {
  const source = film('the-solar-field.js');
  const push = /drives\.push\(([^)]*)\)/.exec(source);
  assert.ok(push, 'the drive head placement is no longer found in the film');
  const m = push[1].split(',').map((word) => word.trim());
  // Column-major: the model's x axis (m[0..2]) maps to world -x and its z axis (m[8..10]) to world -z, a half turn
  // about the vertical that keeps the slew ring on the tube's axis.
  assert.deepEqual(m.slice(0, 11).map(Number), [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1]);
});

// The Solar Field drew 3,200 bushes on 151 ha of open desert, one every 470 m2, where the desert preset's measured
// creosote stand is 959 a hectare; TexturedScatter could not draw that many until its distance LOD
// (KB-FILMS-SOLARSTILLS1, KB-SCATTER-TEXTUREDLOD1). The film takes the preset's density, every cover scatter's
// imposters cast, and the page is ready only once every scatter's LOD has drawn.
test('the Solar Field draws its open desert at the preset creosote density, with imposter shadows and a ready gate', () => {
  const source = film('the-solar-field.js'),
    page = film('film.js');
  assert.match(source, /presets\.desert\.plants\.find\(\(p\) => p\.id === 'creosote'\)\.density/);
  assert.match(source, /count = Math\.round\(\(openDesert \/ 1e4\) \* creosote\)/);
  assert.doesNotMatch(source, /n < 3200/, 'a fixed bush count is back');
  assert.doesNotMatch(source, /lod: false/, 'the cover scatters draw every copy whole again');
  assert.match(source, /shadows\.add\(scatter\); \/\/ the imposters/);
  assert.match(source, /ready: Promise\.all\(scatters\.map\(\(scatter\) => scatter\.ready\)\)/);
  assert.match(
    page,
    /if \(\+\+frames >= 5 && settled && !shown && !page\.failed\)/,
    'the page is ready before the film settles',
  );
});
