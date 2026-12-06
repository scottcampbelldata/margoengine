// The film clock's data flow (G-b, docs/vehicle-library.md): which transform writes and camera poses in a film module
// take a value derived from the film clock, followed through local functions, closures, imports and re-exports inside
// the repository's examples. The line scan of check-film-keyframes.mjs sees `door.setRotation(Math.sin(t))` but not
// `const swing = (k) => 0.4 * Math.sin(k); door.setRotation(swing(time))`, which hides the clock behind a helper.
//
// Method: a forward taint analysis on the ESTree of each module (rolldown's `parseAst`, the parser the build uses).
// - Sources: an identifier named like a clock (`t`, `time`, `seconds`, `elapsed`, `clock`, `phase`, `*Time`,
//   `*Seconds`), or a property read with such a name (`frame.time`, `camera.vesselTime`).
// - Propagation: a declaration, assignment or return of a tainted expression taints its target (an assignment into
//   `a.b[i]` taints `a`); a call of an unresolved function returns tainted when an argument or its receiver is.
// - Interprocedural: a call of a function the analysis can resolve (a declaration or a const function in scope, an
//   import, a namespace import member, a re-export chain, `export *`) analyses the callee with the tainted argument
//   positions as its tainted parameters (a summary per callee and taint pattern, the functional approach of Sharir and
//   Pnueli 1981; Reps, Horwitz and Sagiv 1995 for the same idea as graph reachability). The callee's return taint
//   flows back and a sink it reaches only because of that context is reported at the call site.
// - Closures: a nested function is analysed where it is defined, with the tainted names of its enclosing scopes.
// - Sinks: a write to `position`, `rotation`, `scale`, `quaternion`, `translation` or `matrix` (any depth below it,
//   `a.position.x = v`, `a.rotation[0] += v`), and a call of a transform or camera-pose setter (`setPosition`,
//   `setRotation`, `setScale`, `setTRS`, `setTransform`, `setMatrix`, `setTranslation`, `lookAt`, ..., or `.set`,
//   `.copy`, `.lerp`, `.fromArray` on a transform member) with a tainted argument.
// A clock read for sound, fading, opacity or a decision that writes no transform reaches no sink and is not reported.
// Not followed (documented limits): control dependence (a transform written under `if (time > 3)` with a constant),
// aliasing through objects stored and read later, dynamic property names, calls through `this`.
// Fail closed: a file that cannot be parsed is an error, never a pass. Taint analysis background: Denning 1976 and
// Denning and Denning 1977 (information flow by certification), Schwartz, Avgerinos and Brumley 2010 (dynamic taint
// analysis, sources, propagation and sinks as defined here), Arzt et al. 2014 (FlowDroid: summary-based static taint
// with context and field handling).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseAst } from 'rolldown/parseAst';

const CLOCK = /^(?:t|tt|ts|time|elapsed|seconds|clock|phase|\w+Time|\w+Seconds)$/;
const TRANSFORM = new Set(['position', 'rotation', 'scale', 'quaternion', 'translation', 'matrix']);
const SETTERS = new Set([
  'setPosition', 'setRotation', 'setScale', 'setTRS', 'setTransform', 'setMatrix', 'setLocalTransform', 'setEuler',
  'setPose', 'setAngle', 'setOpening', 'setOpen', 'setTranslation', 'setQuaternion', 'lookAt', 'setLookAt', 'setView',
  'setCamera', 'setEye', 'setTarget',
]);
const MEMBER_SETTERS = new Set(['set', 'copy', 'lerp', 'fromArray']);
const SKIP = new Set(['type', 'start', 'end', 'loc', 'range']);
const isFn = (n) => n && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression');
const kids = (node) => {
  const out = [];
  for (const k of Object.keys(node)) {
    if (SKIP.has(k)) continue;
    const v = node[k];
    if (Array.isArray(v)) for (const c of v) { if (c && typeof c.type === 'string') out.push(c); }
    else if (v && typeof v.type === 'string') out.push(v);
  }
  return out;
};
const names = (pattern, into = []) => {
  if (!pattern) return into;
  if (pattern.type === 'Identifier') into.push(pattern.name);
  else for (const c of kids(pattern)) names(c, into);
  return into;
};
const propName = (m) => (!m.computed && m.property.type === 'Identifier' ? m.property.name : null);
/** The identifier a member chain starts from (`a` in `a.b[i].c`), or null. */
const rootOf = (n) => { while (n && n.type === 'MemberExpression') n = n.object; return n?.type === 'Identifier' ? n.name : null; };
const transformChain = (m) => {
  for (let n = m; n && n.type === 'MemberExpression'; n = n.object) if (TRANSFORM.has(propName(n))) return true;
  return false;
};

