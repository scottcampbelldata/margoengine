# @margoengine/ecs

Import `margoengine/ecs` from the `margoengine` package, or `@margoengine/ecs` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

A sparse-set ECS with packed Float32, Float64, Int32, Uint32 and Uint8 component fields.

```ts
import {World} from 'margoengine/ecs';
const world = new World(1024);
const position = world.component({x: Float32Array, y: Float32Array});
const entity = world.create();
position.add(entity, {x: 10});
const results = new Uint32Array(world.capacity);
const count = world.query([position], results);
```

Numeric entity IDs include a generation, so destroyed/reused slots reject stale handles. Removal swaps the last dense row into the removed row: call component.index(entity) before using a row index. Queries write into caller-owned storage and reject undersized output. Integer writes reject truncation and overflow. A `World` has a fixed capacity; a `GrowableWorld` grows. This is a sparse-set implementation, not a second archetype storage engine.

## Growable worlds

`GrowableWorld` (from `margoengine/ecs/growable`) doubles its slots when `create` runs out, so you do not have to guess a capacity. Everything else works as in a `World`.

```ts
import {GrowableWorld} from 'margoengine/ecs/growable';
const world = new GrowableWorld({capacity: 1024});
const position = world.component({x: Float32Array});
const {x} = position.fields;
const results = world.allocate(Uint32Array); // keeps up with the capacity
for (let i = 0; i < 5000; i++) position.add(world.create(), {x: i});
console.log(world.capacity, x.length); // 8192 8192
console.log(world.query([position], results)); // 5000
```

| `new GrowableWorld` option | Default | Meaning |
| --- | --- | --- |
| `capacity` | `1024` | Slots at the start |
| `limit` | `1000000` | Most slots it may grow to, at most 1,000,000; past it `create` throws `RangeError` |

Growing moves nothing: arrays sit on resizable buffers, so `component.fields`, arrays taken from them and ids all stay valid, and arrays only get longer. A `Uint32Array` you made yourself stays its size, so make query outputs with `world.allocate(Uint32Array)`. Ids are spaced by `limit`, and an id must fit 32 bits, so a slot retires after about 4,294,967,295 / `limit` reuses (4,294 at the default) and the world grows past it; lower `limit` for a world that churns entities hard. Resizable arrays cost speed: a loop over 100,000 rows took about twice as long as on a plain `World` (0.25 to 0.31 ms against 0.12 to 0.15, Node 26, busy machine, [ecs-growable.mjs](../../examples/package-benchmarks/ecs-growable.mjs)). When a bound is known, use a `World`.

## Query filters and tags

`world.query` intersects components. `Query` (from `margoengine/ecs`, or `margoengine/ecs/query` alone) adds `without` and `optional` terms, and `world.tag()` makes a component with no fields.

```ts
import {Query, World} from 'margoengine/ecs';
const world = new World(1024);
const position = world.component({x: Float32Array});
const health = world.component({value: Float32Array});
const frozen = world.tag();
const entity = world.create();
position.add(entity, {x: 1});
const stuck = world.create();
position.add(stuck, {x: 2});
frozen.add(stuck);
const moving = new Query(world, {with: [position], without: [frozen], optional: [health]});
moving.forEach((id, rows) => {
  position.fields.x[rows[0]] += 1;
  if (rows[1] >= 0) health.fields.value[rows[1]] -= 1; // -1: this entity has no health
});
const results = new Uint32Array(world.capacity);
console.log(moving.run(results), frozen.has(stuck)); // 1 true
```

| `new Query` term | Default | Meaning |
| --- | --- | --- |
| `with` | required | An entity must have all of these; at least one |
| `without` | none | An entity must have none of these |
| `optional` | none | Never changes the match; `forEach` gives its row, or -1 |

