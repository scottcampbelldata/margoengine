// The engine's global contact registries and frame verifiers (docs/architecture/film-contact-coverage.md, section 4).
// One module instance serves every package in a page: each package declares @margoengine/math and imports this entry,
// none bundles a copy, so the maps and functions it installed are the only ones it accepts. It defines each global as
// a non-writable, non-configurable property; a slot it did not create (a lookalike defined by code that ran first)
// throws, as does a second copy of this module meeting the first one's slots.

const owned = new Map<symbol, unknown>();
const records = new WeakSet<object>();

/** The shared WeakMap registry under `key`, defined on globalThis by this module. @internal */
export function engineRegistry<V>(key: symbol): WeakMap<object, V> {
  const mine = owned.get(key) as WeakMap<object, V> | undefined;
  if (mine) return mine;
  if (Object.getOwnPropertyDescriptor(globalThis, key)) throw Error('Forged engine registry ' + key.description);
  const map = new WeakMap<object, V>();
  Object.defineProperty(globalThis, key, { value: map });
  owned.set(key, map);
  return map;
}

/** Define `fn`, frozen, under `key`; a slot this module did not fill with `fn` throws. @internal */
export function engineFunction<F extends (...args: never[]) => unknown>(key: symbol, fn: F): F {
  const mine = owned.get(key);
  if (mine === fn) return fn;
  if (mine !== undefined || Object.getOwnPropertyDescriptor(globalThis, key))
    throw Error('Forged engine verifier ' + key.description);
  Object.defineProperty(globalThis, key, { value: Object.freeze(fn) });
  owned.set(key, fn);
  return fn;
}

/** Freeze `record` and mark it as issued by a package through this module. @internal */
export function engineRecord<T extends object>(record: T): Readonly<T> {
  records.add(Object.freeze(record));
  return record;
}

/** True when `record` was issued through {@link engineRecord}. @internal */
export function isEngineRecord(record: unknown): boolean {
  return typeof record === 'object' && record !== null && records.has(record);
}
