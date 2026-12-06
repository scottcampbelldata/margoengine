// Valve gears as linkages: every rod keeps its length at every crank angle and reverser setting, and the gears show the
// behaviour the period texts give them (Zeuner 1868, Wood 1907): Walschaerts' lead is the same in every gear and its mid
// gear travel is the combination lever's alone; Stephenson's lead grows toward mid gear with open rods and shrinks with
// crossed rods; both reverse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { StephensonGear, WalschaertsGear } from '../dist/mechanisms.js';

const W = {
  crankRadius: 0.33, rodLength: 3.0, returnCrank: 0.18, trunnion: [1.7, 0.75], linkFoot: 0.38,
  radiusRod: 1.9, valveHeight: 0.85, leverUpper: 0.1, leverLength: 0.95, crossheadArm: 0.05,
};
const S = { crankRadius: 0.3, rodLength: 2.8, eccentric: 0.07, advance: 0.35, link: [1.4, 0], linkHalf: 0.16 };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const degrees = Array.from({ length: 72 }, (_, k) => (k * Math.PI) / 36);
const settings = [-1, -0.6, -0.2, 0, 0.3, 0.7, 1];
const travel = (gear, r) => {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 720; k++) {
    const v = gear.pose((k * Math.PI) / 360, r).valve;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo;
};

test('Walschaerts: every rod and lever keeps its length at every crank angle and reverser setting', () => {
  const g = new WalschaertsGear(W), o = g.options;
  for (const crank of degrees)
    for (const r of settings) {
      const p = g.pose(crank, r);
      const checks = [
        [dist(p.crankPin, [0, 0]), o.crankRadius],
        [dist(p.crankPin, p.crosshead), o.rodLength],
        [p.crosshead[1], 0],
        [dist(p.returnCrankPin, [0, 0]), o.returnCrank],
        [dist(p.returnCrankPin, p.linkFoot), g.eccentricRod],
        [dist(p.linkFoot, o.trunnion), o.linkFoot],
        [dist(p.die, p.radiusRodPin), o.radiusRod],
        [dist(p.valveSpindle, p.radiusRodPin), o.leverUpper],
        [dist(p.valveSpindle, p.unionPin), o.leverLength],
        [dist(p.unionPin, p.crossheadArm), g.unionLink],
        [p.valveSpindle[1], o.valveHeight],
      ];
      for (const [got, want] of checks) assert.ok(Math.abs(got - want) < 1e-9, `crank ${crank} reverser ${r}: ${got} != ${want}`);
    }
});

test('Walschaerts: the return crank setting squares the link at both dead centres, whatever the gear', () => {
  const g = new WalschaertsGear(W);
  for (const r of settings) {
    assert.ok(Math.abs(g.pose(0, r).linkAngle) < 1e-12);
    assert.ok(Math.abs(g.pose(Math.PI, r).linkAngle) < 1e-12);
  }
});

test('Walschaerts: the lead is the same in every gear (the slot struck about the radius rod pin at the dead centres)', () => {
  const g = new WalschaertsGear(W);
  for (const crank of [0, Math.PI]) {
    const at = settings.map((r) => g.pose(crank, r).valve);
    const spread = Math.max(...at) - Math.min(...at);
    // 0.35 mm across full gear both ways; striking the slot about the mid-stroke pin gave 3.2 mm.
    assert.ok(spread < 0.0005, `lead spread ${spread * 1000} mm at crank ${crank}`);
    assert.ok(spread < 0.002 * travel(g, 1));
  }
});

test('Walschaerts: mid gear moves the valve by the combination lever alone, 2 x crank x upper / lower arm', () => {
  const g = new WalschaertsGear(W);
  const want = (2 * W.crankRadius * W.leverUpper) / (W.leverLength - W.leverUpper);
  const got = travel(g, 0);
  assert.ok(Math.abs(got - want) / want < 0.002, `${got} != ${want}`);
  // The die on the trunnion: it does not move whatever the link does.
  for (const crank of degrees) assert.ok(dist(g.pose(crank, 0).die, W.trunnion) < 1e-12);
});

test('Walschaerts: travel grows with the reverser, and the two directions run the valve in opposite phase', () => {
  const g = new WalschaertsGear(W);
  assert.ok(travel(g, 0) < travel(g, 0.5) && travel(g, 0.5) < travel(g, 1));
  const quarter = (r) => g.pose(Math.PI / 2, r).valve - g.pose(Math.PI / 2, 0).valve;
  assert.ok(quarter(1) * quarter(-1) < 0);
  assert.ok(Math.abs(Math.abs(quarter(1)) - Math.abs(quarter(-1))) < 0.1 * Math.abs(quarter(1)));
});

