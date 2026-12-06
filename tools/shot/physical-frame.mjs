import { realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The page URLs of the package modules that own the frame verifiers, as the render server (Vite, rooted at the real
 * path of the working directory, scripts/browser.js) rewrites a page's own imports of them: `/<path>` inside the root,
 * `/@fs/<absolute path>` outside it. The render realm imports them itself, so it holds the very module instances the
 * page loaded, and never trusts whatever sits on globalThis.
 */
export function packageVerifierUrls(root = process.cwd(), resolve = (specifier) => import.meta.resolve(specifier)) {
  const base = realpathSync.native(root);
  const url = (specifier) => {
    const file = realpathSync.native(fileURLToPath(resolve(specifier)));
    const inside = relative(base, file);
    return inside && !inside.startsWith('..') && !isAbsolute(inside)
      ? '/' + inside.split('\\').join('/')
      : '/@fs/' + file.split('\\').join('/');
  };
  return {
    scene: url('@margoengine/gltf/physics'),
    water: url('@margoengine/water/production'),
    scatter: url('@margoengine/scatter/contact-check'),
  };
}

/**
 * Runs in the render realm. Check the actual capture target and invoke the package solver. `graphicsOnly`
 * comes from the shot file (trusted configuration, outside film source): such a shot (a title or chapter card) must
 * draw nothing in the world, so every visible scene mesh with geometry or a model source fails it, and it proves 0
 * physical surfaces. Any other shot needs the package verifiers, which a film cannot install, replace or skip:
 * `own.scene`, `own.scatter` (always) and `own.water` (when the page drew production water) are the package functions
 * the tool imported itself; the global each package fixed at load must be that very function, non-writable and
 * non-configurable. The result is a promise of the surfaces, instances and water checked.
 */
export function checkPhysicalFrame(engine, canvasSelector, elapsed, graphicsOnly = false, own = {}) {
  if (canvasSelector !== undefined && (!engine?.canvas || document.querySelector(canvasSelector) !== engine.canvas))
    throw Error('Captured canvas does not belong to the solver-checked engine');
  if (graphicsOnly === true) {
    if (!engine?.scene?.meshes || !engine.store?.hidden) throw Error('No Margo scene for frame collision verification');
    const sources = globalThis[Symbol.for('margoengine.mesh-sources.v1')];
    for (const mesh of engine.scene.meshes.values()) {
      let index = mesh.id;
      while (index >= 0 && !engine.store.hidden[index]) index = engine.store.parents?.[index] ?? -1;
      if (index < 0 && (mesh.geometry || sources?.get(mesh)))
        throw Error('A graphics-only shot draws a world mesh: ' + mesh.name);
    }
    return 0;
  }
  const installed = (name, reference) => {
    const slot = Object.getOwnPropertyDescriptor(globalThis, Symbol.for('margoengine.' + name + '.v1'));
    if (!slot) return null;
    if (typeof reference !== 'function') throw Error('Missing the package reference for the ' + name + ' verifier');
    if (slot.value !== reference || slot.writable !== false || slot.configurable !== false || slot.get || slot.set)
      throw Error('The installed ' + name + " verifier is not its package's own");
    return reference;
  };
  const verify = installed('verify-scene-contacts', own.scene);
  if (!verify) throw Error('Missing solver boundary verifier for this scene');
  const solids = verify(engine, elapsed);
  // Every scatter the engine draws is a plugin the scene check never sees: the scatter verifier is always required.
  const verifyScatter = installed('verify-scatter-contacts', own.scatter);
  if (!verifyScatter) throw Error('Missing scatter contact verifier for this scene');
  const verifyWater = installed('verify-production-water', own.water);
  return Promise.all([verifyScatter(engine), verifyWater ? verifyWater(engine) : 0]).then(
    ([scattered, water]) => solids + scattered + water,
  );
}

/**
 * Runs in the render realm: imports the verifier modules by their page URLs (`packageVerifierUrls`), the same module
 * instances the page loaded, then runs `checkPhysicalFrame` against them. The water module is imported only when a
 * page installed a water verifier; the scatter module always.
 */
export async function checkPhysicalFrameOwned(urls, check, engine, canvasSelector, elapsed, graphicsOnly = false) {
  if (graphicsOnly === true) return check(engine, canvasSelector, elapsed, true);
  const scene =
    Symbol.for('margoengine.verify-scene-contacts.v1') in globalThis
      ? (await import(urls.scene)).verifyGLTFSceneContacts
      : undefined;
  const water =
    Symbol.for('margoengine.verify-production-water.v1') in globalThis
      ? (await import(urls.water)).verifyProductionWater
      : undefined;
  // Imported whether or not the page loaded it: the scatter verifier must see every scatter the engine draws.
  const { verifyScatterContacts: scatter } = await import(urls.scatter);
  return check(engine, canvasSelector, elapsed, false, { scene, water, scatter });
}