/** Parses every module the analysis reaches and answers lookups. Throws on a file that cannot be parsed. */
export class FilmProject {
  constructor(base, allowed = (file) => file.startsWith(join(base, 'examples'))) {
    this.base = base, this.allowed = allowed, this.modules = new Map();
  }
  module(file) {
    file = resolve(file);
    if (this.modules.has(file)) return this.modules.get(file);
    const text = readFileSync(file, 'utf8');
    let ast;
    try { ast = parseAst(text, { lang: /\.ts$/.test(file) ? 'ts' : 'js', sourceType: 'module' }, file); }
    catch (error) { throw new Error(`${file} cannot be parsed: ${error?.message ?? error}`); }
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    const mod = { file, ast, topFns: new Map(), imports: new Map(), exportMap: new Map(), exportAll: [], memo: new Map(),
      line: (offset) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; } return lo + 1; } };
    this.modules.set(file, mod);
    const reg = (name, node) => { if (isFn(node)) mod.topFns.set(name, node); };
    const spec = (source) => {
      if (!/^\./.test(source)) return null;
      const p = resolve(dirname(file), source);
      for (const c of [p, `${p}.js`, `${p}.ts`, join(p, 'index.js')]) if (existsSync(c) && statSync(c).isFile() && this.allowed(c)) return c;
      return null;
    };
    const declare = (d) => {
      if (d?.type === 'FunctionDeclaration' && d.id) reg(d.id.name, d);
      if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier') reg(v.id.name, v.init);
    };
    for (const s of ast.body) {
      if (s.type === 'ImportDeclaration') {
        const from = spec(s.source.value);
        for (const sp of s.specifiers)
          mod.imports.set(sp.local.name, { from, name: sp.type === 'ImportSpecifier' ? (sp.imported.name ?? sp.imported.value) : sp.type === 'ImportDefaultSpecifier' ? 'default' : '*' });
      } else if (s.type === 'ExportNamedDeclaration') {
        declare(s.declaration);
        if (s.declaration?.type === 'FunctionDeclaration') mod.exportMap.set(s.declaration.id.name, { local: s.declaration.id.name });
        if (s.declaration?.type === 'VariableDeclaration') for (const v of s.declaration.declarations) for (const n of names(v.id)) mod.exportMap.set(n, { local: n });
        const from = s.source ? spec(s.source.value) : null;
        for (const sp of s.specifiers ?? []) {
          const out = sp.exported.name ?? sp.exported.value, inn = sp.local.name ?? sp.local.value;
          mod.exportMap.set(out, s.source ? { from, name: inn } : { local: inn });
        }
      } else if (s.type === 'ExportAllDeclaration') mod.exportAll.push(spec(s.source.value));
      else if (s.type === 'ExportDefaultDeclaration') {
        if (isFn(s.declaration)) { mod.topFns.set('default', s.declaration); if (s.declaration.id) mod.topFns.set(s.declaration.id.name, s.declaration); }
        else if (s.declaration?.type === 'Identifier') mod.exportMap.set('default', { local: s.declaration.name });
      } else declare(s);
    }
    return mod;
  }
  /** The function exported as `name` by `file`, following re-exports, or null. */
  resolveExport(file, name, seen = new Set()) {
    if (!file || seen.has(`${file}#${name}`)) return null;
    seen.add(`${file}#${name}`);
    const mod = this.module(file), e = mod.exportMap.get(name);
    if (e?.local !== undefined) return this.localOrImport(mod, e.local, seen);
    if (e) return this.resolveExport(e.from, e.name, seen);
    if (name !== 'default') for (const from of mod.exportAll) { const r = this.resolveExport(from, name, seen); if (r) return r; }
    return mod.topFns.has(name) && name === 'default' ? { node: mod.topFns.get(name), mod } : null;
  }
  localOrImport(mod, local, seen = new Set()) {
    if (mod.topFns.has(local)) return { node: mod.topFns.get(local), mod };
    const imp = mod.imports.get(local);
    return imp?.from && imp.name !== '*' ? this.resolveExport(imp.from, imp.name, seen) : null;
  }
}

