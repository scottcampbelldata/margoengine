// WGSL compile guard for the browser checks: every shader module a page creates is compiled for diagnostics, so a WGSL
// error fails the check that drew it even when no pipeline is built from the module or the error surfaces only as a
// later validation message. Install `wgslGuard` as an init script (page.addInitScript or context.addInitScript); it
// reports through the console, which `watchWgsl` collects on the Node side across navigations:
//   [wgsl] module <hash>                      a distinct source compiled (debug level)
//   [wgsl] error <label> <line>:<col> <message> | <source line>
//   [wgsl] expected <label>                   a module labelled `expect-error:<name>` failed, as its check declared
//   [wgsl] unexpected-success <label>         a module labelled `expect-error:<name>` compiled cleanly (a failure)
// A check that compiles broken WGSL on purpose (to test how the error is reported) names that one module with the
// label `expect-error:<name>`; only its errors are excused, and the run fails if it does not fail.
// scripts/browser.js installs it in every page it opens; scripts/visual-regression.js in every view's context.
// Every module's compilation info is asked for when the module is created, and a check's own later
// `module.getCompilationInfo()` returns that answer (Chromium can leave a later request pending; see below).

/**
 * Init script: wraps GPUDevice.prototype.createShaderModule to check each distinct source's compilation info, and
 * makes each module's getCompilationInfo() return the answer asked for at its creation.
 */
