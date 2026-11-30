// Finds a check that opens a browser on a page with scripts and then navigates before waiting for that page
// (KB-FF-NAVQUIET1): scripts/support/start-settle.js cannot tell a page that is quiet from one that has started, so the
// navigation can cut off a load the page asks for later. Such a check opens on a page with no app (`openPath: BLANK`).
import { parseSync } from 'rolldown/utils';

const NAVIGATIONS = new Set(['goto', 'reload']);
/** Calls that use or wait for the page as it stands. */
const USES = new Set([
  '$eval',
  '$$eval',
  'addScriptTag',
  'click',
  'evaluate',
  'evaluateHandle',
  'getByLabel',
  'getByRole',
  'getByTestId',
  'getByText',
  'locator',
  'screenshot',
  'setContent',
  'textContent',
  'waitForEvent',
  'waitForFunction',
  'waitForLoadState',
  'waitForRequest',
  'waitForResponse',
  'waitForSelector',
  'waitForTimeout',
  'waitForURL',
]);

const children = (node) =>
  Object.values(node)
    .flat()
    .filter((value) => value && typeof value === 'object' && typeof value.type === 'string');
const isFunction = (node) =>
  /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(node?.type ?? '');

/**
 * Every `openBrowser` call of `source` whose first page action afterwards is a navigation, as
 * `{ line, openPath, action }`. `scripted(path)` says whether the page at a literal path runs scripts; a start path that
 * is not a literal counts as scripted. A call of a function declared in the same file counts as that function's own
 * first page action.
 */
export function navigateFirst(source, file, scripted) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const named = new Map(); // name -> function node
  const opens = [];
  const index = (node, owner) => {
    if (node.type === 'FunctionDeclaration' && node.id) named.set(node.id.name, node);
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && isFunction(node.init))
      named.set(node.id.name, node.init);
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'openBrowser')
      opens.push({ call: node, owner });
    const inside =
      node.type === 'FunctionDeclaration' && node.id
        ? node.id.name
        : node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && isFunction(node.init)
          ? node.id.name
          : owner;
    for (const child of children(node)) index(child, inside);
  };
  index(program, null);
  const declared = new Set(named.values());

  /** The page actions and local calls below `root` in source order, leaving declared functions until they are called. */
  const events = (root) => {
    const found = [];
    const walk = (node) => {
      if (node !== root && declared.has(node)) return;
      if (node.type === 'CallExpression') {
        const { callee } = node;
        const method = callee.type === 'MemberExpression' ? callee.property.name : null;
        if (method && (NAVIGATIONS.has(method) || USES.has(method)))
          found.push({ at: callee.property.start, action: method });
        else if (callee.type === 'Identifier' && named.has(callee.name))
          found.push({ at: callee.start, local: callee.name });
      }
      for (const child of children(node)) walk(child);
    };
    walk(root);
    return found.sort((a, b) => a.at - b.at);
  };
  const first = (list, seen) => {
    for (const event of list) {
      if (event.action) return event.action;
      if (seen.has(event.local)) continue;
      seen.add(event.local);
      const inner = first(events(named.get(event.local)), seen);
      if (inner) return inner;
    }
    return null;
  };
  /** The first page action after `node`, which sits in the function `owner` (null: the module). */
  const after = (node, owner, seen) => {
    const root = owner ? named.get(owner) : program;
    const action = first(
      events(root).filter((event) => event.at >= node.end),
      new Set(seen),
    );
    if (action || !owner || seen.has(owner)) return action;
    // The function returned the browser: its callers use it.
    const callers = [];
    const walk = (current, inside) => {
      if (current.type === 'CallExpression' && current.callee.name === owner) callers.push([current, inside]);
      const next = [...named].find(([, fn]) => fn === current)?.[0] ?? inside;
      for (const child of children(current)) walk(child, next);
    };
    walk(program, null);
    for (const [caller, inside] of callers) {
      const found = after(caller, inside, new Set(seen).add(owner));
      if (found) return found;
    }
    return null;
  };

  const literal = (node) =>
    node?.type === 'Literal' && typeof node.value === 'string'
      ? node.value
      : node?.type === 'TemplateLiteral' && node.expressions.length === 0
        ? node.quasis[0].value.cooked
        : null;
  const problems = [];
  for (const { call, owner } of opens) {
    const properties = call.arguments[0]?.type === 'ObjectExpression' ? call.arguments[0].properties : [];
    const value = (name) => properties.find((p) => p.type === 'Property' && p.key.name === name)?.value;
    const open = value('openPath') ?? value('startPath');
    if (open?.type === 'Identifier' && open.name === 'BLANK') continue;
    const path = open ? literal(open) : '/tests/modern.html';
    if (path !== null && !scripted(path.split(/[?#]/)[0])) continue;
    const action = after(call, owner, new Set());
    if (!NAVIGATIONS.has(action)) continue;
    problems.push({
      line: source.slice(0, call.start).split('\n').length,
      openPath: open ? source.slice(open.start, open.end) : '(default)',
      action,
    });
  }
  return problems;
}
