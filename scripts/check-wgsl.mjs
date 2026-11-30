// WGSL compile gate (`npm run check:wgsl`, part of check:merge; real GPU): compiles, on the
// browser's WebGPU, every WGSL source the packages hold, including the ones no view or test draws. Each package source
// file (packages/*/src, packages/shared) with an entry point (@vertex, @fragment, @compute) is parsed; its top-level
// constants and its top-level functions whose body has an entry point are exposed to the page by a dev-server transform
// (scripts/support/wgsl-probe.mjs). Constants that hold a string with an entry point, joined ones included, are compiled
// as they are; functions are called with every combination of their flag parameters (booleans
// both ways, string or number literal unions each value, plain numbers 1 and 4, defaults as declared), so feature
// flags are covered on and off; functions taking other arguments (source text to rewrite, option objects) are
// skipped and counted, those shaders are compiled when the visual check, check:views and the package tests create
// them (scripts/support/wgsl-guard.js checks every module any browser check creates).
// A source that fails with only unresolved names, or stops at its very end mid-declaration (a function head without
// its body), is a fragment meant to be joined to others (counted, not failed), and so is one whose whole text is part
// of a source that compiled cleanly (the tail of a joined module); any other error (syntax, types, a parse
// error inside the text) fails the gate with the file, the export and the source line. Its modules are labelled
// `check-wgsl:` so the page's own guard (scripts/support/wgsl-guard.js) leaves the fragments to this classification.
//   node scripts/run-with-timeout.mjs -- npm run check:wgsl
// --packages=dof,post limits it to those package directories (check:merge passes the affected ones; shared WGSL is
// compiled only by the full run).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { openBrowser } from './browser.js';
import { wgslConstLetReads, wgslConstSelectMath, wgslMinusMinus, wgslReturnGaps } from './support/wgsl-guard.js';
import { ENTRY, joinedFragment, probe } from './support/wgsl-probe.mjs';

const root = resolve(import.meta.dirname, '..');

// Source files that hold an entry point, skipping worker entries (they run on import).
function sources() {
  const out = [],
    walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|js)$/.test(name) && !name.endsWith('.d.ts') && !/worker/i.test(name)) out.push(p);
      }
    };
  for (const pkg of readdirSync(join(root, 'packages'))) {
    const src = join(root, 'packages', pkg, pkg === 'shared' ? '' : 'src');
    if (statSync(join(root, 'packages', pkg)).isDirectory() && statSync(src, { throwIfNoEntry: false })) walk(src);
  }
  return out.filter((p) => ENTRY.test(readFileSync(p, 'utf8')) && !p.includes(`${join('shared', 'node_modules')}`));
}

const only = process.argv
    .find((a) => a.startsWith('--packages='))
    ?.slice(11)
    .split(',')
    .filter(Boolean),
  files = sources().filter((f) => !only || only.some((dir) => f.startsWith(join(root, 'packages', dir) + sep))),
  wanted = new Set(files.map((f) => resolve(f).replaceAll('\\', '/'))),
  plugin = {
    name: 'margo-wgsl-probe',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0].replaceAll('\\', '/');
      return wanted.has(file) ? { code: code + probe(code, file), map: null } : undefined;
    },
  };

// Nothing to compile ends by the event loop, as every run does: process.exit can hold the exit for ever (KB-OWN-EXIT2).
if (only && !files.length) console.log(`check:wgsl: no WGSL entry points in ${only.join(', ')}; nothing to compile`);
else await compileAll();