`run(output)` writes the ids into your array. `forEach(visit)` passes the `with` rows, then the `optional` rows, in one reused `Int32Array`. It takes the match list first and looks rows up just before each call, so `visit` can add, remove and destroy; entities that stop matching are passed over, and new matches wait for the next call. A `Query` cannot run inside its own `forEach`; use a second one to nest. Tags store no field data, only the 8 bytes per world slot every component uses for its entity index.

## Systems and scheduler

`Schedule` (from `margoengine/ecs`, or `margoengine/ecs/schedule` alone) runs named systems in a dependable order. Each `update(delta)` runs the fixed phase, then the frame phase. A `fixed: true` system runs once per step the elapsed time pays for, so physics stays deterministic at any frame rate. Everything else runs once per update.

```ts
import {Schedule, World} from 'margoengine/ecs';
const world = new World(1024);
const position = world.component({x: Float32Array});
const velocity = world.component({x: Float32Array});
const entity = world.create();
position.add(entity, {x: 0});
velocity.add(entity, {x: 2});
const moving = new Uint32Array(world.capacity);
let paused = false;
const schedule = new Schedule({step: 1 / 60});
schedule.add('move', (time) => {
  const count = world.query([position, velocity], moving);
  for (let i = 0; i < count; i++) {
    const id = moving[i];
    position.fields.x[position.index(id)] += velocity.fields.x[velocity.index(id)] * time.delta;
  }
}, {fixed: true, when: () => !paused});
schedule.add('report', () => console.log(position.fields.x[position.index(entity)]), {after: ['move']});
schedule.update(1 / 30); // two fixed steps of move, then report once
```

| `new Schedule` option | Default | Meaning |
| --- | --- | --- |
| `step` | `1 / 60` | Seconds per fixed step |
| `maxSteps` | `8` | Most fixed steps in one update; the rest of a long stall is dropped and reported in `schedule.dropped` |

| `schedule.add` option | Default | Meaning |
| --- | --- | --- |
| `before`, `after` | none | Names of systems this one runs before or after, in the same phase; a frame system may also run `after` a fixed one |
| `when` | always | Run condition, asked before every run |
| `fixed` | `false` | Run in the fixed phase |

Systems receive `{delta, elapsed, tick, alpha, fixed}`: `delta` is the step in a fixed system and the frame time otherwise, `alpha` is the share of a step left in the accumulator, for blending the last two fixed states when drawing. The object is reused, so read it during the call. Order is `before` and `after`, then the order of `add`. `schedule.order()` lists the result. A missing name, a cycle, or a frame system ordered before a fixed one throws MargoError `'state'` from `order` or the next `update`. Systems are synchronous and run on the calling thread; a `Schedule` holds one step size, so use a second `Schedule` for a second rate.

## Script components

`Scripts` (from `margoengine/ecs/scripts`) puts behaviour on entities the way the script components of PlayCanvas and Needle do: a script type declares typed attributes and lifecycle hooks, and any number of instances attach to an entity. One registry belongs to one `World`; there are no globals. Hooks run with the instance as `this`, which carries `entity`, `world`, `attributes`, `state` (yours, kept across hot reload) and `enabled`.

```ts
import {Schedule, World} from 'margoengine/ecs';
import {Scripts, defineScript} from 'margoengine/ecs/scripts';
const world = new World(64);
const errors: unknown[] = [];
const scripts = new Scripts(world, {onError: (error) => errors.push(error)});
const spin = defineScript({
  name: 'spin',
  attributes: {
    speed: {type: 'number', default: 1, min: 0, max: 10},
    axis: {type: 'vec3', default: [0, 1, 0]},
    tint: {type: 'color', default: '#ff8800'},
  },
  initialize() { this.state.angle = 0; },
  update(dt) { this.state.angle += this.attributes.speed * dt; },
  onAttributeChange(name, value, previous) { console.log(name, previous, '->', value); },
});
scripts.register(spin);
const entity = world.create();
const instance = scripts.add(entity, spin, {values: {speed: 2}});
const schedule = new Schedule();
scripts.install(schedule); // frame system "scripts" and fixed system "scripts.fixed"
schedule.update(0.5);
instance.attributes.speed = 4; // validated; logs: speed 2 -> 4
console.log(instance.state.angle); // 1
// Hot reload: same instances, attribute values and state, no new initialize.
scripts.reload(defineScript({
  name: 'spin',
  attributes: {speed: {type: 'number', default: 1}, axis: {type: 'vec3'}},
  update(dt) { this.state.angle += this.attributes.speed * dt * 2; },
  swap(previous) { console.log('swapped from', previous.name); },
}));
schedule.update(0.5);
console.log(instance.state.angle, scripts.schema()[0].attributes.map((a) => a.name)); // 5 [ 'speed', 'axis' ]
scripts.dispose();
```