test('Walschaerts: a pose is a function of crank and reverser alone, so a seek is exact', () => {
  const g = new WalschaertsGear(W), first = g.pose(1.234, 0.4);
  g.pose(5, -1);
  g.pose(0.1, 1);
  assert.deepEqual(g.pose(1.234, 0.4), first);
});

test('Walschaerts: bad designs and settings are refused', () => {
  assert.throws(() => new WalschaertsGear({ ...W, crankRadius: 0 }), /crankRadius must be a positive length/);
  assert.throws(() => new WalschaertsGear({ ...W, trunnion: [1] }), /trunnion must be an \[x, y\] point/);
  assert.throws(() => new WalschaertsGear({ ...W, leverLength: 0.05 }), /longer than leverUpper/);
  assert.throws(() => new WalschaertsGear({ ...W, valveHeight: 3 }), /radiusRod cannot reach/);
  assert.throws(() => new WalschaertsGear({ ...W, radiusRod: 0.05 }), /cannot close/);
  assert.throws(() => new WalschaertsGear({ ...W, rodLength: 0.3 }), /rodLength must reach/);
  const g = new WalschaertsGear(W);
  assert.throws(() => g.pose(0, 1.5), RangeError);
  assert.throws(() => g.pose(NaN, 0), TypeError);
});

test('Stephenson: rods, lifting link and slot hold at every crank angle and reverser setting', () => {
  for (const rods of ['open', 'crossed']) {
    const g = new StephensonGear({ ...S, rods }), o = g.options;
    for (const crank of degrees)
      for (const r of settings) {
        const p = g.pose(crank, r);
        // Open rods: the backward eccentric drives the top pin here; crossed: the forward one.
        const [top, bottom] = rods === 'crossed' ? [p.forwardEccentric, p.backwardEccentric] : [p.backwardEccentric, p.forwardEccentric];
        const checks = [
          [dist(p.forwardEccentric, [0, 0]), o.eccentric],
          [dist(p.backwardEccentric, [0, 0]), o.eccentric],
          [dist(p.topPin, top), g.topRod],
          [dist(p.bottomPin, bottom), g.bottomRod],
          [dist(p.linkCentre, p.liftingPin), o.liftingLink],
          [p.die[1], o.link[1]],
        ];
        for (const [got, want] of checks) assert.ok(Math.abs(got - want) < 1e-9, `${rods} crank ${crank} reverser ${r}: ${got} != ${want}`);
      }
  }
});

test('Stephenson: open rods give a lead that grows toward mid gear, crossed rods one that shrinks', () => {
  const open = new StephensonGear({ ...S, rods: 'open' }), crossed = new StephensonGear({ ...S, rods: 'crossed' });
  for (const crank of [0, Math.PI]) {
    const lead = (g, r) => Math.abs(g.pose(crank, r).valve);
    assert.ok(lead(open, 1) < lead(open, 0.5) && lead(open, 0.5) < lead(open, 0), `open at ${crank}`);
    assert.ok(lead(open, -1) < lead(open, 0), `open backward at ${crank}`);
    assert.ok(lead(crossed, 1) > lead(crossed, 0.5) && lead(crossed, 0.5) > lead(crossed, 0), `crossed at ${crank}`);
  }
});

test('Stephenson: mid gear is symmetric about the valve centre and the two directions run in opposite phase', () => {
  const g = new StephensonGear(S);
  assert.ok(Math.abs(g.pose(0, 0).valve + g.pose(Math.PI, 0).valve) < 1e-12);
  const quarter = (r) => g.pose(Math.PI / 2, r).valve - g.pose(Math.PI / 2, 0).valve;
  assert.ok(quarter(1) * quarter(-1) < 0);
  assert.ok(travel(g, 0) < travel(g, 1));
});

test('Stephenson: bad designs and settings are refused', () => {
  assert.throws(() => new StephensonGear({ ...S, advance: 2 }), /advance must be 0 to below 90 degrees/);
  assert.throws(() => new StephensonGear({ ...S, rods: 'twisted' }), /rods must be 'open' or 'crossed'/);
  assert.throws(() => new StephensonGear({ ...S, dieTravel: 0.2 }), /dieTravel must stay inside the slot/);
  assert.throws(() => new StephensonGear({ ...S, link: [-1, 0] }), /ahead of the axle/);
  assert.throws(() => new StephensonGear(S).pose(0, -2), RangeError);
});
