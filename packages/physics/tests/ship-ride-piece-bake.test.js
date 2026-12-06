// A ride bake keeps a ship that breaks (`bakeRide`, `RideBake.shipPieces`): a made-up 100 m barge of 6 mm plate, holed on
// both sides of a midship hold at 3 s, sags until her midship breaks (about 13.5 s). The bake records her stern piece on her
// own body and the bow piece on a body of its own from the frame the break made it; a replay gives each piece where a live
// ride of the same inputs has it, bit for bit at the frames on the 60 Hz grid, and the bytes give the same replay back.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { SpectralSea } from '../dist/sea.js';
import { ShipRide, bakeRide, decodeRideBake, encodeRideBake } from '../dist/ship-ride.js';

await Physics.load();
const IDX = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
const box = (a, b) => ({
  vertices: [a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]],
  indices: IDX,
});
const corners = [[5, 0], [-5, 0], [-5, 6], [5, 6]];
const section = {
  frameSpacing: 0.9,
  panels: corners.map((start, i) => ({ name: `side ${i}`, start, end: corners[(i + 1) % 4], thickness: 0.006, source: { kind: 'stated', note: 'a made-up barge' } })),
};
const ride = () =>
  ShipRide.create({
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea: new SpectralSea({ waves: { frequencies: Float64Array.of(0.03), directions: Float64Array.of(0), energy: Float64Array.of(0), depth: Infinity, density: 1025 } }),
    hullSolver: { slamming: false },
    ships: [
      {
        model: [box([-50, -4, -5], [50, 2, 5])],
        draft: 4,
        depth: 6,
        heading: 90,
        speed: 0,
        position: [0, 0],
        metacentricHeight: 1,
        girder: { section, directions: 4, steps: 10 },
        compartments: [{ name: 'hold', mesh: box([-15, -2.9, -4.8], [15, 1.9, 4.8]) }],
        openings: [
          { from: 'hold', to: 'outside', centre: [0, -2.5, -4.8], normal: [0, 0, -1], width: 2, height: 1.5, opens: 3 },
          { from: 'hold', to: 'outside', centre: [0, -2.5, 4.8], normal: [0, 0, 1], width: 2, height: 1.5, opens: 3 },
          { from: 'hold', to: 'outside', centre: [5, 1.9, 0], normal: [0, 1, 0], width: 1, height: 1 },
        ],
      },
    ],
  });
const FRAMES = 24 * 17;

test('a bake keeps a ship that breaks: each piece replays where a live ride has it, and its bytes replay the same', async () => {
  const bake = bakeRide(await ride(), { frames: FRAMES, deck: true });
  assert.ok(bake.pieces, 'she broke inside the bake');
  const [whole, broken] = bake.pieces.events;
  assert.deepEqual(whole, { frame: 0, ship: 0, pieces: [] }, 'whole at the start');
  assert.equal(broken.ship, 0);
  assert.equal(broken.pieces.length, 2, 'two pieces');
  assert.equal(broken.pieces[0].body, 0, 'the stern piece is her own body');
  assert.equal(broken.pieces[1].body, 1, 'the bow its own');
  assert.equal(broken.pieces[0].to, broken.pieces[1].from, 'cut at one station');
  const at = broken.frame / 24;
  assert.ok(at > 10 && at < 16, `broken at ${at} s`);
  assert.deepEqual(bake.shipPieces(0, at - 1 / 24), [], 'whole the frame before');

  // A live ride of the same inputs, read at every even frame (on the 60 Hz grid) past the break.
  const live = await ride();
  for (let f = broken.frame + (broken.frame % 2); f < FRAMES; f += 2) {
    const t = f / 24;
    live.advance(t);
    const want = live.pieces(0),
      got = bake.shipPieces(0, t);
    assert.equal(got.length, want.length, `pieces at ${t} s`);
    got.forEach((p, k) => {
      assert.deepEqual(p.position, [...want[k].body.position], `piece ${k} at ${t} s`);
      assert.deepEqual(p.rotation, [...want[k].body.rotation], `piece ${k} turn at ${t} s`);
      assert.equal(p.from, want[k].from);
      assert.deepEqual(p.model, live.modelPose(0, want[k].body.position, want[k].body.rotation));
    });
  }
  // Each piece keeps her body frame, so at the break the two poses are one; after it each moves on its own.
  const [s0, s1] = bake.shipPieces(0, at),
    [e0, e1] = bake.shipPieces(0, FRAMES / 24),
    apart = (a, b) => Math.hypot(...a.position.map((v, j) => v - b.position[j])) + (1 - Math.abs(a.rotation.reduce((d, v, j) => d + v * b.rotation[j], 0)));
  assert.ok(apart(s0, s1) < 0.01, `one pose at the break (a frame after its step): ${apart(s0, s1)}`);
  assert.ok(apart(e0, e1) > 0.1, `two poses after it: ${apart(e0, e1)}`);

  for (const k of [0, 1]) assert.ok(bake.pieceDeck(0, k, at + 0.5), `piece ${k} keeps its own deck water`);
  const back = decodeRideBake(encodeRideBake(bake), await ride());
  for (const t of [at - 0.5, at, at + 0.37, FRAMES / 24 - 0.1]) {
    assert.deepEqual(back.shipPieces(0, t), bake.shipPieces(0, t), `the bytes replay the pieces at ${t} s`);
    for (const k of [0, 1]) assert.deepEqual(back.pieceDeck(0, k, t), bake.pieceDeck(0, k, t), `and their decks at ${t} s`);
    assert.deepEqual(back.deck(0, t), bake.deck(0, t));
  }
});
