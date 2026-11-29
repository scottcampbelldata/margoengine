// BREAK-05: a ball glancing off water or ground. Birkhoff's critical angle off water (18 degrees / sqrt(sigma), which
// Johnson and Reid's firings of 1975 bear out), Roberts' gunnery rules for water and firm ground (held out), a shot
// straight down against the penetration law, no gain of energy across the range, and the refusals. The fast tier:
// the critical angle in closed form against the glance law, and the glance law's rings in closed form against its
// midpoint rule.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLAY,
  GRAVELLY_EARTH,
  MADE_EARTH,
  OAK,
  SEA_WATER,
  SETTLED_EARTH,
  WATER,
  passage,
  penetration,
  residualSpeed,
  ricochet,
  ricochetAngle,
} from '../dist/ballistics.js';

const rad = Math.PI / 180;
const ball = (sigma, diameter) => ({ mass: (sigma * 1000 * Math.PI * diameter ** 3) / 6, diameter });
// The Ordnance Manual's 24-pounder shot: 24.25 lb, 5.68 in.
const SHOT_24 = { mass: 24.25 * 0.45359237, diameter: 5.68 * 0.0254 };

test("off water a ball bounds below Birkhoff's 18 degrees / sqrt(specific gravity), whatever its size and speed", () => {
  // Aluminium, steel and lead. The rule is Birkhoff's own closed estimate of this integral; 5% covers the two.
  for (const sigma of [2.7, 7.8, 11.3]) {
    const critical = ricochetAngle(WATER, ball(sigma, 0.0127), 200, 0) / rad;
    const rule = 18 / Math.sqrt(sigma);
    assert.ok(
      Math.abs(critical / rule - 1) < 0.05,
      `sigma ${sigma}: ${critical.toFixed(2)} deg for ${rule.toFixed(2)}`,
    );
    // Without gravity nothing sets a scale: a cannon ball at another speed turns at the same angle.
    const big = ricochetAngle(WATER, ball(sigma, 0.15), 450, 0) / rad;
    assert.ok(Math.abs(big - critical) < 2e-3, `sigma ${sigma}: ${big} and ${critical}`);
  }
  // Each side of the angle.
  const steel = ball(7.8, 0.0127);
  assert.equal(ricochet(WATER, steel, 200, 5 * rad).kind, 'ricochet');
  const sunk = ricochet(WATER, steel, 200, 9 * rad);
  assert.equal(sunk.kind, 'buried');
  assert.ok(sunk.speed > 0 && sunk.speed < 200 && sunk.angle < 0 && sunk.depth >= 0.0127);
});

test("Roberts' rules (held out): iron shot bounds on water at 4 and 5 degrees, on firm ground at 10", () => {
  // "The projectile which falls on ground of ordinary firmness at an angle not greater than 10 degrees, or upon water
  // at 4 or 5 degrees, will make one or more bounds" (Hand-book of Artillery, part on ricochet, question 1).
  for (const speed of [100, 250, 400, 525]) {
    for (const angle of [1, 4, 5]) {
      const r = ricochet(SEA_WATER, SHOT_24, speed, angle * rad);
      assert.equal(r.kind, 'ricochet', `water, ${speed} m/s, ${angle} deg`);
      // It leaves flatter than it came, and slower.
      assert.ok(r.angle > 0 && r.angle < angle * rad && r.speed < speed && r.speed > 0.7 * speed, JSON.stringify(r));
    }
    // Past the critical angle (7 degrees for iron) it goes under.
    assert.equal(ricochet(SEA_WATER, SHOT_24, speed, 9 * rad).kind, 'buried', `water, ${speed} m/s, 9 deg`);
    // Ground of ordinary firmness: an old parapet's settled earth. Ricochet fire uses two thirds to one eighth of
    // the charge (his question 12), so the full charge's 525 m/s at 100 yards is not asked to bound at 10 degrees.
    for (const angle of speed > 400 ? [3, 6] : [3, 6, 10])
      assert.equal(ricochet(SETTLED_EARTH, SHOT_24, speed, angle * rad).kind, 'ricochet', `earth, ${speed}, ${angle}`);
  }
  // His flattened ricochet (6 degrees and under) is for great speeds and his curvated one (10 to 12) for small:
  // the angle a shot still bounds at falls as its speed rises.
  const slow = ricochetAngle(SETTLED_EARTH, SHOT_24, 100),
    fast = ricochetAngle(SETTLED_EARTH, SHOT_24, 525);
  assert.ok(
    slow > 12 * rad && fast > 9.5 * rad && fast < 10 * rad && fast < slow,
    `${slow / rad} and ${fast / rad} deg`,
  );
});

