// The engine's global contact registries (film contact coverage, section 4): each is a non-writable, non-configurable
// property of globalThis, defined when the owning package module loads, so code loaded later can neither replace it nor
// have pre-seeded a lookalike: a slot that already exists must be such a property and hold a genuine WeakMap (several
// package bundles share one registry), or, for a function, be this very function. Anything else throws at load.

/** The shared WeakMap registry under `key`, defined here when absent. */
export function engineRegistry(key) {
  const slot = Object.getOwnPropertyDescriptor(globalThis, key);
  if (!slot) {
    const map = new WeakMap();
    Object.defineProperty(globalThis, key, { value: map });
    return map;
  }
  if (slot.writable !== false || slot.configurable !== false) throw Error('Forged engine registry ' + key.description);
  try {
    WeakMap.prototype.has.call(slot.value, globalThis);
  } catch {
    throw Error('Forged engine registry ' + key.description);
  }
  if (Object.getPrototypeOf(slot.value) !== WeakMap.prototype || Object.getOwnPropertyNames(slot.value).length)
    throw Error('Forged engine registry ' + key.description);
  return slot.value;
}

/** Define `fn`, frozen, under `key`; an existing slot must already hold this same function. */
export function engineFunction(key, fn) {
  Object.freeze(fn);
  const slot = Object.getOwnPropertyDescriptor(globalThis, key);
  if (!slot) Object.defineProperty(globalThis, key, { value: fn });
  else if (slot.value !== fn || slot.writable !== false || slot.configurable !== false)
    throw Error('Forged engine verifier ' + key.description);
  return fn;
}
