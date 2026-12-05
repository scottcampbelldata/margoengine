export function engineRegistry<V>(key: symbol): WeakMap<object, V>;
export function engineFunction<F extends (...args: never[]) => unknown>(key: symbol, fn: F): F;
