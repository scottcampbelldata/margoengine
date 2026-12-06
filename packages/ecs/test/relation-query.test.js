import assert from 'node:assert/strict';
import test from 'node:test';
import { World, Relation } from '../dist/index.js';
import { RelationQuery } from '../dist/relation-query.js';

test('exact targets and wildcard pairs compose with source filters and return target rows', () => {
  const w = new World(10),
    childOf = new Relation(w),
    p = w.component({ x: Float32Array }),
    blocked = w.tag(),
    extra = w.tag();
  const a = w.create(),
    b = w.create(),
    c = w.create(),
    parent = w.create(),
    other = w.create();
  for (const [e, x] of [
    [a, 1],
    [b, 2],
    [c, 3],
    [parent, 4],
    [other, 5],
  ])
    p.add(e, { x });
  childOf.add(a, parent);
  childOf.add(a, other);
  childOf.add(b, parent);
  childOf.add(c, parent);
  blocked.add(c);
  extra.add(a);
  const terms = {
    with: [p],
    without: [blocked],
    optional: [extra],
    relations: [{ relation: childOf, target: parent, with: [p] }],
  };
  const q = new RelationQuery(w, terms),
    rows = [];
  terms.with.length = 0;
  q.forEach((e, r, t, tr) => rows.push([e, [...r], [...t], [...tr]]));
  assert.deepEqual(rows, [
    [a, [0, 0], [parent], [3]],
    [b, [1, -1], [parent], [3]],
  ]);
  const wildcard = new RelationQuery(w, {
    relations: [{ relation: childOf, target: '*', with: [p] }],
    without: [blocked],
  });
  const ids = new Uint32Array(3),
    targets = new Uint32Array(3);
  assert.equal(wildcard.run(ids, [targets]), 3);
  assert.deepEqual([...ids], [a, a, b]);
  assert.deepEqual([...targets], [parent, other, parent]);
  assert.throws(() => wildcard.run(new Uint32Array(2)), /small/);
  assert.throws(() => wildcard.run(ids, []), /column/);
  w.destroy(parent);
  assert.equal(wildcard.run(ids, [targets]), 1);
  assert.equal(targets[0], other);
});

test('multiple wildcard terms enumerate every combination without losing exclusive replacement', () => {
  const w = new World(6),
    likes = new Relation(w),
    eats = new Relation(w),
    parent = new Relation(w, { exclusive: true });
  const a = w.create(),
    b = w.create(),
    c = w.create(),
    d = w.create(),
    e = w.create();
  likes.add(a, b);
  likes.add(a, c);
  eats.add(a, d);
  eats.add(a, e);
  parent.add(a, b);
  parent.add(a, c);
  const q = new RelationQuery(w, { relations: [{ relation: likes }, { relation: eats }, { relation: parent }] });
  const found = [];
  q.forEach((s, r, t) => found.push([s, ...t]));
  assert.deepEqual(found, [
    [a, b, d, c],
    [a, b, e, c],
    [a, c, d, c],
    [a, c, e, c],
  ]);
});

test('iteration snapshots tuples but resolves live rows and refuses reentrancy', () => {
  const w = new World(6),
    relation = new Relation(w),
    p = w.component({ x: Float32Array });
  const a = w.create(),
    b = w.create(),
    c = w.create(),
    target = w.create();
  for (const e of [a, b, c, target]) p.add(e);
  relation.add(a, target);
  relation.add(b, target);
  const q = new RelationQuery(w, { with: [p], relations: [{ relation, with: [p] }] });
  const found = [];
  q.forEach((e) => {
    found.push(e);
    assert.throws(() => q.run(new Uint32Array(8)), /visiting/);
    relation.remove(b, target);
    relation.add(c, target);
    p.remove(target);
  });
  assert.deepEqual(found, [a]);
  assert.equal(q.run(new Uint32Array(8)), 0);
  p.add(target);
  q.forEach((e, r, t, tr) => {
    assert.equal(tr[0], p.index(target));
    if (e === a) p.remove(b);
  });
  assert.throws(
    () =>
      q.forEach(() => {
        throw new TypeError('visit');
      }),
    /visit/,
  );
  assert.equal(q.run(new Uint32Array(8)), 2);
  const foreign = new World(2);
  assert.throws(() => new RelationQuery(w, { relations: [] }), /Invalid/);
  assert.throws(() => new RelationQuery(w, { relations: [{ relation: new Relation(foreign) }] }), /Invalid/);
  assert.throws(() => new RelationQuery(w, { relations: [{ relation, target: -1 }] }), /Invalid/);
  assert.throws(() => new RelationQuery(w, { relations: [{ relation, with: [foreign.tag()] }] }), /Invalid/);
});