test('a shot straight into the ground stops near the depth of the penetration law', () => {
  for (const [m, speed] of [
    [SETTLED_EARTH, 400],
    [CLAY, 200],
    [OAK, 500],
  ]) {
    const r = ricochet(m, SHOT_24, speed, Math.PI / 2, 0);
    const { depth } = penetration(m, SHOT_24, speed);
    assert.equal(r.kind, 'buried');
    assert.equal(r.speed, 0);
    // The law counts the ball as buried to its great circle from the face on; here the first radius meets less of
    // the medium, so the nose ends up to a diameter deeper, and never shallower.
    assert.ok(r.depth > depth && r.depth < depth + 2 * SHOT_24.diameter, `${m.name}: ${r.depth} for ${depth}`);
    assert.ok(Math.abs(r.travel) < 1e-9);
  }
});

test('across the range nothing is NaN, no bound gains energy, and the same strike gives the same bits', () => {
  let bounds = 0;
  for (const m of [WATER, SEA_WATER, CLAY, MADE_EARTH, SETTLED_EARTH, GRAVELLY_EARTH, OAK])
    for (const shot of [ball(7.03, 0.01), SHOT_24, ball(2.5, 1), ball(11.3, 0.3)])
      for (const speed of [5, 60, 300, 1000])
        for (const angle of [0.2, 2, 8, 20, 45, 90]) {
          const r = ricochet(m, shot, speed, angle * rad);
          for (const k of ['speed', 'angle', 'depth', 'travel', 'time'])
            assert.ok(Number.isFinite(r[k]), `${k} ${r[k]}`);
          // A bound leaves at the height it came in at; a ball going under has fallen at most its depth.
          const fall = r.kind === 'ricochet' ? 0 : 2 * 9.80665 * r.depth;
          assert.ok(r.speed * r.speed <= speed * speed + fall && r.depth >= 0 && r.time > 0, JSON.stringify(r));
          if (r.kind === 'ricochet') bounds++;
        }
  assert.ok(bounds > 150 && bounds < 500, `${bounds} of 672 strikes bound`);
  assert.deepEqual(ricochet(SEA_WATER, SHOT_24, 300, 4 * rad), ricochet(SEA_WATER, SHOT_24, 300, 4 * rad));
  // Water has no strength: a ball is never stopped by the penetration law, only slowed.
  assert.equal(penetration(WATER, SHOT_24, 300).depth, Number.POSITIVE_INFINITY);
  assert.deepEqual(penetration(WATER, SHOT_24, 0), { depth: 0, time: 0 });
  const slowed = residualSpeed(WATER, SHOT_24, 300, 2);
  assert.ok(slowed > 0 && slowed < 300);
});

