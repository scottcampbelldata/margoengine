// Physical truth comes from authored model boundaries and package solvers. This check examines actual module
// dependencies, including inline scripts in shot pages, before the runner opens a GPU or consumes cached frames.
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { checkPackagePage, checkPackagePicture } from './package-picture.mjs';
import { pictureFile } from './production-page.mjs';
import { checkPictureHold } from './picture-hold.mjs';
import { parseSync } from 'rolldown/utils';
import { parse as parseHTML } from 'parse5';

const engineRoot = resolve(import.meta.dirname, '../..');
const valueOf = (node) => node?.name ?? node?.value;
const _physicalShapes = new Set([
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
const _decisions = new Set([
  'clearance',
  'acceptPose',
  'validateContact',
  'supportCheck',
  'contactCheck',
  'penetrationTest',
]);
const _manualFlags = new Set([
  'handChecked',
  'manuallyVerified',
  'contactPassed',
  'collisionPassed',
  'skipCollision',
  'skipContacts',
]);
// Engine packages: node builtins, the scoped @margoengine/* packages and the one-install `margoengine` package that
// re-exports them (packages/margoengine, `margoengine/<name>`), which pages import as their stage.
const builtin = /^(?:node:|@margoengine\/|margoengine(?:\/|$))/;
const scripts = /\.(?:[cm]?[jt]sx?|html?)$/i;
const badCss = /url\s*\(|@import|image-set|\\/i;
const inside = (root, path) => {
  const r = relative(root, path);
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep));
};

function inspect(entry, hashes, engineImports, info) {
  checkPictureHold(entry);
  if (existsSync(entry)) checkPictureHold(realpathSync(entry), { source: true });
  const checked = new Set();
  const assets = new Set();
  const instanceModels = new Map();
  const noteBytes = (file, bytes) =>
    hashes?.set(
      inside(engineRoot, file) ? relative(engineRoot, file).split(sep).join('/') : file,
      createHash('sha256').update(bytes).digest('hex'),
    );
  function assetPath(base, name) {
    if (typeof name !== 'string' || !/^(?!\/\/)[\w ./-]+$/.test(name))
      throw Error('Cannot pin external or ambiguous model resource ' + name);
    return realpathSync(name.startsWith('/') ? resolve(engineRoot, '.' + name) : resolve(base, name));
  }
  function recordAsset(file, model, instancing = false) {
    if (model && instanceModels.has(file)) {
      if (instanceModels.get(file) && !instancing)
        throw Error('Instanced picture model requires the registered glTF decoder: ' + file);
      return;
    }
    if (!model && assets.has(file)) return;
    checkPictureHold(file, { source: true });
    assets.add(file);
    const bytes = readFileSync(file);
    noteBytes(file, bytes);
    if (!model) return;
    let doc;
    if (/\.glb$/i.test(file)) {
      if (
        bytes.length < 20 ||
        bytes.readUInt32LE(0) !== 0x46546c67 ||
        bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== bytes.length ||
        bytes.readUInt32LE(16) !== 0x4e4f534a
      )
        throw Error('Invalid model container ' + file);
      doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
    } else if (/\.gltf$/i.test(file)) doc = JSON.parse(bytes);
    else throw Error('A package picture must load a glTF model: ' + file);
    const usesInstances = (doc.nodes ?? []).some((node) => node.extensions?.EXT_mesh_gpu_instancing !== undefined);
    if (usesInstances && !instancing)
      throw Error('Instanced picture model requires the registered glTF decoder: ' + file);
    instanceModels.set(file, usesInstances);
    for (const resource of [...(doc.buffers ?? []), ...(doc.images ?? [])])
      if (resource.uri !== undefined && !resource.uri.startsWith('data:'))
        recordAsset(assetPath(dirname(file), resource.uri), false);
  }
  function moduleSource(source, path) {
    const parsed = parseSync(path, source, { sourceType: 'module' });
    if (parsed.errors.length) throw new Error('Cannot check film source ' + path + ': ' + parsed.errors[0].message);
    const dependencies = [];
    function reject(node, detail) {
      const line = source.slice(0, node.start).split('\n').length;
      throw new Error(path + ':' + line + ' ' + detail + '; use model metadata and the owning Margo solver');
    }
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      if (
        node.type === 'ImportDeclaration' ||
        node.type === 'ExportNamedDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ImportExpression'
      ) {
        if (node.source) {
          if (typeof node.source.value !== 'string') reject(node, 'Cannot verify a computed module import');
          dependencies.push(node.source.value);
          // The names the page takes from an engine module, checked against its exports (checkPageModules).
          // A TypeScript type-only import or export (`import type`, `{ type T }`) has no runtime export to check.
          const typeOnly = (n) => n.importKind === 'type' || n.exportKind === 'type';
          if (info && builtin.test(node.source.value) && node.type !== 'ImportExpression' && !typeOnly(node)) {
            const names = info.names.get(node.source.value) ?? new Set();
            for (const s of node.specifiers ?? []) {
              if (typeOnly(s)) continue;
              const name =
                node.type === 'ImportDeclaration'
                  ? s.type === 'ImportSpecifier' && valueOf(s.imported)
                  : valueOf(s.local);
              if (name && name !== 'default') names.add(name);
            }
            info.names.set(node.source.value, names);
          }
        }
      }
      // What the page defines, for the shot's page hooks (checkPageModules): object keys, assigned members, functions.
      if (info) {
        if ((node.type === 'Property' || node.type === 'MethodDefinition') && !node.computed)
          info.defined.add(valueOf(node.key));
        if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression' && !node.left.computed)
          info.defined.add(valueOf(node.left.property));
        if (
          (node.type === 'FunctionDeclaration' || node.type === 'VariableDeclarator') &&
          node.id?.type === 'Identifier'
        )
          info.defined.add(node.id.name);
      }
      if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'MemberExpression' &&
        valueOf(node.callee.property) === 'addBody'
      )
        reject(node, 'Film-local physical body construction');
      if (node.type === 'CallExpression' && ['eval', 'Function', 'require'].includes(node.callee?.name))
        reject(node, 'Cannot verify dynamically executed film source');
      if (node.type === 'NewExpression' && node.callee?.name === 'Function')
        reject(node, 'Cannot verify dynamically executed film source');
      for (const child of Object.values(node)) visit(child);
    }
    visit(parsed.program);
    checkPackagePicture(parsed.program, reject, (name, instancing) =>
      recordAsset(assetPath(dirname(resolve(entry)), name), true, instancing),
    );
    // Every module a film runs is parsed here: an engine package (@margoengine/*, node:) or a repository file named
    // by a relative or root-relative path, parsed like any other. data:, blob:, http(s):, file: and any other scheme or bare name is refused.
    for (const id of dependencies) {
      if (builtin.test(id)) {
        engineImports?.add(id);
        continue;
      }
      if (!/^(?:\.\.?\/|\/(?!\/))/.test(id))
        throw Error(path + ': Cannot check a module outside the repository: ' + id);
      const raw = id.split(/[?#]/)[0];
      const file = raw.startsWith('/') ? resolve(engineRoot, '.' + raw) : resolve(dirname(path), raw);
      if (!extname(file) || scripts.test(file)) check(file);
    }
  }
  function check(path) {
    const file = realpathSync(path);
    if (checked.has(file)) return;
    checked.add(file);

    const bytes = readFileSync(file);
    noteBytes(file, bytes);
    // Engine code is trusted by repository blob identity, never by a folder name supplied by a film.
    if (file === realpathSync(join(engineRoot, 'tools/shot/colour.mjs'))) {
      const expected = execFileSync('git', ['show', 'HEAD:tools/shot/colour.mjs'], { cwd: engineRoot });
      if (bytes.toString('utf8').replaceAll('\r\n', '\n') !== expected.toString('utf8').replaceAll('\r\n', '\n'))
        throw Error('The engine calibration source differs from the checked-out commit');
      return;
    }
    const source = bytes.toString('utf8');
    if (!/\.html?$/i.test(file)) {
      moduleSource(source, file);
      return;
    }
    function walk(node) {
      if (node.tagName) {
        // Inert page chrome (a player's text, buttons, range input) is allowed; event attributes and externals are not.
        const tags = [
          'html',
          'head',
          'meta',
          'title',
          'body',
          'main',
          'div',
          'section',
          'canvas',
          'script',
          'style',
          'link',
          'p',
          'a',
          'span',
          'button',
          'input',
          'output',
          'label',
        ];
        if (!tags.includes(node.tagName)) throw Error('Unsupported picture page element: ' + node.tagName);
        for (const attr of node.attrs ?? []) {
          const linkOnly = attr.name === 'rel' || attr.name === 'href';
          // A plain relative anchor is page chrome (a back link); it runs nothing.
          if (node.tagName === 'a' && attr.name === 'href' && /^(?!\/\/)[\w./-]*$/.test(attr.value)) continue;
          if (
            !(
              [
                'id',
                'class',
                'lang',
                'charset',
                'type',
                'src',
                'width',
                'height',
                'name',
                'content',
                'role',
                'min',
                'max',
                'value',
                'step',
                'for',
                'hidden',
              ].includes(attr.name) ||
              /^aria-[a-z-]+$/.test(attr.name) ||
              linkOnly
            ) ||
            (linkOnly && node.tagName !== 'link') ||
            (attr.name === 'src' && node.tagName !== 'script') ||
            (attr.name === 'type' &&
              node.tagName === 'script' &&
              !['module', 'text/javascript', 'application/javascript'].includes(attr.value))
          )
            throw Error('Unsupported executable or embedded picture page attribute: ' + attr.name);
        }
        if (node.tagName === 'style' && node.childNodes.some((c) => badCss.test(c.value ?? '')))
          throw Error('External picture styles are not package-owned');
        if (node.tagName === 'link') {
          const a = Object.fromEntries(node.attrs.map((x) => [x.name, x.value]));
          if (a.rel !== 'stylesheet' || !/^(?!\/\/)[\w./-]+\.css$/.test(a.href ?? ''))
            throw Error('Cannot check external or non-stylesheet picture page link ' + (a.href ?? a.rel));
          const css = a.href.startsWith('/') ? resolve(engineRoot, '.' + a.href) : resolve(dirname(file), a.href);
          const cssFile = realpathSync(css);
          const cssBytes = readFileSync(cssFile);
          if (badCss.test(cssBytes.toString('utf8')))
            throw Error('External picture styles are not package-owned: ' + a.href);
          checked.add(cssFile);
          noteBytes(cssFile, cssBytes);
        }
      }
      if (node.tagName === 'script') {
        const attrs = Object.fromEntries(node.attrs.map((a) => [a.name, a.value]));
        if (!attrs.type || ['module', 'text/javascript', 'application/javascript'].includes(attrs.type)) {
          if (attrs.src) {
            if (!/^(?!\/\/)[\w./-]+\.[cm]?js$/.test(attrs.src))
              throw Error('Cannot check external or ambiguous film script ' + attrs.src);
            check(attrs.src.startsWith('/') ? resolve(engineRoot, '.' + attrs.src) : resolve(dirname(file), attrs.src));
          } else moduleSource(node.childNodes.map((c) => c.value ?? '').join(''), file + '.mjs');
        }
      }
      for (const child of node.childNodes ?? []) walk(child);
    }
    walk(parseHTML(source));
  }
  if (!existsSync(entry)) throw Error('Cannot check missing film source ' + entry);
  check(entry);
  return checked.size;
}

/**
 * The gates a shot's page passes before it is opened: its source (checkFilmContactSource) and its capture keys
 * (checkPackagePage). Shared by the capture (render.mjs openShotPage) and the shot tool's --check, so a dry run refuses
 * what the render would.
 */
export function checkShotPage(page, { graphicsOnly = false, node } = {}) {
  checkFilmContactSource(pictureFile(page.path));
  checkPackagePage(page);
  checkPageModules(page, { graphicsOnly, node });
}

/** The shot page hooks (shot-file.mjs) a page must define, each a dotted path such as `showcase.apply`. */
const PAGE_HOOKS = [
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
];

/**
 * What a page's first seconds on the render machine would show, checked in Node without a GPU: every engine module its
 * module graph imports loads, exports every name the page takes from it, the page defines each hook the shot names
 * (`showcase.apply` needs an `apply` defined somewhere in the page's modules), and a world shot's page installs the
 * frame verifiers. Fails closed: a module that does not load here (an unbuilt package, a missing file) fails it.
 * @throws Error naming each problem.
 */
export function checkPageModules(page, { graphicsOnly = false, node } = {}) {
  const result = pageModules(page, { node }),
    problems = [];
  if (result.failed.length) problems.push(`modules the page imports do not load: ${result.failed.join('; ')}`);
  if (result.unexported.length)
    problems.push(`names the page imports are not exported: ${result.unexported.join(', ')}`);
  const hooks = PAGE_HOOKS.filter((k) => typeof page[k] === 'string').map((k) => [k, page[k]]);
  const undefinedHooks = hooks.filter(([, path]) => !result.defined.has(path.split('.').at(-1)));
  if (undefinedHooks.length)
    problems.push(
      `shot.page hooks the page never defines: ${undefinedHooks.map(([k, path]) => `${k} (${path})`).join(', ')}`,
    );
  if (problems.length) throw Error(`${page.path}: ${problems.join('; ')}`);
  return graphicsOnly === true ? [] : verifiersOf(page, result);
}

/** The package verifiers every kept frame of a world shot runs (physical-frame.mjs), by the global each fixes at load. */
export const FRAME_VERIFIERS = Object.freeze({
  'verify-scene-contacts': '@margoengine/gltf/physics (bindGLTFCollisionSurfaces)',
  'verify-scatter-contacts': '@margoengine/scatter/contact-check',
});

/**
 * The shot tool's dry run (cli.mjs --check) for what only a page's first frame would show otherwise: a world shot's
 * page must load the package modules that install the frame verifiers (job 90310491: examples/library-check loaded
 * neither and stopped at its first frame on the render machine). Imports every engine module the page's own modules
 * import, in a separate node process (`node`, default this one), and reads which verifier globals they installed,
 * directly or through other packages. Fails closed: a module that cannot load (an unbuilt package) leaves the answer
 * unknown, and that throws too. A graphics-only shot (a card) needs none.
 */
export function checkFrameVerifiers(page, { graphicsOnly = false, node = process.execPath } = {}) {
  if (graphicsOnly === true) return [];
  return verifiersOf(page, pageModules(page, { node }));
}

/**
 * Imports, in a separate node process (`node`, default this one), every engine module the page's module graph imports,
 * and reports which did not load, which imported names they do not export and which frame verifier globals they
 * installed. A check that cannot run throws.
 */
function pageModules(page, { node = process.execPath } = {}) {
  const imports = new Set(),
    info = { names: new Map(), defined: new Set() };
  inspect(pictureFile(page.path), undefined, imports, info);
  const wanted = [...imports].sort().map((id) => [id, [...(info.names.get(id) ?? [])].sort()]);
  const script = `const out = { failed: [], unexported: [] };
for (const [id, names] of JSON.parse(process.argv[1])) {
  let mod;
  try { mod = await import(id); } catch (e) { out.failed.push(id + ': ' + String(e?.message ?? e).split('\\n')[0]); continue; }
  for (const name of names) if (!(name in mod)) out.unexported.push(name + ' from ' + id);
}
out.installed = ${JSON.stringify(Object.keys(FRAME_VERIFIERS))}.filter((n) => Symbol.for('margoengine.' + n + '.v1') in globalThis);
process.stdout.write(JSON.stringify(out));`;
  let result;
  try {
    result = JSON.parse(
      execFileSync(node, ['--input-type=module', '-e', script, JSON.stringify(wanted)], {
        cwd: engineRoot,
        encoding: 'utf8',
        timeout: 120_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch (error) {
    throw Error(`${page.path}: the frame verifier check could not run: ${error.message.split('\n')[0]}`);
  }
  if (!Array.isArray(result?.failed) || !Array.isArray(result.unexported) || !Array.isArray(result.installed))
    throw Error(`${page.path}: the page module check gave no answer`);
  return { ...result, defined: info.defined };
}

/** The frame verifiers a world shot's page installs; throws when one is missing or cannot be told. */
function verifiersOf(page, result) {
  const missing = Object.keys(FRAME_VERIFIERS).filter((n) => !result.installed.includes(n));
  if (missing.length && result.failed.length)
    throw Error(
      `${page.path}: cannot tell whether the page loads the frame verifiers; these modules did not load here (build them first): ${result.failed.join('; ')}`,
    );
  if (missing.length)
    throw Error(
      `${page.path}: a world shot's frames run the ${missing.join(' and ')} verifier, which no module the page loads installs; import ${missing.map((n) => FRAME_VERIFIERS[n]).join(' and ')} (or declare shot.graphicsOnly for a card)`,
    );
  return result.installed;
}

export function checkFilmContactSource(entry) {
  return inspect(entry);
}

/** Bind eligibility to exactly the picture sources that were checked, before producing pixels. */
export function recordFilmSources(entries) {
  if (!Array.isArray(entries) || !entries.length) throw Error('Missing render-time film source evidence');
  const hashes = new Map();
  const roots = [...new Set(entries.map((path) => realpathSync(resolve(engineRoot, path))))].sort();
  for (const path of roots) inspect(path, hashes);
  if (!hashes.size) throw Error('No film picture source was checked');
  return {
    version: 1,
    entries: roots.map((path) => (inside(engineRoot, path) ? relative(engineRoot, path).split(sep).join('/') : path)),
    sources: Object.fromEntries([...hashes].sort(([a], [b]) => a.localeCompare(b, 'en'))),
  };
}

export function verifyFilmSources(record) {
  if (record?.version !== 1 || !Array.isArray(record.entries) || !record.entries.length)
    throw Error('Missing render-time film source evidence');
  const current = recordFilmSources(record.entries);
  const recorded = record.sources;
  if (
    !recorded ||
    Object.keys(recorded).length !== Object.keys(current.sources).length ||
    Object.entries(current.sources).some(([path, digest]) => recorded[path] !== digest)
  )
    throw Error('Film picture sources have changed since capture');
  return current;
}
