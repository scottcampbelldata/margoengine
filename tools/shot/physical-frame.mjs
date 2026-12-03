/** Runs in the render realm. Check the actual capture target and invoke the installed package solver. */
export function checkPhysicalFrame(engine, canvasSelector, elapsed) {
  if (canvasSelector !== undefined && (!engine?.canvas || document.querySelector(canvasSelector) !== engine.canvas))
    throw Error('Captured canvas does not belong to the solver-checked engine');
  const verify = globalThis[Symbol.for('margoengine.verify-scene-contacts.v1')];
  if (typeof verify !== 'function') throw Error('Missing solver boundary verifier for this scene');
  const solids = verify(engine, elapsed);
  const verifyWater = globalThis[Symbol.for('margoengine.verify-production-water.v1')];
  return verifyWater ? verifyWater(engine).then((water) => solids + water) : solids;
}
