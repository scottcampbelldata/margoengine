// Positive grammar for production scene modules. The film supplies data; each executable operation is a
// reviewed package call. No user callbacks, local decisions, computed lookup, or executable string is admitted.
const entries = new Map(
  Object.entries({
    '@margoengine/stage': { createStage: 'stage' },
    '@margoengine/gltf/pbr': { loadGLTF: 'model', applyGLTFLights: 'result', viewGLTFCamera: 'result' },
    '@margoengine/gltf/pbr-instancing': { instancing: 'instancing decoder' },
    '@margoengine/gltf/physics': { applyGLTFPhysics: 'binding', bindGLTFCollisionSurfaces: 'binding' },
    '@margoengine/animation': { Animation: 'Animation' },
    '@margoengine/physics': { Physics: 'Physics' },
    '@margoengine/stage/sky': { addSky: 'addSky' },
    '@margoengine/stage/lights': { addLights: 'addLights' },
    '@margoengine/sky': { Sky: 'Sky' },
    '@margoengine/post/bloom': { Bloom: 'Bloom' },
    '@margoengine/post/fxaa': { FXAA: 'FXAA' },
    '@margoengine/tonemap': { Tonemap: 'Tonemap' },
    '@margoengine/water/production': { addProductionWater: 'addProductionWater' },
  }),
);
// These calls add lighting or render passes. Their returns do not grant access to any additional methods.
const renderCalls = new Map([
  ['addSky', [['stage'], 'data']],
  ['addLights', [['stage', 'data'], 'data']],
  ['Sky.attach', [['engine'], 'data']],
  ['Bloom.attach', [['engine'], 'data']],
  ['FXAA.attach', [['engine']]],
  ['Tonemap.attach', [['engine'], 'tonemap settings']],
]);
const tonemapSettings = new Set([
  'curve', 'exposure', 'contrast', 'whitePoint', 'toe', 'shoulder', 'temperature', 'tint',
  'vignette', 'vignetteRadius', 'vignetteSoftness', 'vignetteColor', 'vignetteCenter',
  'vignetteRoundness', 'vignetteBlend', 'grain', 'dither', 'chromaticAberration', 'autoExposure',
]);
const waterSettings = new Set([
  'size', 'height', 'segments', 'waves', 'wind', 'color', 'foamDistance', 'contactFoam',
  'refractionEdgeFade', 'whitecaps', 'streaks', 'chop', 'horizon', 'far', 'screenSpaceReflection',
]);
const methodOwners = new Set(['Animation', 'Physics', 'Sky', 'Bloom', 'FXAA', 'Tonemap', 'instancing decoder']);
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
  function onlyProperty(node, name) {
    const property = node?.type === 'ObjectExpression' && node.properties.length === 1 && node.properties[0];
    if (property?.type !== 'Property' || property.computed || property.method || property.kind !== 'init' ||
        (property.key.name ?? property.key.value) !== name) fail(node ?? program);
    return property.value;
  }
  function checkSettings(node, keys) {
    if (node && (expression(node) !== 'data' || node.type !== 'ObjectExpression' ||
        node.properties.some((property) => !keys.has(property.key.name ?? property.key.value))))
      fail(node);
  }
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
        let renderCall;
        let args = n.arguments;
        if (n.callee.type === 'Identifier') {
          const ref = symbols.get(n.callee.name);
          if (typeof ref !== 'object') fail(n);
          type = ref.result;
          renderCall = renderCalls.get(type);
          if (type === 'addProductionWater') {
            if (args.length < 2 || args.length > 4 || expression(args[0]) !== 'engine' || expression(args[1]) !== 'model' ||
                (args.length === 4 && expression(args[3]) !== 'sky'))
              fail(n);
            checkSettings(args[2], waterSettings);
            return 'result';
          }
          if (type === 'model') {
            const url = n.arguments[1];
            if (url?.type !== 'Literal' || typeof url.value !== 'string' || n.arguments.length > 3) fail(n);
            const options = n.arguments[2];
            if (options) {
              const decoder = onlyProperty(onlyProperty(options, 'decoders'), 'instancing');
              if (decoder.type !== 'Identifier' || symbols.get(decoder.name)?.result !== 'instancing decoder') fail(decoder);
              args = args.slice(0, 2);
            }
            asset(url.value, options !== undefined);
          }
          if (methodOwners.has(type)) fail(n);
        } else if (n.callee.type === 'MemberExpression' && !n.callee.computed && !n.callee.optional) {
          const ref = expression(n.callee.object);
          const name = (ref?.result ?? ref) + '.' + n.callee.property.name;
          type = calls.get(name);
          renderCall = renderCalls.get(name);
        }
        if (renderCall) {
          const [required, optional] = renderCall;
          const types = n.arguments.map(expression);
          if (types.length < required.length || types.length > required.length + Number(!!optional) ||
              required.some((expected, i) => types[i] !== expected))
            fail(n);
          if (types.length > required.length) {
            const options = n.arguments[required.length];
            if (types[required.length] !== 'data') fail(options);
            if (optional === 'tonemap settings') checkSettings(options, tonemapSettings);
          }
          return renderCall === renderCalls.get('Sky.attach') ? 'sky' : 'result';
        }
        if (!type) fail(n);
        for (const arg of args) {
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
