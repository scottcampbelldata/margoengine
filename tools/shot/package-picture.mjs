// Film-local contact work is refused here (AGENTS.md "Physical contact in every film", Scott 2026-12-02, and his
// 2026-12-05 ruling: collision never goes in a film, so the next film does not rewrite it). The engine owns solvers,
// contact decisions, joint limits and support checks; a film names the action and the surfaces
// (`applyGLTFPhysics`, `bindGLTFCollisionSurfaces`). Ordinary film code and local modules are fine. There is no
// exemption flag: a "very good reason" is Scott's call, made by moving the code into its owning package.
const physicsEntries =
  /^@margoengine\/(?:physics\/(?:[\w-]*kernel[\w/-]*|joints|character)|gltf\/physics-(?:shapes|joints))$/;
// Collider construction, geometric queries and joint construction on a physics world or kernel.
const bannedCalls = new Set([
  'addBody',
  'addCollider',
  'addFreeCollider',
  'addCompound',
  'addHull',
  'addTrimesh',
  'addHeightfield',
  'addVoxels',
  'addJoint',
  'addMultibody',
  'addJointTree',
  'addCoupling',
  'raycast',
  'raycastAll',
  'raycastCollider',
  'shapeCast',
  'shapeCastAll',
  'shapeCastNonlinear',
  'shapeCastTurning',
  'castCollider',
  'castColliderOnto',
  'castShapeAtCollider',
  'projectPoint',
  'projectPointAll',
  'projectPointOnCollider',
  'intersectPoint',
  'intersectShape',
  'intersectAabb',
  'intersectionPair',
  'intersectionPairsWith',
]);
// The kernel's contact list is a method; a plain `contacts` property of a film's own data is not a query.
const bannedMethods = new Set([...bannedCalls, 'contacts']);
// Names of film-written contact decisions and manual pass flags, as keys, declarations or assignments.
const decisions = new Set([
  'clearance',
  'acceptPose',
  'validateContact',
  'supportCheck',
  'contactCheck',
  'penetrationTest',
]);
const manualFlags = new Set([
  'handChecked',
  'manuallyVerified',
  'contactPassed',
  'collisionPassed',
  'skipCollision',
  'skipContacts',
]);
const physicalShapes = new Set([
  'box',
  'sphere',
  'capsule',
  'trimesh',
  'convexHull',
  'compound',
  'heightfield',
  'cylinder',
  'ball',
  'cuboid',
  'halfspace',
]);
// Reviewed binding entries only; building colliders from their parts bypasses the model-owned boundaries.
const bypassImports = new Set(['shapeCollider', 'jointOptions', 'filterMasks']);
const colliderParts = new Set([
  'halfExtents',
  'radius',
  'halfHeight',
  'vertices',
  'indices',
  'mass',
  'friction',
  'restitution',
  'sensor',
  'isSensor',
  'collisionGroups',
]);
const escapes = new Set(['constructor', 'prototype', '__proto__']);
const functionLike = new Set(['FunctionExpression', 'ArrowFunctionExpression']);
const name = (n) => n?.name ?? n?.value;
// The engine's internal modules (packages/shared, a package's src or dist by path) and its global registries
// (`Symbol.for('margoengine.<name>.v<n>')`): a film that reached them could bind a verifier or forge a contact record.
// Strings are matched after constant folding (concatenation, templates, Array#join, String#concat), and a registry
// key must be a static string, so a built key or path is checked as the string it builds.
const internalModules = /(?:^|\/)packages\/|(?:^|\/)shared\//;
const registryKeys = /margoengine\.[\w-]+\.v\d/;
// Every engine registry key starts `margoengine.`: a film's Symbol.for of such a key is refused whatever its name, so a
// registry added later is covered without a list. The registry module itself is engine-only.
const registryPrefix = 'margoengine.';
const engineOnlyImport = /^(?:@margoengine\/|margoengine\/)(?:[\w-]+\/)*math\/registry$/;
// Code a film would run outside its module graph, where this gate cannot parse it.
const workers = new Set(['Worker', 'SharedWorker']);
const symbolReflection = new Set(['getOwnPropertySymbols', 'ownKeys']);
/** The string `n` always evaluates to, when it is built only from literals; else undefined. */
function fold(n) {
  if (!n) return undefined;
  switch (n.type) {
    case 'Literal':
      return typeof n.value === 'string' || typeof n.value === 'number' ? String(n.value) : undefined;
    case 'TemplateLiteral': {
      let out = '';
      for (let i = 0; i < n.quasis.length; i++) {
        if (n.quasis[i].value?.cooked == null) return undefined;
        out += n.quasis[i].value.cooked;
        if (i < n.expressions.length) {
          const part = fold(n.expressions[i]);
          if (part === undefined) return undefined;
          out += part;
        }
      }
      return out;
    }
    case 'BinaryExpression': {
      if (n.operator !== '+') return undefined;
      const a = fold(n.left),
        b = fold(n.right);
      return a === undefined || b === undefined ? undefined : a + b;
    }
    case 'CallExpression': {
      const callee = n.callee;
      if (callee?.type !== 'MemberExpression' || callee.computed) return undefined;
      const args = n.arguments.map(fold);
      if (args.some((a) => a === undefined)) return undefined;
      if (callee.property.name === 'join' && callee.object.type === 'ArrayExpression') {
        const parts = callee.object.elements.map(fold);
        return parts.some((p) => p === undefined) ? undefined : parts.join(args.length ? args[0] : ',');
      }
      if (callee.property.name === 'concat') {
        const base = fold(callee.object);
        return base === undefined ? undefined : base.concat(...args);
      }
      return undefined;
    }
    default:
      return undefined;
  }
}
// `Symbol` is a second layer behind the registries the packages fix at load (@margoengine/math/registry): it may only be
// called, or read for a well-known symbol (`Symbol.iterator`); `Symbol.for` and `Symbol.keyFor` only as a direct call
// with a static string. An alias, a computed member, `.call`/`.apply`/`.bind`, `Reflect.apply` or `globalThis.Symbol`
// would hide the key, so each is refused.
const registryLookups = new Set(['for', 'keyFor']);
const memberName = (n) => (n.computed ? fold(n.property) : n.property.name);
const isSymbolMember = (n) =>
  n?.type === 'MemberExpression' && n.object?.type === 'Identifier' && n.object.name === 'Symbol';

