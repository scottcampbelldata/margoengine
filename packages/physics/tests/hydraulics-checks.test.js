// HYDRO-07, @margoengine/physics/hydraulics: defects found on verification, each with the case that showed it, and
// the entry's determinism.
import assert from 'node:assert/strict';
import test from 'node:test';
import { HydraulicRam, hydraulicJump, solveNetwork } from '@margoengine/physics/hydraulics';

const g = 9.80665;

test("the jump's roller length is NaN where Hager's fit gives none, not a clamped 0", () => {
  // L_r / y1 = 160 tanh(F1 / 20) - 12 is negative below F1 = 20 atanh(12 / 160); it was clamped to a 0 m roller.
  const y1 = 0.1,
    jump = (f1) => hydraulicJump({ upstreamDepth: y1, upstreamSpeed: f1 * Math.sqrt(g * y1), gravity: g }),
    edge = 20 * Math.atanh(12 / 160);
  for (const f1 of [1.05, 1.3, edge * 0.999]) {
    const j = jump(f1);
    assert.ok(Number.isNaN(j.rollerLength) && j.rollerFitted === false, `F1 ${f1}: ${j.rollerLength}`);
    // The rest of the jump stands: Belanger's depth holds at any supercritical approach.
    assert.ok(j.downstreamDepth > y1);
  }
  for (const f1 of [edge * 1.001, 2, 6]) {
    const j = jump(f1);
    assert.ok(j.rollerFitted && j.rollerLength > 0);
    assert.ok(Math.abs(j.rollerLength - (160 * Math.tanh(f1 / 20) - 12) * y1) < 1e-12);
  }
});

test("the network's Newton step is the same whether Churchill's law is named or left as the default", () => {
  // The laminar slope r|q| was taken only when friction was not the string 'churchill', so the same law converged in 2
  // iterations left unset and in 14 named.
  const network = (friction) => ({
    nodes: [{ id: 'A', kind: 'reservoir', head: 1 }, { id: 'J' }, { id: 'B', kind: 'reservoir', head: 0 }],
    links: [
      { id: 'a', from: 'A', to: 'J', length: 100, diameter: 0.002 },
      { id: 'b', from: 'J', to: 'B', length: 100, diameter: 0.002 },
    ],
    friction,
  });
  const unset = solveNetwork(network(undefined)),
    named = solveNetwork(network('churchill'));
  assert.ok((unset.speeds.a * 0.002) / 1e-6 < 2000, 'laminar');
  assert.equal(named.iterations, unset.iterations);
  assert.deepEqual(named.flows, unset.flows);
  // Colebrook's laminar branch is 64/Re exactly: the same flows, from the same slope.
  const colebrook = solveNetwork(network('colebrook'));
  assert.ok(Math.abs(colebrook.flows.a - unset.flows.a) < 1e-6 * Math.abs(unset.flows.a));
});

test('the ram and the network give the same bits from the same inputs', () => {
  const ram = {
    supplyHead: 1.6,
    driveLength: 8,
    driveDiameter: 0.042,
    driveResistance: 1.14e10,
    compliance: 7.5e-10,
    waste: {
      conductance: 1.9e-5,
      tripFlow: 0.000788,
      closeTime: 0.036,
      holdTime: 0.09,
      reopenPressure: 4900,
      reopenTime: 0.055,
    },
    checkConductance: 5.05e-6,
    deliveryConductance: 3.55e-6,
    vessel: { volume: 0.0023, exponent: 1.24 },
    initial: { pressure: 1700, driveFlow: 1e-4 },
    gravity: g,
  };
  const first = new HydraulicRam(ram),
    again = new HydraulicRam(structuredClone(ram));
  assert.deepEqual(again.simulate(4, 1.5), first.simulate(4, 1.5));
  // A second run of the same instance starts from the same initial state.
  assert.deepEqual(first.simulate(4, 1.5), again.simulate(4, 1.5));
  assert.deepEqual(again.settle(4), first.settle(4));
  const town = () =>
    solveNetwork({
      nodes: [
        { id: 'A', kind: 'reservoir', head: 100 },
        { id: 'B', kind: 'reservoir', head: 80 },
        { id: 'J', elevation: 50, demand: 0.01 },
      ],
      links: [
        { id: 'a', from: 'A', to: 'J', length: 1000, diameter: 0.3, roughness: 2.6e-4 },
        { id: 'b', from: 'J', to: 'B', length: 1500, diameter: 0.25, roughness: 2.6e-4 },
      ],
      gravity: g,
    });
  assert.deepEqual(town(), town());
});