export function wgslGuard(probe) {
  // Value-returning functions that do not end in a return on every path (KB-FF1b). The WGSL behavior analysis accepts
  // a function whose last statement is a `loop` left only by `return`, but Firefox's WGSL front end (naga) requires a
  // function with a return type to end in `return` (or `discard`), in an `if` with an `else` whose branches all do, in
  // a `switch` whose every clause does, or in a block that does; Chromium and the WebGL2 layer accept the rest, so it
  // only showed in Firefox (coastal.ts `root`, KB-FF1). Kept inside this function so the page gets it with the guard;
  // Node gets it as `wgslReturnGaps` below. Returns [{ name, line }]; a source it cannot follow yields no entry.
  const returnGaps = (code) => {
    const kept = [];
    for (let i = 0, depth = 0; i < code.length; i++) {
      if (!depth && code[i] === '/' && code[i + 1] === '/') {
        while (i < code.length && code[i] !== '\n') i++;
        kept.push('\n');
      } else if (code[i] === '/' && code[i + 1] === '*') {
        depth++;
        i++;
        kept.push('  ');
      } else if (depth && code[i] === '*' && code[i + 1] === '/') {
        depth--;
        i++;
        kept.push('  ');
      } else kept.push(depth && code[i] !== '\n' ? ' ' : code[i]);
    }
    const text = kept.join(''),
      tokens = [...text.matchAll(/[A-Za-z_][A-Za-z0-9_]*|->|\S/g)].map((m) => ({ t: m[0], at: m.index })),
      n = tokens.length,
      open = { '{': '}', '(': ')', '[': ']' };
    // Index of the token closing the bracket opened at i, or n when it never closes.
    const close = (i) => {
      for (let d = 0, j = i; j < n; j++) {
        if (open[tokens[j].t]) d++;
        else if (tokens[j].t === '}' || tokens[j].t === ')' || tokens[j].t === ']') if (--d === 0) return j;
      }
      return n;
    };
    // Index of the next `stop` token at bracket depth 0 from i (bracket groups skipped), or n.
    const skipTo = (i, stop, end) => {
      for (let j = i; j < end; j++) {
        if (tokens[j].t === stop) return j;
        if (open[tokens[j].t]) j = close(j);
      }
      return end;
    };
    // A statement from i: [index after it, whether it returns on every path]; null when it cannot be followed.
    const statement = (i, end) => {
      while (tokens[i]?.t === '@') i = tokens[i + 2]?.t === '(' ? close(i + 2) + 1 : i + 2;
      const t = tokens[i]?.t;
      if (t === '{') {
        const j = close(i);
        return j < end ? [j + 1, block(i + 1, j)] : null;
      }
      if (t === 'return' || t === 'discard') {
        const j = skipTo(i, ';', end);
        return j < end ? [j + 1, true] : null;
      }
      if (t === 'if') {
        const b = skipTo(i + 1, '{', end),
          j = close(b);
        if (j >= end) return null;
        const then = block(b + 1, j);
        if (tokens[j + 1]?.t !== 'else') return [j + 1, false];
        const rest = statement(j + 2, end);
        return rest && [rest[0], then && rest[1]];
      }
      if (t === 'switch') {
        const b = skipTo(i + 1, '{', end),
          j = close(b);
        if (j >= end) return null;
        let all = true;
        for (let k = b + 1; k < j; ) {
          const c = skipTo(k, '{', j),
            e = close(c);
          if (c >= j || e >= j) return null;
          all = all && block(c + 1, e);
          k = e + 1;
        }
        return [j + 1, all];
      }
      if (t === 'loop' || t === 'for' || t === 'while' || t === 'continuing') {
        const j = close(skipTo(i + 1, '{', end));
        return j < end ? [j + 1, false] : null;
      }
      const j = skipTo(i, ';', end);
      return j < end ? [j + 1, false] : null;
    };
    // Whether the statements from i to end return on every path (their last one does); null when not followed.
    const block = (i, end) => {
      let last = false;
      while (i < end) {
        const s = statement(i, end);
        if (!s || s[0] <= i) return null;
        [i, last] = s;
      }
      return last;
    };
    const gaps = [];
    for (let i = 0, depth = 0; i < n; i++) {
      const t = tokens[i].t;
      if (t === '{') depth++;
      else if (t === '}') depth--;
      if (depth || t !== 'fn' || !/^[A-Za-z_]/.test(tokens[i + 1]?.t ?? '') || tokens[i + 2]?.t !== '(') continue;
      const p = close(i + 2);
      if (tokens[p + 1]?.t !== '->') continue;
      const b = skipTo(p + 2, '{', n),
        e = close(b);
      if (e >= n) continue;
      if (block(b + 1, e) === false)
        gaps.push({ name: tokens[i + 1].t, line: text.slice(0, tokens[i].at).split('\n').length });
      i = e;
    }
    return gaps;
  };
  // `let` names bound to a constant composite and read by component, in a module that declares an `override`
  // (KB-FF-CONSTLET1). WGSL allows it, and Chromium and the WebGL2 layer build it, but Firefox 161's front end (naga)
  // fails the pipeline at creation ("Pipeline constant error ... Function [n] 'f' is invalid") once overrides are
  // applied to the stage: `let x=vec3f(0.04); x.r` fails, and so do vec2f, nested vectors, arrays read at a literal
  // index (`p[1]`), struct members, negated or scaled constants and values built from overrides; `const x=vec3f(0.04)`,
  // an inline `vec3f(0.04).r`, `let x=K` for a module const, a swizzle of two or more components (`x.rgb`), a dynamic
  // index (`p[i]`, the fullscreen-triangle shape) and any runtime value all build (measured in native Firefox 161.0,
  // 2026-11-29). So the read flagged is a single component, a member or a literal index. voxel's
  // `direct_light` wrote `let dielectricF0=vec3f(0.04)` for the shared BRDF, which reads `dielectricF0.r`, and every
  // voxel pipeline (MODE is an override) failed in Firefox. Constant here means: only number literals, type
  // constructors, the module's struct and override names and the builtins below; a bare identifier (a module const)
  // is not flagged. Returns [{ name, line }].
  const constLetReads = (code) => {
    const text = code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    if (!/\boverride\s+[A-Za-z_]/.test(text)) return [];
    const allowed = new Set([
      ...[...text.matchAll(/\boverride\s+([A-Za-z_]\w*)/g)].map((m) => m[1]),
      ...[...text.matchAll(/\bstruct\s+([A-Za-z_]\w*)/g)].map((m) => m[1]),
      ...'f32 f16 i32 u32 bool true false array vec2 vec3 vec4 abs acos asin atan atan2 ceil clamp cos cosh cross degrees determinant distance dot exp exp2 floor fract inverseSqrt length log log2 max min mix normalize pow radians reflect round saturate sign sin sinh smoothstep sqrt step tan tanh transpose trunc'.split(
        ' ',
      ),
    ]);
    const typed = /^(vec[234][fhiu]?|mat[234]x[234][fh]?|mat[234]x[234])$/,
      number = /(?<![\w.])(?:0[xX][\da-fA-F]+[iuh]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?[fhiu]?)/g,
      reads = [];
    // Module constants (outside every brace) and, per function, its own: a bare module const builds, a bare local one
    // fails, and so does anything computed or swizzled from either (KB-FF-CONSTLET4).
    const declared = [...text.matchAll(/\bconst\s+([A-Za-z_]\w*)/g)].map((c) => {
      const before = text.slice(0, c.index);
      return { name: c[1], at: c.index, local: before.split('{').length !== before.split('}').length };
    });
    for (const m of text.matchAll(/\blet\s+([A-Za-z_]\w*)\s*(?::[^=;]+)?=/g)) {
      const fn = [...text.slice(0, m.index).matchAll(/\bfn\s+[A-Za-z_]\w*/g)].at(-1)?.index ?? 0,
        locals = new Set(declared.filter((c) => c.local && c.at > fn && c.at < m.index).map((c) => c.name)),
        modules = new Set(declared.filter((c) => !c.local && !locals.has(c.name)).map((c) => c.name));
      let end = m.index + m[0].length;
      for (let depth = 0; end < text.length; end++) {
        const c = text[end];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if ((c === ';' || c === '}') && depth <= 0) break;
      }
      const init = text
          .slice(m.index + m[0].length, end)
          .replace(number, ' 0 ')
          .trim(),
        // Member accesses and swizzles name nothing of their own.
        names = init.replace(/(?<=[\w)\]])\s*\.\s*[A-Za-z_]\w*/g, '').match(/[A-Za-z_]\w*/g) ?? [];
      // A bare name (a module const) builds, and so does a zero value (`vec4f(0)`, `vec3f()`: `let l=vec4f(0)` read
      // as `l.a` builds in Firefox, while `vec3f(0,0,0)` written out fails).
      if ((/^[A-Za-z_]\w*$/.test(init) && !locals.has(init)) || !names.length) continue;
      if (/^\s*\w+(?:<\w+>)?\(\s*(?:0(?:\.0*)?[fhiu]?)?\s*\)\s*$/.test(text.slice(m.index + m[0].length, end)))
        continue;
      if (!names.every((n) => allowed.has(n) || typed.test(n) || locals.has(n) || modules.has(n))) continue;
      const next = text.slice(end).search(/\n\s*(?:@[^\n]*\s)?fn\s/),
        scope = text.slice(end, next < 0 ? text.length : end + next);
      const single = `\\.\\s*(?![xyzw]{2,4}\\b|[rgba]{2,4}\\b)[A-Za-z_]\\w*|\\[\\s*\\d+[iu]?\\s*\\]`;
      if (new RegExp(`(?<![\\w.])${m[1]}\\s*(?:${single})`).test(scope))
        reads.push({ name: m[1], line: text.slice(0, m.index).split('\n').length });
    }
    return reads;
  };
  // A `--` that is not a decrement statement (KB-FF-MINUS1): `x--12.0`, a minus before a negative literal. WGSL
  // tokenizes in context (WGSL section 3.1: the longest candidate that is a valid lookahead), so inside an expression
  // it is `x - -12.0`, and Chromium and the WebGL2 layer's front end read it so; Firefox 161's front end takes `--` as
  // the decrement token and fails the module ("expected `)`, found \"--\""). tonemap's sampled curve wrote
  // `log2(x)-${LOW}.0` with LOW = -12. A decrement (`i--;`, a for update `i--)`) is kept. Returns [{ line }].
  const minusMinus = (code) => {
    const text = code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    return [...text.matchAll(/--(?!\s*[;)])/g)].map((m) => ({ line: text.slice(0, m.index).split('\n').length }));
  };
  // A one-argument float builtin, or length or normalize, whose whole argument is built from constants and a `select`
  // with a runtime condition (KB-FF-SELECTF64): `sqrt(select(0.25,0.75,c))`, `sqrt(2.0*select(...))`, `cos(select(
  // 0.25f,0.75f,c))`. Firefox 161's front end (naga) writes that value as a 64-bit float in its HLSL, and DXC refuses
  // the 64-bit intrinsic ("DXIL intrinsic overload must be valid", `dx.op.unary.f64`), so the pipeline fails at
  // creation. Measured in native Firefox 161.0 (2026-11-29): sqrt, inverseSqrt, sin, cos, tan, asin, acos, atan,
  // sinh, cosh, tanh, exp, exp2, log, log2, floor, ceil, round, trunc, fract, length and normalize fail, typed literals
  // too; the same select bound to a `let` first, a select with a runtime value among its choices, one combined with a
  // runtime value (`sqrt(u+select(...))`, `cross(n,select(...))`) and abs, sign, pow, min, mix, dot, distance, step,
  // smoothstep and constructors all build. water's surface shader wrote `sqrt(select(0.25,0.75,(k&1u)==1u))` and every
  // pipeline with Water failed in Firefox. Returns [{ name, line }].
  const constSelectMath = (code) => {
    const text = code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
    if (!text.includes('select(')) return [];
    const close = (s, i) => {
      for (let depth = 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')' && --depth === 0) return i;
      }
      return s.length;
    };
    const split = (s) => {
      const parts = [];
      let depth = 0,
        from = 0;
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '(' || s[i] === '[') depth++;
        else if (s[i] === ')' || s[i] === ']') depth--;
        else if (s[i] === ',' && depth === 0) parts.push(s.slice(from, i)), (from = i + 1);
      }
      return [...parts, s.slice(from)];
    };
    // Each select's condition becomes 0, inner selects first: what is left is the value the builtin is given.
    const values = (s) => {
      let out = '',
        at = 0;
      for (const m of s.matchAll(/\bselect\s*\(/g)) {
        if (m.index < at) continue;
        const end = close(s, m.index + m[0].length),
          [a = '', b = ''] = split(s.slice(m.index + m[0].length, end));
        out += `${s.slice(at, m.index)}select(${values(a)},${values(b)},0)`;
        at = end + 1;
      }
      return out + s.slice(at);
    };
    const constants = new Set([
        'select',
        ...[...text.matchAll(/\bconst\s+([A-Za-z_]\w*)/g)].map((m) => m[1]),
        ...'f32 f16 abs ceil clamp cos exp exp2 floor fract inverseSqrt log log2 max min mix pow round sign sin sqrt tan trunc'.split(
          ' ',
        ),
      ]),
      typed = /^(vec[234][fh]?)$/,
      number = /(?<![\w.])(?:0[xX][\da-fA-F]+[iuh]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?[fhiu]?)/g,
      found = [];
    const math =
      /\b(sqrt|inverseSqrt|sin|cos|tan|asin|acos|atan|sinh|cosh|tanh|exp|exp2|log|log2|floor|ceil|round|trunc|fract|length|normalize)\s*\(/g;
    for (const m of text.matchAll(math)) {
      const from = m.index + m[0].length,
        arg = text.slice(from, close(text, from));
      if (!/\bselect\s*\(/.test(arg)) continue;
      const names =
        values(arg)
          .replace(number, ' 0 ')
          .match(/[A-Za-z_]\w*/g) ?? [];
      if (names.every((n) => constants.has(n) || typed.test(n)))
        found.push({ name: m[1], line: text.slice(0, m.index).split('\n').length });
    }
    return found;
  };
  if (probe === 'returnGaps') return returnGaps;
  if (probe === 'constLetReads') return constLetReads;
  if (probe === 'minusMinus') return minusMinus;
  if (probe === 'constSelectMath') return constSelectMath;
  if (typeof GPUDevice === 'undefined' || GPUDevice.prototype.createShaderModule.margoWgslGuard) return;
  const create = GPUDevice.prototype.createShaderModule,
    seen = new Set(),
    hash = (s) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
      return (h >>> 0).toString(16).padStart(8, '0') + s.length.toString(16);
    };
  const guarded = function (descriptor) {
    const module = create.call(this, descriptor),
      code = typeof descriptor?.code === 'string' ? descriptor.code : '',
      key = hash(code),
      // Asked at creation, for every module: Chromium (Edge 156 here) leaves a getCompilationInfo() asked later, once
      // the device has gone idle, pending until some other GPU request runs, and a suite that awaited one sat until
      // its lock limit (material-extension-tests.js). A module's compilation info never changes, so each later call
      // gets this answer. Engine code must ask at creation itself (tests/compilation-info-at-creation.test.js).
      compiled = module.getCompilationInfo();
    compiled.catch(() => {});
    module.getCompilationInfo = () => compiled;
    // scripts/check-wgsl.mjs compiles fragments on purpose and judges them itself.
    const label = String(descriptor?.label ?? '');
    if (!seen.has(key) && !label.startsWith('check-wgsl:')) {
      seen.add(key);
      console.debug(`[wgsl] module ${key}`);
      // Kept until settled, so a harness can wait for every report (scripts/browser.js close()); the ones still
      // waiting are named in __margoWgslPending, so a report that never arrives names its module (settleWgslReports).
      const pending = (globalThis.__margoWgslPending ??= new Map()),
        id = globalThis.__margoWgslReports?.length ?? 0;
      pending.set(id, label || key);
      const report = compiled.then((info) => {
        const lines = code.split('\n'),
          errors = info.messages.filter((m) => m.type === 'error');
        if (label.startsWith('expect-error:')) {
          console.debug(errors.length ? `[wgsl] expected ${label}` : `[wgsl] unexpected-success ${label}`);
          return;
        }
        for (const m of errors)
          console.error(
            `[wgsl] error ${descriptor.label ?? key} ${m.lineNum}:${m.linePos} ${m.message} | ${(lines[m.lineNum - 1] ?? '').trim().slice(0, 160)}`,
          );
        for (const minus of minusMinus(code))
          console.error(
            `[wgsl] error ${descriptor.label ?? key} ${minus.line}:1 '--' outside a decrement; Firefox reads it as the decrement token and fails the module, write '+' with the negated value or a space (KB-FF-MINUS1) | ${(lines[minus.line - 1] ?? '').trim().slice(0, 160)}`,
          );
        for (const read of constLetReads(code))
          console.error(
            `[wgsl] error ${descriptor.label ?? key} ${read.line}:1 let '${read.name}' holds a constant composite read by component in a module with overrides; Firefox fails the pipeline, write it as const (KB-FF-CONSTLET1) | ${(lines[read.line - 1] ?? '').trim().slice(0, 160)}`,
          );
        for (const call of constSelectMath(code))
          console.error(
            `[wgsl] error ${descriptor.label ?? key} ${call.line}:1 '${call.name}' of a select of constants with a runtime condition; Firefox writes it as a 64-bit '${call.name}' that DXC refuses, bind the select to a let first (KB-FF-SELECTF64) | ${(lines[call.line - 1] ?? '').trim().slice(0, 160)}`,
          );
        for (const gap of returnGaps(code))
          console.error(
            `[wgsl] error ${descriptor.label ?? key} ${gap.line}:1 function '${gap.name}' returns a value but does not end in a return on every path; Firefox rejects it (KB-FF1b) | ${(lines[gap.line - 1] ?? '').trim().slice(0, 160)}`,
          );
      });
      (globalThis.__margoWgslReports ??= []).push(report.catch(() => {}).finally(() => pending.delete(id)));
    }
    return module;
  };
  guarded.margoWgslGuard = true;
  GPUDevice.prototype.createShaderModule = guarded;
}