| Attribute `type` | Value | Options |
| --- | --- | --- |
| `number` | finite number, default 0 | `min`, `max` |
| `boolean`, `string` | default `false`, `''` | none |
| `enum` | one of `options`, default the first | `options` (required) |
| `vec2`, `vec3`, `vec4` | array of that many finite numbers, default zeros | `min`, `max` per element |
| `color` | `[r, g, b, a]` in 0..1, or `'#rgb'` / `'#rrggbb'`, default white | `min`, `max` (inside 0..1) |
| `entity`, `asset` | entity id or asset id string, default `null` | `assetKind` hint |

Every attribute also takes `default` and `title` (an inspector label). A bad default throws when the script is defined; a bad value throws `RangeError` naming the attribute when it is added or assigned. `scripts.schema()` returns every registered type's attributes as JSON-safe data for an inspector.

| Hook | When |
| --- | --- |
| `onEnable`, `initialize`, `postInitialize` | First `update`, `fixedUpdate` or `flush` after `add` while enabled: every `initialize` of the batch, then every `postInitialize` |
| `update(dt)`, `postUpdate(dt)` | Each `scripts.update(dt)`, every `update` before any `postUpdate`, ordered by `priority` then by `add` |
| `fixedUpdate(step)` | Each `scripts.fixedUpdate(step)` |
| `onEnable`, `onDisable` | `instance.enabled` changes; a disabled instance gets no update hooks |
| `onAttributeChange(name, value, previous)` | An attribute is assigned a different value after `initialize` |
| `destroy` | `scripts.remove`, `world.destroy(entity)` or dispose, after `onDisable` |
| `swap(previous)` | Hot reload, on the new type |

`scripts.reload(newType, {reinitialize})` swaps the implementation registered under that name. Instances stay with their attribute values (kept when the attribute still exists and is valid, else reset to the new default), `state`, enabled flag and order. `initialize` runs again only with `reinitialize: true`, after the old `onDisable` and `destroy`, with `state` cleared. An error thrown by a hook goes to `onError(error, {script, hook})` and the other scripts still run; without `onError` the pass finishes and throws one MargoError `'failed'` whose `cause` is the first error. `scripts.dispose()` (or `using`) destroys every instance.

Sources: the feature set follows the public documentation of PlayCanvas script components (attributes, initialize/postInitialize/update/postUpdate, enable/disable, swap for hot reload) and Needle Engine components; the code is written clean room from those feature names.

## Coroutines

`Coroutines` (from `@margoengine/ecs/coroutines`) runs multi-frame logic written as a generator, so a sequence reads top to bottom instead of as a state machine. `update(dt)` steps every running coroutine once; `install(schedule)` adds a frame system that does it. A bare `yield` waits one update, `yield 0.5` waits half a second, `yield promise` waits for a promise (a rejection is thrown into the generator at that `yield`), and `yield other` waits until another coroutine ends. `start(generator)` returns a `Coroutine` with `cancel()`, `active` and `done`; `run(generator)` is the async form and returns `done`, which resolves when the generator returns and rejects with an AbortError when it is cancelled. Cancelling runs the generator's `finally` blocks. Pass `{signal}` to cancel with an `AbortSignal`.

