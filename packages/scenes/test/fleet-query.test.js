// A fleet by query from library metadata (docs/vehicle-library.md, "Ships and fleets"): no list of files, the ships
// matched by kind, navy, era, class and tags; a query that finds nothing, or finds something that is not a ship, fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAssetManifest, resolveFleet } from '@margoengine/scenes/library';

const ship = (id, meta) =>
  parseAssetManifest(
    { format: 'margo-asset', version: 1, id, parts: [`${id}.glb`], meta: meta.kind === 'prop' ? meta : { spec: 'ship-spec.json', ...meta } },
    `ships/${id}/`,
  );
const library = [
  ship('north-carolina', { kind: 'battleship', owner: 'US', class: 'North Carolina', era: [1941, 1947] }),
  ship('iowa', { kind: 'battleship', owner: 'US', class: 'Iowa', era: [1943, 1992], skins: ['measure-22'] }),
  ship('dreadnought', { kind: 'battleship', owner: 'UK', era: [1906, 1919] }),
  ship('yorktown', { kind: 'carrier', owner: 'US', era: [1937, 1942] }),
  ship('fletcher', { kind: 'destroyer', owner: 'US', class: 'Fletcher', hull: 'DD-445', era: [1942, 1971], tags: ['twin-stack'] }),
  ship('buoy', { kind: 'prop' }),
];

test('the vehicle library example resolves to two battleships, a carrier and six screening destroyers', () => {
  const fleet = resolveFleet(
    {
      fleet: [
        { find: { kind: 'battleship', navy: 'US', era: [1939, 1945] }, count: 2 },
        { kind: 'carrier', count: 1 },
        { kind: 'destroyer', count: 6, role: 'screen' },
      ],
    },
    library,
  );
  assert.deepEqual(
    fleet.map((s) => s.manifest.id),
    ['north-carolina', 'iowa', 'yorktown', ...Array(6).fill('fletcher')],
  );
  assert.deepEqual(
    fleet.map((s) => s.role),
    ['guide', 'main', 'main', ...Array(6).fill('screen')],
  );
  assert.deepEqual(fleet.at(-1), { ...fleet.at(-1), entry: 2, copy: 5 });
  // The UK's Dreadnought (1906 to 1919) is outside the era, and not the US navy.
  assert.ok(!fleet.some((s) => s.manifest.id === 'dreadnought'));
});

test('a named guide, a skin, tags and a plain kind', () => {
  const fleet = resolveFleet(
    [{ kind: 'destroyer', tags: ['twin-stack'], count: 2 }, { kind: 'battleship', class: 'Iowa', role: 'guide', skin: 'measure-22' }],
    library,
  );
  assert.deepEqual(
    fleet.map((s) => [s.manifest.id, s.role, s.skin]),
    [
      ['fletcher', 'main', undefined],
      ['fletcher', 'main', undefined],
      ['iowa', 'guide', 'measure-22'],
    ],
  );
  assert.equal(resolveFleet(['carrier'], library)[0].manifest.id, 'yorktown');
});

test('fails closed, naming the entry', () => {
  assert.throws(() => resolveFleet([{ kind: 'submarine' }], library), /Fleet entry 0 .*matches no ship/);
  assert.throws(() => resolveFleet([{ kind: 'prop' }], library), /buoy, a prop, not a ship/);
  assert.throws(() => resolveFleet([{ kind: 'battleship', navy: 'US', era: [1995, 2000], count: 2 }, 'carrier'], library), /Fleet entry 0/);
  assert.throws(() => resolveFleet([{ kind: 'battleship', count: 0 }], library), /count must be 1 or more/);
  assert.throws(() => resolveFleet([{ kind: 'battleship', speed: 3 }], library), /unknown key "speed"/);
  assert.throws(() => resolveFleet([{ find: { kind: 'carrier' }, kind: 'carrier' }], library), /find or inline, not both/);
  assert.throws(() => resolveFleet([{ kind: 'battleship', navy: 'US', skin: 'measure-22' }], library), /north-carolina has no skin/);
  assert.throws(() => resolveFleet([{ kind: 'destroyer', role: 'screen' }], library), /needs a guide that is not a screen ship/);
  assert.throws(() => resolveFleet({ fleet: [] }, library), /at least one entry/);
});

test('a ship is found by her hull number, and a ship manifest without her spec is refused', () => {
  const [one] = resolveFleet([{ kind: 'destroyer', hull: 'DD-445' }], library);
  assert.equal(one.manifest.id, 'fletcher');
  assert.equal(one.meta.hull, 'DD-445');
  assert.throws(() => resolveFleet([{ hull: 'DD-446' }], library), /matches no ship/);
  assert.throws(
    () => parseAssetManifest({ format: 'margo-asset', version: 1, id: 'kidd', parts: ['kidd.glb'], meta: { kind: 'destroyer', hull: 'DD-661' } }),
    /meta.spec undefined is not given: a ship \(destroyer\) needs her margo-ship-spec/,
  );
  assert.throws(
    () => parseAssetManifest({ format: 'margo-asset', version: 1, id: 'kidd', parts: ['kidd.glb'], meta: { kind: 'destroyer', hull: '' , spec: 's.json' } }),
    /meta.hull "" is not a non-empty string/,
  );
});