async function compileAll() {
  const started = performance.now();
  let browser;
  try {
    browser = await openBrowser({ startPath: '/tests/wgsl-check.html', port: 5317, plugins: [plugin] });
    const paths = files.map((f) => `/${relative(root, f).replaceAll('\\', '/')}`),
      report = await browser.page.evaluate(async (list) => {
        if (!navigator.gpu)
          throw new Error(
            'navigator.gpu is missing in this browser; try MARGO_BROWSER=chrome, or MARGO_SOFTWARE_GPU=1 on a machine without a GPU',
          );
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }),
          device = await adapter.requestDevice({ requiredFeatures: [...adapter.features] }),
          seen = new Map(),
          out = {
            files: list.length,
            constants: 0,
            variants: 0,
            skipped: [],
            threw: [],
            fragments: 0,
            errors: [],
            sources: [],
            failed: [],
          },
          UNRESOLVED = /unresolved (value|type|call target|function|identifier|attribute)|undeclared/i;
        const isShader = (code) => typeof code === 'string' && /@(vertex|fragment|compute)\b/.test(code);
        const compile = async (code, where) => {
          if (!isShader(code)) return;
          if (seen.has(code)) return;
          seen.set(code, where);
          const source = [where, code, false];
          out.sources.push(source);
          const info = await device.createShaderModule({ code, label: `check-wgsl:${where}` }).getCompilationInfo(),
            errors = info.messages.filter((m) => m.type === 'error'),
            end = code.trimEnd().length;
          source[2] = !errors.length;
          if (!errors.length) return;
          if (errors.every((m) => UNRESOLVED.test(m.message) || m.offset >= end)) {
            out.fragments++;
            return;
          }
          const lines = code.split('\n');
          out.failed.push([
            code,
            errors.map(
              (m) =>
                `${where} ${m.lineNum}:${m.linePos} ${m.message} | ${(lines[m.lineNum - 1] ?? '').trim().slice(0, 160)}`,
            ),
          ]);
        };
        for (const path of list) {
          let module;
          try {
            module = await import(path);
          } catch (error) {
            out.errors.push(`${path}: import failed: ${String(error.message ?? error).split('\n')[0]}`);
            continue;
          }
          for (const [name, get, sets] of module.__margoWgslProbe ?? []) {
            const where = `${path} ${name}`;
            if (!get) {
              out.skipped.push(where);
              continue;
            }
            if (!sets) {
              const code = get();
              if (isShader(code)) out.constants++;
              await compile(code, where);
              continue;
            }
            for (const args of sets) {
              let code;
              try {
                code = get(...args.map((a) => (a === null ? undefined : a)));
              } catch (error) {
                out.threw.push(`${where}(${args.join(', ')}): ${String(error.message ?? error).split('\n')[0]}`);
                continue;
              }
              out.variants++;
              await compile(code, `${where}(${args.join(', ')})`);
            }
          }
        }
        out.modules = seen.size;
        device.destroy();
        return out;
      }, paths);
    // Judged once every source is compiled: a piece of a module is excused by the module that holds it.
    const clean = report.sources.filter((s) => s[2]).map((s) => s[1]);
    for (const [code, errors] of report.failed)
      if (joinedFragment(code, clean)) report.fragments++;
      else report.errors.push(...errors);
    // Every source a builder returned, fragments included, must end each value-returning function in a return on every
    // path: Firefox rejects the rest although this browser compiles them (KB-FF1b, scripts/support/wgsl-returns.mjs).
    for (const [where, code] of report.sources) {
      const lines = code.split('\n');
      for (const minus of wgslMinusMinus(code))
        report.errors.push(
          `${where} ${minus.line}:1 '--' outside a decrement (Firefox fails to parse it, KB-FF-MINUS1) | ${(lines[minus.line - 1] ?? '').trim().slice(0, 160)}`,
        );
      for (const read of wgslConstLetReads(code))
        report.errors.push(
          `${where} ${read.line}:1 let '${read.name}' holds a constant composite read by component in a module with overrides (Firefox fails the pipeline, KB-FF-CONSTLET1) | ${(lines[read.line - 1] ?? '').trim().slice(0, 160)}`,
        );
      for (const call of wgslConstSelectMath(code))
        report.errors.push(
          `${where} ${call.line}:1 '${call.name}' of a select of constants with a runtime condition (Firefox writes a 64-bit intrinsic DXC refuses, KB-FF-SELECTF64) | ${(lines[call.line - 1] ?? '').trim().slice(0, 160)}`,
        );
      for (const gap of wgslReturnGaps(code))
        report.errors.push(
          `${where} ${gap.line}:1 function '${gap.name}' returns a value but does not end in a return on every path (Firefox rejects it) | ${(lines[gap.line - 1] ?? '').trim().slice(0, 160)}`,
        );
    }
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `check:wgsl: ${report.files} files, ${report.constants} constants and ${report.variants} builder variants: ${report.modules} distinct sources compiled (${report.fragments} fragments joined elsewhere), ${report.skipped.length} builders skipped (arguments not flags), ${report.threw.length} calls threw, in ${seconds} s`,
    );
    for (const t of report.threw) console.log(`  threw: ${t}`);
    if (process.argv.includes('--verbose')) for (const s of report.skipped) console.log(`  skipped: ${s}`);
    if (report.errors.length) {
      for (const e of report.errors) console.error(`  WGSL error: ${e}`);
      throw new Error(`check:wgsl: ${report.errors.length} WGSL errors`);
    }
  } finally {
    await browser?.close();
  }
}