/**
 * The value-returning WGSL functions in `code` that do not end in a return on every path, as Firefox requires
 * (KB-FF1b): [{ name, line }]. The same check the guard runs on every module a browser check creates.
 * @type {(code: string) => { name: string, line: number }[]}
 */
export const wgslReturnGaps = wgslGuard('returnGaps');

/**
 * The `let` names in `code` bound to a constant composite and read by component, in a module with an `override`,
 * which Firefox fails at pipeline creation (KB-FF-CONSTLET1): [{ name, line }]. The guard runs it on every module.
 * @type {(code: string) => { name: string, line: number }[]}
 */
export const wgslConstLetReads = wgslGuard('constLetReads');

/**
 * The lines of `code` holding a `--` that is not a decrement statement, which Firefox fails to parse although WGSL
 * reads it as a minus before a negation (KB-FF-MINUS1): [{ line }]. The guard runs it on every module.
 * @type {(code: string) => { line: number }[]}
 */
export const wgslMinusMinus = wgslGuard('minusMinus');

/**
 * The calls in `code` of a float builtin whose whole argument is constants and a `select` with a runtime condition,
 * which Firefox writes as a 64-bit intrinsic that DXC refuses (KB-FF-SELECTF64): [{ name, line }]. The guard runs it
 * on every module.
 * @type {(code: string) => { name: string, line: number }[]}
 */