export function checkPackagePicture(program, reject, asset) {
  const loaders = new Set();
  const allowedSymbol = new WeakSet(),
    allowedLookup = new WeakSet();
  function visit(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const c of n) visit(c);
      return;
    }
    switch (n.type) {
      case 'ImportDeclaration':
      case 'ImportExpression':
      case 'ExportNamedDeclaration':
      case 'ExportAllDeclaration': {
        const src = n.type === 'ImportExpression' ? fold(n.source) : n.source?.value;
        if (n.type === 'ImportExpression' && src === undefined) reject(n, 'Cannot verify a computed module import');
        if (typeof src === 'string' && physicsEntries.test(src))
          reject(n, 'Film-local collision geometry (physics kernel or joint entry)');
        if (typeof src === 'string' && internalModules.test(src))
          reject(n, 'Film-local contact registry (package-internal module ' + src + ')');
        if (typeof src === 'string' && engineOnlyImport.test(src))
          reject(n, 'Film-local contact registry (' + src + ')');
        for (const s of n.specifiers ?? []) {
          const imported = name(s.imported ?? s.local);
          if (src === '@margoengine/gltf/pbr' && imported === 'loadGLTF') loaders.add(s.local.name);
          if (bypassImports.has(imported))
            reject(s, 'Film-local collision geometry (' + imported + ' bypasses the reviewed binding)');
        }
        break;
      }
      case 'Property': {
        const key = name(n.key);
        if (key === 'colliders' || key === 'halfExtents') reject(n, 'Film-local collision geometry');
        if (manualFlags.has(key)) reject(n, 'Film-local physical pass flag');
        if (decisions.has(key) && (n.method || functionLike.has(n.value?.type)))
          reject(n, 'Film-local contact decision ' + key);
        break;
      }
      case 'ObjectExpression': {
        // A collider description: a physical shape name next to collider parameters (an image sphere is not one).
        const keys = n.properties.map((q) => name(q.key));
        const shape = n.properties.find((q) => name(q.key) === 'shape');
        if (shape && physicalShapes.has(name(shape.value)) && keys.some((k) => colliderParts.has(k)))
          reject(shape, 'Film-local collision geometry');
        break;
      }
      case 'NewExpression':
        if (n.callee?.type === 'Identifier' && workers.has(n.callee.name))
          reject(n, 'Cannot verify film code run in a ' + n.callee.name);
        break;
      case 'Identifier':
        if (n.name === 'importScripts' || n.name === 'serviceWorker')
          reject(n, 'Cannot verify film code run in a worker');
        if (n.name === 'Symbol' && !allowedSymbol.has(n))
          reject(n, 'Cannot verify a computed registry key (Symbol used as a value)');
        break;
      case 'VariableDeclarator':
        if (n.id.type === 'Identifier' && manualFlags.has(n.id.name)) reject(n, 'Film-local physical pass flag');
        if (n.id.type === 'Identifier' && decisions.has(n.id.name))
          reject(n, 'Film-local contact decision ' + n.id.name);
        break;
      case 'FunctionDeclaration':
        if (decisions.has(n.id?.name)) reject(n, 'Film-local contact decision ' + n.id.name);
        break;
      case 'AssignmentExpression':
        if (n.left.type === 'MemberExpression' && !n.left.computed && manualFlags.has(n.left.property.name))
          reject(n, 'Film-local physical pass flag');
        break;
      case 'Literal':
      case 'TemplateLiteral':
      case 'BinaryExpression': {
        const text = fold(n);
        if (text !== undefined && registryKeys.test(text)) reject(n, 'Film-local contact registry (' + text + ')');
        break;
      }
      case 'MemberExpression': {
        if (isSymbolMember(n)) {
          allowedSymbol.add(n.object);
          const key = memberName(n);
          if (n.computed || key === undefined)
            reject(n, 'Cannot verify a computed registry key (computed Symbol member)');
          else if (registryLookups.has(key) && !allowedLookup.has(n))
            reject(n, 'Cannot verify a computed registry key (Symbol.' + key + ' not called directly)');
        } else if (memberName(n) === 'Symbol')
          reject(n, 'Cannot verify a computed registry key (Symbol reached through an object)');
        const prop = n.computed ? (n.property.type === 'Literal' ? n.property.value : null) : n.property.name;
        if (escapes.has(prop)) reject(n, 'Cannot verify dynamically executed film source');
        if (bannedCalls.has(prop)) reject(n, 'Film-local contact query or collider construction (' + prop + ')');
        break;
      }
      case 'CallExpression':
        {
          const text = fold(n);
          if (text !== undefined && registryKeys.test(text)) reject(n, 'Film-local contact registry (' + text + ')');
          if (n.callee.type === 'Identifier' && n.callee.name === 'Symbol') allowedSymbol.add(n.callee);
          if (isSymbolMember(n.callee) && registryLookups.has(memberName(n.callee))) {
            if (n.callee.computed || n.arguments.length !== 1 || fold(n.arguments[0]) === undefined)
              reject(n, 'Cannot verify a computed registry key');
            else if (fold(n.arguments[0]).startsWith(registryPrefix))
              reject(n, 'Film-local contact registry (' + fold(n.arguments[0]) + ')');
            else allowedLookup.add(n.callee);
          }
          if (
            n.callee.type === 'MemberExpression' &&
            symbolReflection.has(n.callee.computed ? fold(n.callee.property) : n.callee.property.name)
          )
            reject(n, 'Film-local contact registry (symbol reflection)');
        }
        if (n.callee.type === 'MemberExpression' && !n.callee.computed && bannedMethods.has(n.callee.property.name))
          reject(n, 'Film-local contact query or collider construction (' + n.callee.property.name + ')');
        if (n.callee.type === 'Identifier' && (bannedCalls.has(n.callee.name) || decisions.has(n.callee.name)))
          reject(n, 'Film-local contact query or decision (' + n.callee.name + ')');
        if (n.callee.type === 'Identifier' && loaders.has(n.callee.name)) {
          const url = n.arguments[1],
            options = n.arguments[2];
          // A computed path cannot be pinned here; its bytes are hashed from the files the render loads (hashInputs).
          if (url?.type === 'Literal' && typeof url.value === 'string')
            asset(
              url.value,
              options?.type === 'ObjectExpression' && options.properties.some((p) => name(p.key) === 'decoders'),
            );
        }
        break;
    }
    for (const c of Object.values(n)) visit(c);
  }
  visit(program);
}

// Every key a shot's `page` may carry (shot-file.mjs): the page and its look, plus the hooks render.mjs pageHooks
// passes. A hook names a function of the checked page module (a dotted globalThis name that shot-file.mjs validates),
// so the module's source is scanned for film-local contact work above; the hook itself runs nothing else.
const pageKeys = new Set([
  'path',
  'query',
  'css',
  'ready',
  'canvas',
  'engine',
  'apply',
  'settings',
  'aovs',
  'hour',
  'film',
  'shutter',
  'overlay',
  'ground',
  'sea',
  'ships',
  'seaDepth',
]);

/** Bind the capture and its settings to the stage exposed by the checked module; unknown page keys fail. */
export function checkPackagePage(page) {
  if (page.engine !== 'showcase.engine') throw Error('Production capture requires the package stage engine');
  for (const key of Object.keys(page)) {
    if (!pageKeys.has(key)) throw Error('Unregistered production page key: ' + key);
  }
}
