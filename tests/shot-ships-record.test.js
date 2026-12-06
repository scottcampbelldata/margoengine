// The floating ships of a shot's measure (tools/shot/ships-record.mjs, shot.page.ships and shot.page.sea): a ship's
// keel at its draft under the waterline, carried by her pitch, and the sea over it, as a rules gate judges open water.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readShips } from '../tools/shot/ships-record.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';
import { Floater } from '../packages/water/dist/ships.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
function page(values, fn) {
  globalThis.__margoShot = { get: (name) => name.split('.').reduce((o, k) => o?.[k], values) };
  try {
    return fn();
  } finally {
    delete globalThis.__margoShot;
  }
}

test('a level ship: her keel lies her draft under the waterline at bow, amidships and stern, under the sea', () => {
  const floater = {
    hull: { length: 200, beam: 20, draft: 8 },
    position: [10, 0.5, -4],
    heading: 90,
    pitch: 0,
    roll: 0,
    aground: false,
  };
  const [ship] = page({ fitz: { ships: [{ name: 'laker', floater }], sea: () => 0.25 } }, () =>
    readShips({ ships: 'fitz.ships', sea: 'fitz.sea' }),
  );
  assert.equal(ship.name, 'laker');
  assert.equal(ship.draft, 8);
  assert.deepEqual(
    ship.keel.map((k) => k.along),
    [90, 0, -90],
  );
  // heading 90 is +X: the bow keel station is 90 m along +X
  close(ship.keel[0].point[0], 100);
  close(ship.keel[0].point[2], -4);
  for (const k of ship.keel) {
    close(k.point[1], 0.5 - 8);
    assert.equal(k.sea, 0.25);
  }
});

test('a pitched ship: the bow keel rises and the stern keel sinks by the pitch', () => {
  const p = 0.03,
    floater = { hull: { length: 200, beam: 20, draft: 8 }, position: [0, 0, 0], heading: 0, pitch: p, roll: 0 };
  const [ship] = page({ s: () => [{ name: 'a', floater }] }, () => readShips({ ships: 's', sea: null }));
  close(ship.keel[0].point[1], 90 * Math.sin(p) - 8 * Math.cos(p));
  close(ship.keel[2].point[1], -90 * Math.sin(p) - 8 * Math.cos(p));
  assert.equal(ship.keel[1].sea, null);
});

test('a real Floater reads as the water package floats it', () => {
  const floater = new Floater({ hull: { length: 222, beam: 22.9, draft: 8.2 }, heading: 141 });
  floater.update({ sample: () => ({ height: 0.4 }) }, 0);
  const [ship] = page({ ships: [{ name: 'Edmund Fitzgerald', floater }], sea: () => 0.4 }, () =>
    readShips({ ships: 'ships', sea: 'sea' }),
  );
  close(ship.waterline[1], 0.4);
  close(ship.keel[1].point[1], 0.4 - 8.2);
});

test('a page value that is not ships, or a sea that is not a function, fails naming the page key', () => {
  assert.throws(() => page({ s: 3 }, () => readShips({ ships: 's', sea: null })), /s is not an array/);
  assert.throws(
    () => page({ s: [{ name: 'x' }] }, () => readShips({ ships: 's', sea: null })),
    /s\[0\] has no Floater/,
  );
  const floater = { hull: { length: 1, beam: 1, draft: 1 }, position: [0, 0, 0], heading: 0, pitch: 0, roll: 0 };
  assert.throws(
    () => page({ s: [{ floater }], w: 2 }, () => readShips({ ships: 's', sea: 'w' })),
    /w is not a function/,
  );
  assert.throws(
    () => page({ s: [{ floater }], w: () => NaN }, () => readShips({ ships: 's', sea: 'w' })),
    /must give metres/,
  );
});

test('shot.page.sea and shot.page.ships are dotted page names, and sea never sits beside a ground', () => {
  const file = (page) => ({
    format: 'margo-cutscene',
    version: 1,
    duration: 1,
    tracks: [{ type: 'camera', id: 'camera', keys: [{ time: 0, position: [0, 3, 0], target: [0, 0, 10] }] }],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 'x',
      seconds: 1,
      page: { path: 'a/b.html', engine: 'x.engine', ...page },
    },
  });
  parseShot(file({ sea: 'fitz.sea', ships: 'fitz.ships', seaDepth: 'fitz.seaDepth' }));
  // Ships on open water need the depths the drawn-sea guard reads (tools/shot/sea-waterline.js), or none is checked.
  assert.throws(() => parseShot(file({ sea: 'fitz.sea', ships: 'fitz.ships' })), /shot\.page\.seaDepth.*required/);
  assert.throws(() => parseShot(file({ seaDepth: 'fitz.seaDepth' })), /shot\.page\.seaDepth/);
  assert.throws(
    () => parseShot(file({ sea: 'fitz.sea', ships: 'fitz.ships', seaDepth: 'x => 0' })),
    /shot\.page\.seaDepth/,
  );
  assert.throws(() => parseShot(file({ sea: 'x => 0' })), /shot\.page\.sea/);
  assert.throws(() => parseShot(file({ ships: 4 })), /shot\.page\.ships/);
  assert.throws(() => parseShot(file({ sea: 'fitz.sea', ground: 'fitz.ground' })), /shot\.page\.sea/);
});

// KB-SHOT-KEELSTATIONS1: page.evaluate sends readShips' source alone, so a module binding it read (KEEL_STATIONS) threw
// "KEEL_STATIONS is not defined" in every real page and no measure carried a ships record.
test('readShips runs from its source alone, as page.evaluate sends it, with the exported stations', async () => {
  const { KEEL_STATIONS } = await import('../tools/shot/ships-record.mjs');
  const alone = new Function(`return (${readShips.toString()})`)();
  const floater = {
    hull: { length: 200, beam: 20, draft: 8 },
    position: [0, 0, 0],
    heading: 0,
    pitch: 0,
    roll: 0,
    aground: false,
  };
  const [ship] = page({ s: [{ name: 'a', floater }] }, () => alone({ ships: 's', sea: null }));
  assert.deepEqual(
    ship.keel.map((k) => k.along / 200),
    KEEL_STATIONS,
  );
});
