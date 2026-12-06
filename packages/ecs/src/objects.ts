import { Component, type ArrayConstructor, type Entity, type World } from './index.js';

/** A reference field with a fresh default per row. Values retain identity, including functions and cycles. */
export interface ObjectField<T = unknown> {
  /** Called for each new row; default is undefined. */
  readonly create: () => T;
}

/** Declare a JS value field. Pass a factory for independent mutable defaults. */
export function objectField<T = unknown>(create: () => T = (() => undefined) as () => T): ObjectField<T> {
  if (typeof create !== 'function') throw new TypeError('Invalid object field factory; pass a function');
  return Object.freeze({ create });
}

/**
 * A weak reference field: each row holds a `WeakRef` to its value, so the garbage collector may take the value once
 * nothing else holds it, and the row then reads `undefined`. Values are objects, functions, unregistered symbols or
 * `undefined`.
 */
export interface WeakObjectField<T extends WeakKey = WeakKey> {
  /** Called for each new row; default is undefined. */
  readonly create: () => T | undefined;
  /** Marks the field as weak. */
  readonly weak: true;
}

/** True for a value a `WeakRef` can hold. */
function weakable(value: unknown): value is WeakKey {
  return (
    (typeof value === 'object' && value !== null) ||
    typeof value === 'function' ||
    (typeof value === 'symbol' && Symbol.keyFor(value) === undefined)
  );
}

function checkWeak(value: unknown): void {
  if (value !== undefined && !weakable(value))
    throw new TypeError(
      'Invalid weak object field value; pass an object, a function, an unregistered symbol or undefined',
    );
}

/** Declare a weak reference field. Pass a factory for a default per row. */
export function weakObjectField<T extends WeakKey = WeakKey>(
  create: () => T | undefined = () => undefined,
): WeakObjectField<T> {
  if (typeof create !== 'function') throw new TypeError('Invalid object field factory; pass a function');
  return Object.freeze({ create, weak: true as const });
}

/** True for an array index key. */
const rowKey = (key: string | symbol): key is string =>
  typeof key === 'string' && key !== '' && String(+key >>> 0) === key && +key !== 0xffffffff;

/** A column whose index reads `deref()` and whose index writes store a new `WeakRef`. */
function weakColumn(): unknown[] {
  const refs: (WeakRef<WeakKey> | undefined)[] = [];
  return new Proxy(refs as unknown[], {
    get(target, key, receiver) {
      if (rowKey(key)) return (target[+key] as WeakRef<WeakKey> | undefined)?.deref();
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value, receiver) {
      if (rowKey(key)) {
        checkWeak(value);
        target[+key] = value === undefined ? undefined : new WeakRef(value as WeakKey);
        return true;
      }
      return Reflect.set(target, key, value, receiver);
    },
  });
}

/** Mixed reference/numeric component schema. */
export type ObjectSchema = Record<string, ArrayConstructor | ObjectField | WeakObjectField>;
/** Value of one field of a mixed schema. */
export type ObjectValue<T> =
  T extends WeakObjectField<infer W> ? W | undefined : T extends ObjectField<infer V> ? V : number;
/** Packed mixed fields, indexed with component.index(entity). */
export type ObjectFields<S extends ObjectSchema> = {
  [K in keyof S]: S[K] extends ArrayConstructor ? InstanceType<S[K]> : ObjectValue<S[K]>[];
};

/** A query-compatible component with arbitrary JS fields beside packed numeric arrays. */
export class ObjectComponent<S extends ObjectSchema> extends Component<Record<never, never>> {
  declare readonly fields: ObjectFields<S>;
  private readonly objects: [string, ObjectField | WeakObjectField][];
  /** @throws TypeError for an empty schema, invalid factory or unsupported numeric constructor. */
  constructor(world: World, schema: S) {
    const objects: [string, ObjectField | WeakObjectField][] = [];
    const numeric: Record<string, ArrayConstructor> = {};
    for (const [key, type] of Object.entries(schema)) {
      if (typeof type === 'object' && type !== null && typeof type.create === 'function') objects.push([key, type]);
      else Object.defineProperty(numeric, key, { value: type, enumerable: true });
    }
    if (!Object.keys(schema).length) throw new TypeError('Empty object schema; declare at least one field');
    super(world, numeric, true);
    this.objects = objects;
    for (const [key, field] of objects)
      Object.defineProperty(this.fields, key, { value: 'weak' in field ? weakColumn() : [], enumerable: true });
    world.attach(this);
  }
  /** Add or update a row atomically after validation; omitted new object fields use their factories. */
  override add(entity: Entity, values: Partial<{ [K in keyof S]: ObjectValue<S[K]> }> = {}): number {
    return super.add(entity, values);
  }
  protected override validateValues(values: Record<string, unknown>): void {
    const numeric: Record<string, number> = {};
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(this.fields, key)) throw new RangeError('Unknown object component field; use a schema field');
      const field = this.objects.find(([name]) => name === key)?.[1];
      if (field && 'weak' in field) checkWeak(value);
      else if (!field) Object.defineProperty(numeric, key, { value, enumerable: true });
    }
    super.validateValues(numeric);
  }
  protected override initializeRow(row: number, values: Record<string, unknown> = {}): void {
    const defaults = this.objects.map(([key, field]) => {
      const value = Object.hasOwn(values, key) ? values[key] : field.create();
      if ('weak' in field) checkWeak(value);
      return value;
    });
    super.initializeRow(row);
    for (let i = 0; i < this.objects.length; i++) (this.fields[this.objects[i][0]] as unknown[])[row] = defaults[i];
  }
  protected override moveRow(row: number, last: number): void {
    super.moveRow(row, last);
    for (const [key] of this.objects) {
      const column = this.fields[key] as unknown[];
      if (row !== last) column[row] = column[last]; // a weak column re-wraps the live value, or undefined once collected
      column.length = last;
    }
  }
}
