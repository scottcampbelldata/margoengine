// What check:wgsl (scripts/check-wgsl.mjs) compiles out of a package source file, and which failed sources it excuses.
// Node-only and side-effect free, so tests/wgsl-probe.test.js can hold it to real package sources.
import { parseAst } from 'rolldown/parseAst';

export const ENTRY = /@(vertex|fragment|compute)\b/;
export const MAX_CALLS = 32;

// Argument lists to call a function with, from its parameters: undefined when one cannot be made up.
export function argumentSets(params, text) {
  const values = params.map((p) => {
    const annotated = p.type === 'AssignmentPattern' ? p.left : p,
      t = annotated.typeAnnotation?.typeAnnotation;
    if (t?.type === 'TSBooleanKeyword') return [false, true];
    if (t?.type === 'TSNumberKeyword') return [1, 4];
    if (t?.type === 'TSUnionType' && t.types.every((u) => u.type === 'TSLiteralType'))
      return t.types.map((u) => JSON.parse(text.slice(u.literal.start, u.literal.end).replace(/^'|'$/g, '"')));
    if (p.type === 'AssignmentPattern') return [undefined];
    return undefined;
  });
  if (values.some((v) => v === undefined)) return undefined;
  let sets = [[]];
  for (const v of values) sets = sets.flatMap((s) => v.map((x) => [...s, x]));
  return sets.length <= MAX_CALLS ? sets : sets.slice(0, MAX_CALLS);
}

// What the transform appends to a module: its constants and WGSL functions, with the calls to make. Every constant is
// listed, not only those whose own text has an entry point: a module joined from fragments (header + body + tail) has
// none in its text, and the page compiles whatever string with an entry point a name holds. Reading a name runs nothing.
export function probe(code, id) {
  const ast = parseAst(code, { lang: id.endsWith('.ts') ? 'ts' : 'js' }),
    text = (n) => code.slice(n.start, n.end),
    items = [];
  const fn = (name, node) => {
    const sets = argumentSets(node.params, code);
    items.push(
      sets
        ? `[${JSON.stringify(name)}, (...a) => ${name}(...a), ${JSON.stringify(sets)}]`
        : `[${JSON.stringify(name)}, null, null]`,
    );
  };
  for (let st of ast.body) {
    if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration)
      st = st.declaration;
    if (st.type === 'VariableDeclaration' && !st.declare)
      for (const d of st.declarations) {
        if (d.id.type !== 'Identifier' || !d.init) continue;
        if (d.init.type === 'ArrowFunctionExpression' || d.init.type === 'FunctionExpression') {
          if (ENTRY.test(text(d.init))) fn(d.id.name, d.init);
        } else items.push(`[${JSON.stringify(d.id.name)}, () => ${d.id.name}]`);
      }
    else if (st.type === 'FunctionDeclaration' && st.id && ENTRY.test(text(st))) fn(st.id.name, st);
  }
  return `\nexport const __margoWgslProbe = [${items.join(',')}];\n`;
}

/**
 * True when a source that does not compile on its own is a piece of one that does: its whole text sits inside a source
 * that compiled cleanly, so every line of it was compiled there. A piece that no clean source holds stays an error.
 */
export const joinedFragment = (code, clean) => clean.some((whole) => whole !== code && whole.includes(code));