```ts
import {Schedule} from '@margoengine/ecs/schedule';
import {Coroutines} from '@margoengine/ecs/coroutines';

const coroutines = new Coroutines();
const schedule = new Schedule();
coroutines.install(schedule);
const log: string[] = [];
function* door() {
  log.push('open');
  yield 0.2; // seconds
  log.push('close');
}
const sequence = coroutines.run(door());
for (let i = 0; i < 30; i++) schedule.update(1 / 60);
await sequence;
console.log(log); // ['open', 'close']
const blink = coroutines.start((function* () { while (true) yield; })());
blink.cancel(); // blink.done rejects with an AbortError
coroutines.dispose();
```

A coroutine that throws goes to `onError(error, coroutine)` when you pass it, otherwise `update` rethrows a MargoError `'failed'` with the first error as `cause` after stepping the others. `update` throws a RangeError for a negative or non-finite `dt`, and a coroutine that yields a negative number gets one thrown at its `yield`. A script can start coroutines from its hooks and cancel them in `destroy`. The pattern follows the coroutine runners of other engines' public docs; the stepping is plain generator protocol.

## Change detection

`ChangeTracker` (from `margoengine/ecs`, or `margoengine/ecs/changes` alone) answers which entities gained, changed or lost one component since its last `clear()`.

```ts
import {ChangeTracker, World} from 'margoengine/ecs';
const world = new World(1024);
const health = world.component({value: Float32Array});
const tracker = new ChangeTracker(health);
const entity = world.create();
health.add(entity, {value: 100});
const results = new Uint32Array(world.capacity);
console.log(tracker.added(results)); // 1, results[0] is the entity
tracker.clear();
health.add(entity, {value: 90}); // seen
health.fields.value[health.index(entity)] = 80; // not seen by itself...
health.touch(entity); // ...until reported
console.log(tracker.changed(results)); // 1
tracker.clear();
world.destroy(entity);
console.log(tracker.removed(results)); // 1, results[0] is now a stale id
tracker.stop();
```

`fields` are plain typed arrays, so a direct write cannot be seen: call `component.touch(entity)` after one, or write through `component.add`. Results are net over the window: added then removed reports nothing, removed then added back is `changed`, added then written stays `added`. Each tracker keeps its own window, so systems can read at their own pace; call `clear()` when one is done, for example in a last system of a `Schedule`. `stop()`, or `using`, detaches a tracker. A tracker costs 24 bytes per world slot. To react at once instead of reading a window, push your own `{onAdd, onChange, onRemove}` onto `component.observers`; do not add or remove rows of that component from inside one.

## Object fields

`ObjectComponent` (from `margoengine/ecs/objects`) holds any JavaScript value, such as a string, an array, a callback or a whole object, beside packed numeric fields. Declare a value field with `objectField(create)`: `create` runs for every new row, so each row gets its own array or object, and without one the field starts `undefined`.

```ts
import {ChangeTracker, Query, World} from 'margoengine/ecs';
import {ObjectComponent, objectField} from 'margoengine/ecs/objects';
const world = new World(1024);
const unit = new ObjectComponent(world, {
  name: objectField(() => 'unit'),
  path: objectField((): number[][] => []), // a new array for every row
  target: objectField(), // undefined until set
  hp: Uint8Array,
});
const tracker = new ChangeTracker(unit);
const a = world.create();
const b = world.create();
unit.add(a, {name: 'scout', hp: 40});
unit.add(b, {target: a});
console.log(unit.fields.name[unit.index(b)], unit.fields.hp[unit.index(b)]); // unit 0
console.log(unit.fields.path[0] !== unit.fields.path[1]); // true
tracker.clear();
unit.fields.path[unit.index(a)].push([3, 4]); // not seen by itself...
unit.touch(a); // ...until reported
const results = new Uint32Array(world.capacity);
console.log(tracker.changed(results)); // 1
new Query(world, {with: [unit]}).forEach((id, rows) => {
  console.log(unit.fields.name[rows[0]]); // scout, then unit
});
world.destroy(a); // b moves to row 0; row 1's references are dropped
console.log(unit.index(b), unit.fields.name.length); // 0 1
tracker.stop();
```