export const wgslConstSelectMath = wgslGuard('constSelectMath');

/** How long `settleWgslReports` waits for a page's compilation reports before it throws. */
export const WGSL_SETTLE_MS = 30_000;

/**
 * Waits for every compilation report `wgslGuard` started in `page`, so a suite reads them all before it judges. Bounded:
 * the wait was a bare `page.evaluate`, which has no time limit, so a report that never arrived (the GPU process never
 * answered `getCompilationInfo`) or a page whose main thread never answered held a suite whose every assertion passed
 * until the runner killed it ("no result after 600 s"). Past `budgetMs` it throws an error with code `SHUTDOWN_TIMEOUT`
 * naming the modules whose reports are still out, or saying that the page itself did not answer. A page that is gone
 * (closed or crashed) has no reports left to read; its loss was reported where it happened.
 * @param {{ evaluate(fn: () => unknown): Promise<unknown> }} page
 */
export async function settleWgslReports(page, { budgetMs = WGSL_SETTLE_MS } = {}) {
  let timer;
  const after = (ms) => new Promise((resolve) => (timer = setTimeout(() => resolve('late'), ms)));
  const outcome = await Promise.race([
    page
      .evaluate(() => Promise.all(globalThis.__margoWgslReports ?? []))
      .then(
        () => 'done',
        () => 'gone',
      ),
    after(budgetMs),
  ]);
  clearTimeout(timer);
  if (outcome !== 'late') return;
  // A second, short question tells a report that never came from a page that answers nothing.
  const pending = await Promise.race([
    page.evaluate(() => [...(globalThis.__margoWgslPending?.values() ?? [])]).catch(() => null),
    after(2000).then(() => null),
  ]);
  clearTimeout(timer);
  // They came after all, just late.
  if (pending?.length === 0) return;
  const error = new Error(
    pending
      ? `the compilation info of ${pending.length} shader module(s) never arrived within ${budgetMs} ms: ${pending.slice(0, 10).join(', ')}. The GPU process never answered getCompilationInfo for them; find what holds it (a pipeline compile or device request that never settled)`
      : `the page did not answer within ${budgetMs} ms while the suite waited for its WGSL compilation reports: its main thread is blocked or its renderer hung`,
  );
  error.code = 'SHUTDOWN_TIMEOUT';
  error.open = pending ? pending.map((name) => `compilation info of ${name}`) : ['page'];
  throw error;
}

/**
 * Collects a page's `[wgsl]` reports: `modules` (distinct sources compiled), `errors` (messages), `expected` (labels of
 * `expect-error:` modules that failed as declared) and `unexpected` (those that compiled cleanly, also a failure). Call
 * before the first navigation.
 */
export function watchWgsl(page) {
  const modules = new Set(),
    errors = [],
    expected = [],
    unexpected = [];
  page.on('console', (m) => {
    const text = m.text();
    if (!text.startsWith('[wgsl] ')) return;
    if (text.startsWith('[wgsl] module ')) modules.add(text.slice(14));
    else if (text.startsWith('[wgsl] error ')) errors.push(text.slice(13));
    else if (text.startsWith('[wgsl] expected ')) expected.push(text.slice(16));
    else if (text.startsWith('[wgsl] unexpected-success ')) unexpected.push(text.slice(26));
  });
  return { modules, errors, expected, unexpected };
}