test('negated and optional pair terms and the relation wildcard (KB-ECS-RELQUERY1)', async () => {
  const { NO_TARGET } = await import('../dist/relation-query.js');
  const w = new World(16),
    dockedAt = new Relation(w, { exclusive: true }),
    orbits = new Relation(w),
    position = w.component({ x: Float32Array }),
    port = w.tag();
  const s1 = w.create(),
    s2 = w.create(),
    s3 = w.create(),
    station = w.create(),
    planet = w.create();
  for (const e of [s1, s2, s3]) position.add(e, { x: e });
  port.add(station);
  dockedAt.add(s1, station);
  orbits.add(s2, planet);
  orbits.add(s3, station);
  const ids = new Uint32Array(16);
  // Ships with a position that are docked nowhere: a negated pair term with only a with component as the source.
  const undocked = new RelationQuery(w, { with: [position], withoutRelations: [{ relation: dockedAt }] });
  assert.equal(undocked.run(ids), 2);
  assert.deepEqual([...ids.subarray(0, 2)].sort(), [s2, s3].sort());
  // A negated term with an exact target and target components.
  const notAtPort = new RelationQuery(w, {
    with: [position],
    withoutRelations: [{ relation: '*', target: station, with: [port] }],
  });
  assert.equal(notAtPort.run(ids), 1);
  assert.equal(ids[0], s2);
  // Any pair targeting the station, whatever the relation.
  const toStation = new RelationQuery(w, { relations: [{ relation: '*', target: station }] });
  const seen = [];
  assert.equal(
    toStation.forEach((source, rows, targets, targetRows, relations) => seen.push([source, relations[0]])),
    2,
  );
  assert.deepEqual(
    seen.sort((x, y) => x[0] - y[0]),
    [
      [s1, dockedAt],
      [s3, orbits],
    ],
  );
  // Optional pair terms: every pair enumerated, absent ones give NO_TARGET and target rows -1.
  const docking = new RelationQuery(w, { with: [position], optionalRelations: [{ relation: dockedAt, with: [port] }] });
  const columns = [new Uint32Array(16)];
  assert.equal(docking.termCount, 1);
  assert.equal(docking.run(ids, columns), 3);
  const byShip = new Map([...ids.subarray(0, 3)].map((id, i) => [id, columns[0][i]]));
  assert.equal(byShip.get(s1), station);
  assert.equal(byShip.get(s2), NO_TARGET);
  const rowsSeen = new Map();
  docking.forEach((source, rows, targets, targetRows, relations) =>
    rowsSeen.set(source, [targets[0], targetRows[0], relations[0]]),
  );
  assert.deepEqual(rowsSeen.get(s1), [station, port.index(station), dockedAt]);
  assert.deepEqual(rowsSeen.get(s3), [NO_TARGET, -1, undefined]);
  // Required then optional columns, and a source that gains an excluded pair mid-visit is passed over.
  const mixed = new RelationQuery(w, {
    relations: [{ relation: orbits }],
    optionalRelations: [{ relation: dockedAt }],
    withoutRelations: [{ relation: dockedAt, target: planet }],
  });
  const visited = [];
  assert.equal(
    mixed.forEach((source) => {
      visited.push(source);
      dockedAt.add(source === s2 ? s3 : s2, planet);
    }),
    1,
  );
  assert.equal(visited.length, 1);
  // A stopped relation leaves the wildcard.
  orbits.stop();
  assert.equal(toStation.run(ids), 1);
  assert.throws(() => new RelationQuery(w, { withoutRelations: [{ relation: dockedAt }] }), /Invalid/);
  assert.throws(() => new RelationQuery(w, { with: [position], optionalRelations: [{ relation: 7 }] }), /Invalid/);
  assert.throws(() => new RelationQuery(w, { relations: [{ relation: '*', target: -2 }] }), /Invalid/);
});