An `ObjectComponent` is a component like any other: `Query`, `world.query`, `ChangeTracker`, `ReactiveQuery`, `RelationQuery`, `WorldSerializer` and `observers` take it, and `fields`, `index`, `has`, `add`, `touch` and `remove` work as on a numeric one. A value field is a plain array in `fields`, indexed with `component.index(entity)` like the typed arrays beside it, and the schema types each one from its factory, so `fields.name` reads as `string[]`.

- **Identity:** a stored value is the value you passed, never a copy: objects, functions and cycles keep their identity, and `add` does not check value fields at all. Numeric fields are checked as on any component, and an unknown field throws `RangeError`.
- **Atomic add:** every value is checked, and every factory of a new row run, before the row changes. A bad number, an unknown field or a factory that throws leaves the entity without a row (or its old row unchanged); a value you pass for a new row skips that field's factory.
- **Row lifetime:** removal moves the last row into the gap, value fields included, and shortens each value array, so a removed row's values are no longer held by the component and can be collected. Call `index(entity)` again after any removal.
- **Changes:** writing into a stored object (`path.push`) or into `fields` directly is invisible to trackers, as for numeric fields; call `touch(entity)` after, or write the field again through `add`, which reports a change.
- **References to entities:** a value field holding an entity id keeps that id after the entity is destroyed, and `world.alive(id)` tells you. For pairs that end with their entities, use `Relation`.

A value field holds a strong reference; `weakObjectField` below holds a weak one.

### Weak reference fields

`weakObjectField()` declares a field that holds a `WeakRef` to each row's value, so the component never keeps the value alive: once nothing else holds it, the garbage collector may take it and the row reads `undefined`. Use it for caches, back-pointers to scene objects and anything owned elsewhere.

```ts
import {World} from 'margoengine/ecs';
import {ObjectComponent, objectField, weakObjectField} from 'margoengine/ecs/objects';
const world = new World(64);
const view = new ObjectComponent(world, {
  node: weakObjectField<{name: string}>(), // owned by the scene graph, not by the ECS
  label: objectField(() => ''),
});
const scene = {name: 'crate'};
const e = world.create();
view.add(e, {node: scene, label: 'crate'});
console.log(view.fields.node[view.index(e)]?.name); // crate, while the scene still holds it
view.add(e, {node: undefined}); // clear it
console.log(view.fields.node[view.index(e)]); // undefined
```

- **Values:** an object, a function, an unregistered symbol or `undefined`. Anything else (a number, a string, a `Symbol.for` symbol) throws `TypeError`, from `add` before the row changes, from a factory before the row is made, and from a direct write into `fields`.
- **Reading:** `fields.node[row]` reads the value through `deref()`, so test for `undefined` each time you read; a value stays readable at least until the current task ends (ECMAScript keeps a `WeakRef` target alive for the rest of the job that made or read it).
- **Same rules as strong fields:** atomic add, row moves on removal, `touch` and change reports work as above. A weak field serializes the value it holds at that moment.

