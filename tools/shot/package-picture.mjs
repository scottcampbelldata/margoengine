// Positive grammar for production scene modules. The film supplies data; each executable operation is a
// reviewed package call. No user callbacks, local decisions, computed lookup, or executable string is admitted.
const entries = new Map(
  Object.entries({
    '@margoengine/stage': { createStage: 'stage' },
    '@margoengine/gltf/pbr': { loadGLTF: 'model', applyGLTFLights: 'result', viewGLTFCamera: 'result' },
    '@margoengine/gltf/physics': { applyGLTFPhysics: 'binding', bindGLTFCollisionSurfaces: 'binding' },
    '@margoengine/animation': { Animation: 'Animation' },
    '@margoengine/physics': { Physics: 'Physics' },
  }),
);
const calls = new Map(
  Object.entries({
    'Animation.attach': 'animation',
    'Physics.load': 'result',
    'Physics.attach': 'world',
    'animation.play': 'animation',
  }),
);
const fields = new Map(Object.entries({ 'stage.engine': 'engine', 'model.root': 'root', 'binding.physics': 'world' }));
const unsafeKeys = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'colliders',
  'shape',
  'halfExtents',
  'clearance',
  'handChecked',
  'contactPassed',
  'collisionPassed',
]);

export function checkPackagePicture(program, reject, asset) {
  const symbols = new Map();
  const fail = (node) => reject(node, 'Film executable is outside the package-only picture format');
  function expression(n) {
    if (!n) return fail(program);
    switch (n.type) {
      case 'Literal':
        if (n.regex || (!['string', 'boolean', 'number'].includes(typeof n.value) && n.value !== null)) fail(n);
        return 'data';
      case 'UnaryExpression':
        if (n.operator !== '-' || n.argument.type !== 'Literal' || typeof n.argument.value !== 'number') fail(n);
        return 'data';
      case 'Identifier':
        if (!symbols.has(n.name)) fail(n);
        return symbols.get(n.name);
      case 'ArrayExpression':
        for (const item of n.elements) if (expression(item) !== 'data') fail(item ?? n);
        return 'data';
      case 'ObjectExpression':
        for (const p of n.properties) {
          if (
            p.type !== 'Property' ||
            p.computed ||
            p.method ||
            p.kind !== 'init' ||
            unsafeKeys.has(p.key.name ?? p.key.value)
          )
            fail(p);
          if (expression(p.value) !== 'data') fail(p);
        }
        return 'data';
      case 'AwaitExpression':
        return expression(n.argument);
      case 'MemberExpression': {
        if (n.computed || n.optional) fail(n);
        const type = fields.get(expression(n.object) + '.' + n.property.name);
        if (!type) fail(n);
        return type;
      }
      case 'CallExpression': {
        if (n.optional) fail(n);
        let type;
        if (n.callee.type === 'Identifier') {
          const ref = symbols.get(n.callee.name);
          if (typeof ref !== 'object') fail(n);
          type = ref.result;
          if (type === 'model') {
            const url = n.arguments[1];
            if (url?.type !== 'Literal' || typeof url.value !== 'string' || n.arguments.length !== 2) fail(n);
            asset(url.value);
          }
          if (['Animation', 'Physics'].includes(type)) fail(n);
        } else if (n.callee.type === 'MemberExpression' && !n.callee.computed && !n.callee.optional) {
          const ref = expression(n.callee.object);
          type = calls.get((ref?.result ?? ref) + '.' + n.callee.property.name);
        }
        if (!type) fail(n);
        for (const arg of n.arguments) {
          const value = expression(arg);
          if (typeof value === 'object') fail(arg); // No function references as arguments.
        }
        return type;
      }
      default:
        return fail(n);
    }
  }
  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration') {
      if (/^\.\.?\/[\w./-]+\.[cm]?js$/.test(stmt.source.value) && !stmt.specifiers.length) continue; // The source checker recursively verifies the imported module.
      const api = entries.get(stmt.source.value);
      if (!api || !stmt.specifiers.length || stmt.attributes?.length) fail(stmt);
      for (const spec of stmt.specifiers) {
        if (spec.type !== 'ImportSpecifier' || !Object.hasOwn(api, spec.imported.name)) fail(spec);
        symbols.set(spec.local.name, { result: api[spec.imported.name] });
      }
      continue;
    }
    const n = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (!n) fail(stmt);
    if (n.type === 'VariableDeclaration' && n.kind === 'const') {
      for (const decl of n.declarations) {
        if (decl.id.type !== 'Identifier') fail(decl);
        const type = expression(decl.init);
        if (typeof type === 'object') fail(decl);
        symbols.set(decl.id.name, type);
      }
    } else if (n.type === 'ExpressionStatement') {
      const e = n.expression;
      if (
        e.type === 'AssignmentExpression' &&
        e.operator === '=' &&
        e.left.type === 'MemberExpression' &&
        !e.left.computed &&
        e.left.object?.name === 'globalThis' &&
        e.left.property.name === 'showcase'
      ) {
        if (expression(e.right) !== 'stage') fail(e);
      } else expression(e);
    } else fail(n);
  }
}

/** Bind the capture and its settings to the stage exposed by the checked module. */
export function checkPackagePage(page) {
  if (page.engine !== 'showcase.engine') throw Error('Production capture requires the package stage engine');
  for (const key of ['apply', 'settings', 'aovs', 'hour', 'film', 'shutter', 'overlay', 'ground', 'sea', 'ships']) {
    if (Object.hasOwn(page, key)) throw Error('Unregistered production page hook: ' + key);
  }
}
