// Saves every WebGL2 program a test page draws on the compatibility layer, in Edge over ANGLE's Direct3D 11 back end,
// with the wait its first draw makes (the next synchronous call after a program's first draw waits for its link and so
// for Direct3D's compile), and ANGLE's translated HLSL of its fragment shader (WEBGL_debug_shaders), for
// d3d11-compile-seconds.py to time offline:
//
//   node packages/webgl2-compat/scripts/d3d11-compile-seconds.mjs <out folder> [check name] [--page=<path>] [--console]
//
// The page defaults to packages/voxel-pathtracer/tests/browser-check.html and the check to `traversal`; a page without
// `window.check` runs `window.run(false)`. Each program is saved as p<id>-o<outputs>.frag (GLSL) and .hlsl, ids in the
// order of first draws; waits.json holds every timed wait. Build the packages the page loads first.
import { mkdirSync, writeFileSync } from 'node:fs';
import { BLANK, openBrowser } from '../../../scripts/browser.js';

const args = process.argv.slice(2),
  flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('='))),
  [outDir, which = 'traversal'] = args.filter((a) => !a.startsWith('--'));
// A usage error sets the exit code and ends by the event loop (KB-OWN-EXIT2).
if (!outDir) {
  console.error('usage: d3d11-compile-seconds.mjs <out folder> [check name] [--page=<path>]');
  process.exitCode = 2;
} else await save();

async function save() {
  mkdirSync(outDir, { recursive: true });
  process.env.MARGO_COMPAT = '1';
  const startPath = '/' + (flags.page ?? 'packages/voxel-pathtracer/tests/browser-check.html').replace(/^\//, ''),
    ctx = await openBrowser({ channel: 'msedge', startPath, openPath: BLANK, port: 5371 }),
    { page } = ctx,
    opened = performance.now();
  // --console: every console line of the page, with the seconds since the browser opened.
  if ('console' in flags)
    page.on('console', (m) => console.log(`[${((performance.now() - opened) / 1000).toFixed(1)} s] ${m.text()}`));
  try {
    await page.context().addInitScript(() => {
      const P = WebGL2RenderingContext.prototype,
        source = new WeakMap(),
        hlsl = new WeakMap(),
        fragment = new WeakMap(),
        ids = new WeakMap(),
        drawn = new WeakSet(),
        out = { programs: [], waits: [] };
      let current = null;
      globalThis.__d3d11 = out;
      const wrap = (name, f) => {
        const original = P[name];
        P[name] = function (...a) {
          return f.call(this, original, a);
        };
        P[name].original = original;
      };
      wrap('shaderSource', function (o, a) {
        source.set(a[0], a[1]);
        return o.apply(this, a);
      });
      wrap('compileShader', function (o, a) {
        const r = o.apply(this, a),
          debug = this.getExtension('WEBGL_debug_shaders');
        if (debug) hlsl.set(a[0], debug.getTranslatedShaderSource(a[0]));
        return r;
      });
      wrap('attachShader', function (o, a) {
        const s = source.get(a[1]);
        if (s && !/gl_Position/.test(s)) fragment.set(a[0], { glsl: s, hlsl: hlsl.get(a[1]) ?? '' });
        return o.apply(this, a);
      });
      wrap('useProgram', function (o, a) {
        current = a[0];
        return o.apply(this, a);
      });
      const getError = P.getError;
      for (const d of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'])
        wrap(d, function (o, a) {
          if (!current || drawn.has(current)) return o.apply(this, a);
          drawn.add(current);
          const id = out.programs.length,
            f = fragment.get(current) ?? { glsl: '', hlsl: '' };
          ids.set(current, id);
          out.programs.push({
            id,
            outputs: (f.glsl.match(/layout\s*\(\s*location\s*=\s*\d+\s*\)\s*out/g) ?? []).length,
            glsl: f.glsl,
            hlsl: f.hlsl,
          });
          getError.call(this);
          const r = o.apply(this, a),
            t = performance.now();
          getError.call(this);
          out.waits.push({ call: 'firstDraw', ms: Math.round(performance.now() - t), program: id });
          return r;
        });
    });
    await page.goto(new URL(startPath, page.url()).href);
    await page.waitForFunction(() => globalThis.check || globalThis.run, null, { timeout: 120_000 });
    const began = performance.now(),
      result = await page.evaluate(async (w) => {
        try {
          const v = globalThis.check ? await globalThis.check[w]() : await globalThis.run(false);
          return { ok: JSON.stringify(v).slice(0, 600) };
        } catch (e) {
          return { thrown: String(e) };
        }
      }, which),
      seconds = (performance.now() - began) / 1000,
      run = await page.evaluate(() => globalThis.__d3d11);
    for (const p of run.programs) {
      writeFileSync(`${outDir}/p${p.id}-o${p.outputs}.frag`, p.glsl);
      writeFileSync(`${outDir}/p${p.id}-o${p.outputs}.hlsl`, p.hlsl);
    }
    writeFileSync(
      `${outDir}/waits.json`,
      JSON.stringify(
        {
          result,
          seconds,
          waits: run.waits,
          programs: run.programs.map(({ id, outputs, glsl }) => ({ id, outputs, chars: glsl.length })),
        },
        null,
        1,
      ),
    );
    console.log(JSON.stringify(result).slice(0, 300));
    console.log(
      `the check took ${seconds.toFixed(1)} s; first draws waited ${(run.waits.reduce((n, w) => n + w.ms, 0) / 1000).toFixed(1)} s in all`,
    );
    for (const w of run.waits) if (w.ms > 20) console.log(`p${w.program} first draw waited ${w.ms} ms`);
    if (result.thrown) process.exitCode = 1;
  } finally {
    await ctx.close();
  }
}