Sources: ECMA-262, 2021 edition, section 26.1 *WeakRef Objects* (https://tc39.es/ecma262/#sec-weak-ref-objects), from the TC39 WeakRefs proposal by D. Tribble, M. Miller, T. Schneidereit, S. Gunasekaran and D. Ehrenberg (https://github.com/tc39/proposal-weakrefs); B. Hayes, *Ephemerons: a new finalization mechanism*, OOPSLA 1997 (https://doi.org/10.1145/263698.263733); the Becsy `Type.weakObject` field documentation (https://lastolivegames.github.io/becsy/guide/architecture/components) as the rival feature matched.

## Relationships

`Relation` (from `margoengine/ecs`, or `margoengine/ecs/relations` alone) holds pairs of entities with a meaning you name. A pair goes from a source to a target and reads both ways.

```ts
import {Relation, World} from 'margoengine/ecs';
const world = new World(1024);
const childOf = new Relation(world, {exclusive: true, cascade: true, acyclic: true});
const owns = new Relation(world);
const ship = world.create();
const turret = world.create();
const barrel = world.create();
childOf.add(turret, ship);
childOf.add(barrel, turret);
owns.add(ship, barrel);
owns.add(ship, turret);
const results = new Uint32Array(world.capacity);
console.log(childOf.target(barrel) === turret); // true
console.log(childOf.sources(ship, results)); // 1: the children of ship
console.log(childOf.descendants(ship, results)); // 2: turret, then barrel
console.log(owns.targets(ship, results)); // 2
world.destroy(ship); // turret and barrel go with it; every pair ends
console.log(world.alive(barrel), owns.size); // false 0
```

| `new Relation` option | Default | Meaning |
| --- | --- | --- |
| `exclusive` | `false` | A source has at most one target; a new pair replaces the old one |
| `cascade` | `false` | Destroying a target destroys its sources, all the way down |
| `acyclic` | `false` | `add` throws `TypeError` for a pair that would close a loop |

`has`, `target`, `targets`, `sources`, `descendants` and `forEach` read pairs directly. Results go into your `Uint32Array`, oldest pair first, and `descendants` is breadth first, so parents come before children. Pairs of a destroyed entity always end. An `acyclic` add walks up from the target, so it costs the depth of the hierarchy. `stop()`, or `using`, ends all pairs and detaches from the world. Pairs live in Maps and Sets, not typed arrays: keep per-frame data in components.

## Relation queries

`RelationQuery` (from `margoengine/ecs/relation-query`) joins entities through `Relation` pairs: it finds sources by their components and their pairs, and gives back each pair's target and the target's component rows.

```ts
import {Relation, World} from 'margoengine/ecs';
import {RelationQuery} from 'margoengine/ecs/relation-query';
const world = new World(1024);
const position = world.component({x: Float32Array});
const fuel = world.component({litres: Float32Array});
const docked = world.tag();
const dockedAt = new Relation(world, {exclusive: true});
const likes = new Relation(world);
const station = world.create();
fuel.add(station, {litres: 500});
const moon = world.create();
const a = world.create();
const b = world.create();
position.add(a, {x: 1});
position.add(b, {x: 2});
dockedAt.add(a, station);
dockedAt.add(b, moon); // moon has no fuel
likes.add(a, station);
likes.add(a, moon);
// Ships with a position docked at something with fuel, and every target they like.
const refuel = new RelationQuery(world, {
  with: [position],
  without: [docked],
  relations: [{relation: dockedAt, with: [fuel]}, {relation: likes}],
});
const sources = new Uint32Array(world.capacity);
const at = new Uint32Array(world.capacity);
const liked = new Uint32Array(world.capacity);
console.log(refuel.run(sources, [at, liked])); // 2: a at station likes station, a at station likes moon
console.log(sources[0] === a, at[0] === station, liked[1] === moon); // true true true
refuel.forEach((ship, rows, targets, targetRows) => {
  fuel.fields.litres[targetRows[0]] -= 10; // targetRows: the with rows of each term, in order
  position.fields.x[rows[0]] += 1;
});
console.log(fuel.fields.litres[fuel.index(station)]); // 480
const atStation = new RelationQuery(world, {relations: [{relation: dockedAt, target: station}]});
console.log(atStation.run(sources), sources[0] === a); // 1 true
```

| Term | Default | Meaning |
| --- | --- | --- |
| `relations` | none | Required pair terms; a source must hold a pair of every term. A query needs one, or a `with` component |
| `optionalRelations` | none | Pair terms that never stop a match; an absent one gives `NO_TARGET` |
| `withoutRelations` | none | Pair terms a source must not match |
| `relations[i].relation` | required | A `Relation` of this world, or `'*'` for any of them |
| `relations[i].target` | `'*'` | One target id, or `'*'` for any target |
| `relations[i].with` | none | Components the target must have; their rows come back |
| `with` | none | Components the source must have |
| `without` | none | Components the source must not have |
| `optional` | none | Never changes the match; `forEach` gives its row, or -1 |

- **Products.** A source matches once for every combination of its pairs, one target per term, so a source with two
  matching `likes` pairs and one `dockedAt` pair appears twice. Sources come in the order of their first pair under
  the first term, and each term's targets oldest pair first. Two terms may name the same relation; each picks a target
  on its own, so the same target can fill both. The product is built in memory, so a source with many pairs under
  several wildcard terms costs their product.
- **`run(output, targets?)`** writes one source id per combination into `output`, and with `targets`, one
  `Uint32Array` per term, the target that term picked. It returns the count and throws `RangeError`, writing
  nothing, when an array is too short or `targets` does not hold one array per term.
- **`forEach(visit)`** calls `visit(source, rows, targets, targetRows, relations)` per combination: `rows` holds the source's
  `with` rows then its `optional` rows (-1 when absent), `targets` the picked targets in term order, and `targetRows`
  each term's `with` rows, the terms one after another. The arrays are reused between calls, so copy what you keep.
  It takes the matches first and checks each one again just before its call, so `visit` may add or remove pairs,
  components and entities: a combination that stopped matching (a pair gone, an entity destroyed, a component lost)
  is passed over, and new matches wait for the next call. It returns the number of calls made.
- **Nesting.** A query cannot run, or visit, inside its own `forEach` (MargoError `'state'`); use a second query.
- **Errors.** No required pair term and no `with` component, a relation or component of another world, or a target that is neither `'*'` nor a
  32-bit entity id throws `TypeError` at construction. An exact target that is destroyed simply matches nothing.

### Negated, optional and wildcard pair terms

`withoutRelations` leaves out a source with any matching pair, `optionalRelations` adds pair terms that never stop a match, and `relation: '*'` matches a pair of any relation of the world. A query needs at least one required pair term or one `with` component, which then supplies the sources.

```ts
import {Relation, World} from 'margoengine/ecs';
import {NO_TARGET, RelationQuery} from 'margoengine/ecs/relation-query';
const world = new World(1024);
const position = world.component({x: Float32Array});
const dockedAt = new Relation(world, {exclusive: true});
const orbits = new Relation(world);
const station = world.create();
const [a, b, c] = [world.create(), world.create(), world.create()];
for (const ship of [a, b, c]) position.add(ship, {x: 0});
dockedAt.add(a, station);
orbits.add(c, station);
const ids = new Uint32Array(world.capacity);
// Ships with a position that are docked nowhere.
const undocked = new RelationQuery(world, {with: [position], withoutRelations: [{relation: dockedAt}]});
console.log(undocked.run(ids)); // 2: b and c
// Anything with a pair to the station, whatever the relation; relations[0] says which one matched.
const near = new RelationQuery(world, {relations: [{relation: '*', target: station}]});
near.forEach((ship, rows, targets, targetRows, relations) => {
  console.log(ship === a ? 'a' : 'c', relations[0] === dockedAt ? 'docked' : 'orbiting');
}); // a docked, then c orbiting
// Every ship, with its dock when it has one.
const docks = new Uint32Array(world.capacity);
const all = new RelationQuery(world, {with: [position], optionalRelations: [{relation: dockedAt}]});
const n = all.run(ids, [docks]);
for (let i = 0; i < n; i++) console.log(docks[i] === NO_TARGET ? 'undocked' : 'docked'); // docked, undocked, undocked
```

- **Columns.** `targets` columns and `targetRows` hold the required terms, then the optional ones; `termCount` is
  their number. An optional term enumerates every matching pair like a required one; a source with none gets one
  match with target `NO_TARGET` (0xffffffff), target rows -1 and `relations[i]` undefined.
- **Negated terms** take the same `relation`, `target` and `with` as any pair term: a source is left out when it holds
  a pair of that relation to that target whose target has those components. In `forEach` a source that gains such a
  pair before its call is passed over.
- **Relation wildcard.** `relation: '*'` reads every `Relation` made on this world and not stopped, oldest first
  (`worldRelations(world)` from `margoengine/ecs/relations` lists them). A source with pairs of two relations to the
  same target matches once per relation.

Sources: E. F. Codd, *A relational model of data for large shared data banks*, CACM 13(6), 1970
(https://doi.org/10.1145/362384.362685), for the join and the anti-join a negated term is; S. Abiteboul, R. Hull and
V. Vianu, *Foundations of Databases*, Addison-Wesley 1995, chapter 15 (negation in Datalog, stratified and
safe: a negated term only filters sources already bound by a positive one); S. Mertens, the Flecs query manual
(https://www.flecs.dev/flecs/md_docs_2Queries.html), `Not` and `Optional` operators and `(*, target)` pairs; bitECS
0.4 `Not`, `Pair` and `Wildcard` (https://github.com/NateTheGreatt/bitECS/blob/main/docs/Intro.md), the rival matched.

## Engine bridge

`MeshBridge` (from `margoengine/ecs/engine`) copies a transform component to core meshes in one bulk step a frame, so systems work on packed arrays and never touch a mesh. It writes through `TransformWriter` from `@margoengine/scene/bulk`, an optional peer of this entry: `margoengine` includes it, and with the `@margoengine/*` packages install `@margoengine/scene` beside `@margoengine/ecs`.

```ts
import {createStage} from 'margoengine';
import {World} from 'margoengine/ecs';
import {MeshBridge, transformSchema} from 'margoengine/ecs/engine';
const stage = await createStage('#app');
const world = new World(1024);
const transform = world.component(transformSchema);
const bridge = new MeshBridge(transform, {disposeMeshes: true});
const entity = world.create();
bridge.link(entity, stage.box());
stage.onTick((delta) => {
  transform.fields.x[transform.index(entity)] += delta;
  bridge.sync();
});
```

| `new MeshBridge` option | Default | Meaning |
| --- | --- | --- |
| `disposeMeshes` | `false` | Dispose a linked mesh when its entity loses the component or is destroyed |

`transformSchema` is position `x y z`, quaternion `qx qy qz qw` and scale `sx sy sz`. A component may hold any of those three groups, whole; a mesh keeps its own values for a group the component lacks. `link(entity, mesh)` fills a new row from the mesh, so nothing jumps; a row made by hand needs `qw: 1` and a scale, or `sync` throws the mesh's RangeError. `sync()` takes one pass over the links to find what moved, then makes one `TransformWriter` write per changed group for each run of rows that changed, so a world where everything moves costs three writes and a world where nothing moves costs that pass alone. The checks and the result are those of the mesh's setters, `mesh.rotation` included, and a group the mesh already holds is left alone. The first `sync` after a link or unlink builds the writer again, about one pass over the links. A link ends with `unlink(entity)`, when the entity loses the component or is destroyed, or with `stop()`. A mesh disposed behind the bridge makes `sync` throw MargoError `'disposed'` rather than write to whichever mesh reuses its slot. Transforms are local to the mesh's parent; set hierarchies on the meshes with `setParent`.

Apache-2.0. Optional, tree-shakable package; core peer: ^0.1.0 || ^1.0.0.

Build and unit tests: npm test --workspace @margoengine/ecs

