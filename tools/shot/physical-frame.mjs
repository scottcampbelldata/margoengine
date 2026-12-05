import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The page URLs (served from the repository root) of the package modules that own the frame verifiers. The render
 * realm imports them itself, by the URL the page's own imports resolve to, so it holds the package's real functions
 * and never trusts whatever sits on globalThis.
 */
export function packageVerifierUrls(root = fileURLToPath(new URL('../../', import.meta.url))) {
  const url = (specifier) => '/' + relative(root, fileURLToPath(import.meta.resolve(specifier))).split('\\').join('/');
  return { scene: url('@margoengine/gltf/physics'), water: url('@margoengine/water/production') };
}

/**
 * Runs in the render realm. Check the actual capture target and invoke the package solver. `graphicsOnly`
 * comes from the shot file (trusted configuration, outside film source): such a shot (a title or chapter card) must
 * draw nothing in the world, so every visible scene mesh with geometry or a model source fails it, and it proves 0
 * physical surfaces. Any other shot needs the package verifier, which a film cannot install, replace or skip:
 * `own.scene` (and `own.water` when the page drew production water) are the package functions the tool imported
 * itself; the global each package fixed at load must be that very function, non-writable and non-configurable.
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
      throw Error('The installed ' + name + ' verifier is not its package\'s own');
    return reference;
  };
  const verify = installed('verify-scene-contacts', own.scene);
  if (!verify) throw Error('Missing solver boundary verifier for this scene');
  const solids = verify(engine, elapsed);
  const verifyWater = installed('verify-production-water', own.water);
  return verifyWater ? verifyWater(engine).then((water) => solids + water) : solids;
}

/**
 * Runs in the render realm: imports the verifier modules by their page URLs (`packageVerifierUrls`), the same module
 * instances the page loaded, then runs `checkPhysicalFrame` against them. The water module is imported only when a
 * page installed a water verifier.
 */
export async function checkPhysicalFrameOwned(urls, check, engine, canvasSelector, elapsed, graphicsOnly = false) {
  if (graphicsOnly === true) return check(engine, canvasSelector, elapsed, true);
  const scene = Symbol.for('margoengine.verify-scene-contacts.v1') in globalThis
    ? (await import(urls.scene)).verifyGLTFSceneContacts : undefined;
  const water = Symbol.for('margoengine.verify-production-water.v1') in globalThis
    ? (await import(urls.water)).verifyProductionWater : undefined;
  return check(engine, canvasSelector, elapsed, false, { scene, water });
}