test('a grazing ball skims, rolls or planes to its end in bounded steps, however far it goes', () => {
  // These threw past 200,000 steps when a step was a fiftieth of the radius along the path (KB: the skim throw).
  const light = { mass: 0.5, diameter: 0.2 };
  const planed = ricochet(WATER, SHOT_24, 100, 0.01 * rad);
  // On water it planes until the water can no longer hold its weight, and goes under still moving.
  assert.equal(planed.kind, 'buried');
  assert.ok(planed.speed > 0 && planed.speed < 100 && planed.angle < 0 && planed.travel > 10, JSON.stringify(planed));
  for (const [m, shot] of [
    [SETTLED_EARTH, light],
    [OAK, SHOT_24],
  ]) {
    // On ground it rolls in the furrow it ploughs, and stops.
    const rolled = ricochet(m, shot, 10, 0.01 * rad);
    assert.ok(
      rolled.kind === 'buried' && rolled.speed === 0 && rolled.travel > 0.1,
      `${m.name}: ${JSON.stringify(rolled)}`,
    );
    assert.ok(rolled.depth > 0 && rolled.depth < shot.diameter / 2, `${m.name}: it rides in its furrow`);
  }
  // The air, given, shortens the plane and never lengthens it.
  const aired = ricochet(WATER, SHOT_24, 100, 0.01 * rad, 9.80665, 1e-3);
  assert.ok(aired.travel < planed.travel, `${aired.travel} against ${planed.travel}`);
  // Across the corners of the range, with the strongest and weakest media allowed: finite, no gain, and a few tens
  // of thousands of steps at most (the slowest strike on the hardest ground settles in the most).
  const media = [WATER, OAK, { name: 'hard', strength: 1e10, inertia: 1e5 }, { name: 'soft', strength: 1, inertia: 1 }];
  const shots = [ball(7.8, 0.001), { mass: 1e-3, diameter: 0.3 }, ball(1.9, 10), { mass: 1e6, diameter: 1 }, SHOT_24];
  let most = 0;
  for (const m of media)
    for (const shot of shots)
      for (const gravity of [0, 9.80665, 100])
        for (const angle of [0.001, 0.1, 5, 90])
          for (const speed of [0.001, 1, 1000]) {
            const r = ricochet(m, shot, speed, angle * rad, gravity);
            const fall = r.kind === 'ricochet' ? 0 : 2 * gravity * r.depth;
            assert.ok(
              Number.isFinite(r.travel + r.time + r.depth) && r.speed * r.speed <= speed * speed * (1 + 1e-12) + fall,
              `${m.name} ${shot.mass} kg, g ${gravity}, ${angle} deg, ${speed} m/s: ${JSON.stringify(r)}`,
            );
            most = Math.max(most, r.steps);
          }
  assert.ok(most < 50000, `${most} steps at most`);
});

test('what it cannot use is refused with a coded error that names the fix', () => {
  const refused = (run, text) =>
    assert.throws(
      run,
      (e) => e.code === 'unsupported' && e.message.includes(text) && e.message.includes('#ballistics'),
    );
  refused(() => ricochet(WATER, { mass: 0, diameter: 0.1 }, 100, 0.1), 'kilograms above 0');
  refused(() => ricochet(WATER, { mass: 1, diameter: 0 }, 100, 0.1), 'metres above 0');
  refused(() => ricochet(WATER, SHOT_24, 0, 0.1), 'above 0, up to 1000');
  refused(() => ricochet(WATER, SHOT_24, 100, 0), 'up to pi / 2');
  refused(() => ricochet(WATER, SHOT_24, 100, 2), 'up to pi / 2');
  refused(() => ricochet(WATER, SHOT_24, 100, 0.1, -1), '0 to 100');
  refused(() => ricochet(WATER, SHOT_24, 100, 0.1, 9.8, -1), '1/m from 0 to 100');
  refused(() => ricochet(WATER, SHOT_24, 100, 0.1, 9.8, 0, 'medium'), "pass 'high' or 'fast'");
  refused(() => passage(OAK, SHOT_24, 100, 0.1, 0.1, 0, 'medium'), "pass 'high' or 'fast'");
  refused(() => ricochetAngle(WATER, SHOT_24, 100, 9.8, 'medium'), "pass 'high' or 'fast'");
  refused(() => ricochetAngle(WATER, SHOT_24, 0, 9.8, 'fast'), 'above 0, up to 1000');
});