/**
 * Transform writes and camera poses that take a value derived from the film clock, per file of `files`:
 * `Map<file, number[]>` of lines (in the file where the chain starts: a sink reached only through a helper is
 * reported at the call site). Throws when a file cannot be read or parsed.
 */
export function clockFlowHits(base, files) {
  const project = new FilmProject(base), result = new Map();
  for (const rel of files) {
    const file = resolve(base, rel), mod = project.module(file), hits = new Set();
    const own = analyseModule(project, mod);
    for (const line of own) hits.add(line);
    if (hits.size) result.set(rel, [...hits].sort((a, b) => a - b));
  }
  return result;
}

function analyseModule(project, mod) {
  const lines = new Set();
  const sinkKey = (m, node) => `${m.file}:${node.start}`;
  // Analyses `body` (a Program or a function) with `env` and the function scope `fns`; returns `{ ret, sinks }` where
  // `sinks` maps a sink key to its line in `home` (the module being reported).
  function run(m, root, env, scope, ctx) {
    let ret = false;
    const sinks = new Map();
    const home = ctx.home;
    const report = (node, atCall) => {
      const key = `${sinkKey(m, node)}`;
      if (atCall === undefined) sinks.set(key, home === m ? m.line(node.start) : null);
      else sinks.set(key, atCall);
    };
    const lookup = (name, sc) => { for (let s = sc; s; s = s.parent) if (s.fns.has(name)) return { node: s.fns.get(name), mod: m }; return project.localOrImport(m, name); };
    const resolveCallee = (callee, sc) => {
      if (callee.type === 'Identifier') return lookup(callee.name, sc);
      if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && !callee.computed) {
        const imp = m.imports.get(callee.object.name);
        if (imp?.from && imp.name === '*') return project.resolveExport(imp.from, callee.property.name);
      }
      return null;
    };
    const tainted = (n, e, sc) => {
      if (!n) return false;
      switch (n.type) {
        case 'Identifier': return e.has(n.name) || CLOCK.test(n.name);
        case 'MemberExpression': return tainted(n.object, e, sc) || (n.computed ? tainted(n.property, e, sc) : CLOCK.test(propName(n) ?? ''));
        case 'CallExpression': case 'NewExpression': return call(n, e, sc);
        case 'FunctionExpression': case 'ArrowFunctionExpression': case 'FunctionDeclaration': fnInline(n, e, sc); return false;
        case 'Property': return n.computed ? tainted(n.key, e, sc) || tainted(n.value, e, sc) : tainted(n.value, e, sc);
        case 'ObjectExpression': case 'ArrayExpression': case 'TemplateLiteral': case 'BinaryExpression': case 'LogicalExpression': case 'ConditionalExpression':
        case 'UnaryExpression': case 'SpreadElement': case 'ChainExpression': case 'ParenthesizedExpression': case 'AwaitExpression': case 'TSAsExpression': case 'TSNonNullExpression':
        case 'SequenceExpression': case 'TaggedTemplateExpression': case 'UpdateExpression':
          return kids(n).some((c) => tainted(c, e, sc));
        case 'AssignmentExpression': { assign(n, e, sc); return tainted(n.right, e, sc); }
        default: return false;
      }
    };
    const call = (n, e, sc) => {
      const callee = n.callee, args = n.arguments ?? [];
      const argT = args.map((a) => tainted(a, e, sc));
      const recvT = callee.type === 'MemberExpression' ? tainted(callee.object, e, sc) : false;
      if (callee.type === 'MemberExpression') {
        const name = propName(callee);
        if (name && argT.some(Boolean) && (SETTERS.has(name) || (MEMBER_SETTERS.has(name) && callee.object.type === 'MemberExpression' && transformChain(callee.object)))) report(n);
      }
      if (callee.type !== 'Identifier' && callee.type !== 'MemberExpression') tainted(callee, e, sc);
      const target = resolveCallee(callee, sc);
      if (!target) return argT.some(Boolean) || recvT;
      const idx = argT.flatMap((t, i) => (t ? [i] : []));
      const base0 = summary(target, new Set(), ctx);
      if (!idx.length) return base0.ret;
      const withCtx = summary(target, new Set(idx), ctx);
      for (const key of withCtx.sinks.keys()) if (!base0.sinks.has(key)) report(n, m.line(n.start));
      return withCtx.ret;
    };
    const sinkWrite = (left) => left.type === 'MemberExpression' && transformChain(left);
    const assign = (n, e, sc) => {
      const r = tainted(n.right, e, sc);
      if (r) {
        if (sinkWrite(n.left)) report(n);
        const root = rootOf(n.left);
        if (root) e.add(root);
        else if (n.left.type !== 'MemberExpression') for (const nm of names(n.left)) e.add(nm);
      }
    };
    const fnInline = (f, e, sc) => {
      const inner = new Set(e), s2 = { fns: new Map(), parent: sc };
      for (const p of f.params) for (const nm of names(p)) inner.delete(nm);
      const res = run(m, f.body, inner, s2, ctx);
      for (const [k, v] of res.sinks) sinks.set(k, v);
      return res;
    };
    const hoist = (stmts, sc) => {
      for (const s of stmts) {
        const d = s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration' ? s.declaration : s;
        if (d?.type === 'FunctionDeclaration' && d.id) sc.fns.set(d.id.name, d);
        if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier' && isFn(v.init)) sc.fns.set(v.id.name, v.init);
      }
    };
    const stmt = (s, e, sc) => {
      if (!s) return;
      switch (s.type) {
        case 'FunctionDeclaration': fnInline(s, e, sc); return;
        case 'VariableDeclaration':
          for (const d of s.declarations) {
            if (isFn(d.init)) { fnInline(d.init, e, sc); continue; }
            if (d.init && tainted(d.init, e, sc)) for (const nm of names(d.id)) e.add(nm);
          }
          return;
        case 'ReturnStatement': if (tainted(s.argument, e, sc)) ret = true; return;
        case 'ExpressionStatement': tainted(s.expression, e, sc); return;
        case 'ExportNamedDeclaration': case 'ExportDefaultDeclaration':
          if (s.declaration) { if (isFn(s.declaration)) fnInline(s.declaration, e, sc); else if (s.declaration.type?.endsWith('Declaration')) stmt(s.declaration, e, sc); else tainted(s.declaration, e, sc); }
          return;
        case 'ClassDeclaration': case 'ClassExpression': for (const c of kids(s)) stmt(c, e, sc); return;
        case 'ForOfStatement': case 'ForInStatement':
          if (tainted(s.right, e, sc)) for (const nm of names(s.left.type === 'VariableDeclaration' ? s.left.declarations[0].id : s.left)) e.add(nm);
          stmt(s.body, e, sc); return;
        default:
          if (isFn(s)) { fnInline(s, e, sc); return; }
          if (s.type.endsWith('Statement') || s.type === 'BlockStatement' || s.type === 'StaticBlock' || s.type === 'SwitchCase' || s.type === 'CatchClause' || s.type === 'ClassBody' || s.type === 'MethodDefinition' || s.type === 'PropertyDefinition' || s.type.startsWith('Program')) {
            for (const c of kids(s)) stmt(c, e, sc);
            return;
          }
          tainted(s, e, sc);
      }
    };
    const body = root.type === 'Program' ? root.body : root.type === 'BlockStatement' ? root.body : null;
    const sc = { fns: new Map(), parent: scope };
    if (body) hoist(body, sc);
    for (let pass = 0; pass < 2; pass++) {
      if (body) for (const s of body) stmt(s, env, sc);
      else if (root) { if (tainted(root, env, sc)) ret = true; } // an arrow function's expression body
      if (pass === 0 && !body && root) break;
    }
    return { ret, sinks };
  }
  function summary(target, taintedIdx, ctx) {
    const { node, mod: m } = target, key = [...taintedIdx].sort().join(',');
    const memo = m.memo.get(node) ?? m.memo.set(node, new Map()).get(node);
    if (memo.has(key)) return memo.get(key) ?? { ret: false, sinks: new Map() };
    memo.set(key, null); // recursion: assume nothing until the real answer lands
    const env = new Set();
    node.params.forEach((p, i) => { if (taintedIdx.has(i)) for (const nm of names(p)) env.add(nm); });
    const res = run(m, node.body, env, { fns: new Map(), parent: null }, { home: ctx.home });
    memo.set(key, res);
    return res;
  }
  const res = run(mod, mod.ast, new Set(), null, { home: mod });
  for (const line of res.sinks.values()) if (line !== null) lines.add(line);
  return lines;
}