test("fast: the critical angle in closed form, Birkhoff's 1 / sqrt(10 sigma) off water, within its bound of the glance law's", () => {
  // Without gravity the small-angle limit of the glance law's own element pressure is sin(theta_c) = 1 / sqrt(10 sigma).
  for (const sigma of [2.7, 7.8, 11.3]) {
    const fast = ricochetAngle(WATER, ball(sigma, 0.0127), 200, 0, 'fast');
    assert.ok(Math.abs(Math.sin(fast) * Math.sqrt(10 * sigma) - 1) < 1e-14, `sigma ${sigma}: ${fast}`);
  }
  // Against the glance law, water and ground, fast and slow: within tan(theta_c), the order of the dropped vertical
  // speed, plus g d / (v sin theta_c)^2, gravity's share of the vertical energy over the depth d (at most a diameter).
  for (const [m, shot, speed] of [
    [WATER, ball(2.7, 0.0127), 200],
    [SEA_WATER, SHOT_24, 30],
    [SEA_WATER, SHOT_24, 100],
    [SEA_WATER, SHOT_24, 525],
    [SETTLED_EARTH, SHOT_24, 100],
    [SETTLED_EARTH, SHOT_24, 525],
    [CLAY, SHOT_24, 60],
    [CLAY, ball(7.03, 0.01), 300],
    [OAK, SHOT_24, 300],
  ]) {
    const fast = ricochetAngle(m, shot, speed, 9.80665, 'fast'),
      high = ricochetAngle(m, shot, speed);
    const bound = Math.tan(fast) + (9.80665 * shot.diameter) / (speed * Math.sin(fast)) ** 2;
    assert.ok(
      Math.abs(fast / high - 1) < bound,
      `${m.name} at ${speed}: ${fast / rad} and ${high / rad} deg, ${bound}`,
    );
  }
  // Where the ground holds nothing up at any depth, nothing bounds.
  assert.equal(ricochetAngle(WATER, SHOT_24, 1, 100, 'fast'), 0);
});

test("fast: the glance law's rings in closed form part from its midpoint rule by the quadrature's error", () => {
  // The tiers integrate one element pressure: 16 rings each in closed form against 16 by 16 elements, the steps the
  // same. Every strike ends the same way; speeds within 2% of the striking speed, angles within 0.06 rad, depths
  // within 6% (of the ball's radius at least). Travel and time part by more than 5% only at the edge of a roll (a
  // ball that stops or rolls on), where the high tier moves as much between 16 and 32 rings: at most 1 and 2 strikes
  // in a hundred.
  let n = 0,
    travel = 0,
    time = 0,
    steps = 0,
    all = 0;
  for (const m of [WATER, SEA_WATER, CLAY, MADE_EARTH, SETTLED_EARTH, GRAVELLY_EARTH, OAK])
    for (const shot of [ball(7.03, 0.01), SHOT_24, ball(2.5, 1), ball(11.3, 0.3)])
      for (const speed of [5, 60, 300, 1000])
        for (const angle of [0.2, 2, 8, 20, 45, 90])
          for (const thickness of [Number.POSITIVE_INFINITY, 0.05, 0.3]) {
            const [high, fast] = ['high', 'fast'].map((f) =>
              thickness === Number.POSITIVE_INFINITY
                ? ricochet(m, shot, speed, angle * rad, 9.80665, 0, f)
                : passage(m, shot, speed, angle * rad, thickness, 0, f),
            );
            const at = `${m.name}, ${shot.mass} kg, ${speed} m/s, ${angle} deg, ${thickness} m`;
            assert.equal(fast.kind, high.kind, at);
            assert.ok(Math.abs(fast.speed - high.speed) < 0.02 * speed, `${at}: ${fast.speed} and ${high.speed}`);
            assert.ok(Math.abs(fast.angle - high.angle) < 0.06, `${at}: ${fast.angle} and ${high.angle}`);
            const r = shot.diameter / 2;
            assert.ok(Math.abs(fast.depth - high.depth) < 0.06 * Math.max(high.depth, r), `${at}: depth`);
            if (Math.abs(fast.travel - high.travel) > 0.05 * Math.max(Math.abs(high.travel), r)) travel++;
            if (Math.abs(fast.time - high.time) > 0.05 * high.time) time++;
            steps += high.steps - fast.steps;
            all += high.steps;
            n++;
          }
  assert.equal(n, 2016);
  assert.ok(travel <= 0.01 * n && time <= 0.02 * n, `${travel} travels and ${time} times past 5%`);
  // The same steps, near enough: the saving is in each force (16 rings, not 256 elements).
  assert.ok(Math.abs(steps) < 0.01 * all, `${steps} of ${all} steps apart`);
});
