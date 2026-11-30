// KB-SKY-DECKAUREOLE1: the overcast deck's clear-sky quadrature reads the haze's forward lobe without jumping as the sun
// crosses a ring of its nodes. A sky shaped as Bruneton's (single Mie scattering times the Cornette-Shanks phase over
// a smooth Rayleigh sky) is integrated by clearSkyLevel and against a fine midpoint integral, sun 3 to 89 degrees up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearSkyLevel, CLEAR_SKY_RULE } from '../dist/clouds.js';
import {
  AUREOLE_CONE,
  AUREOLE_DEGREES,
  aureoleExcess,
  aureolePhase,
  aureoleWgsl,
  deckStubsWgsl,
  miePhase,
} from '../src/aureole.ts';

// The haze's single scattering without its phase: the haze's share along a ray e up, 1 - exp(-tau / sin e) (a flat
// layer of optical depth tau), and a Rayleigh sky of optical depth 0.1 with its own phase. Linear RGB, grey.
function sky(tau) {
  return (d, sun, phase) => {
    const up = Math.max(d[1], 0.01),
      nu = d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2],
      haze = 1 - Math.exp(-tau / up),
      air = 0.6 * (1 + nu * nu) * (1 - Math.exp(-0.1 / up)),
      v = air + haze * phase(nu);
    return [v, v, v];
  };
}
// E / pi by the midpoint rule over the hemisphere, n x 2n cells.
function fine(radiance, n = 180) {
  let e = 0;
  for (let i = 0; i < n; i++) {
    const th = ((i + 0.5) / n) * (Math.PI / 2),
      k = (Math.cos(th) * Math.sin(th) * (Math.PI / 2 / n) * (Math.PI / n)) / Math.PI;
    for (let j = 0; j < 2 * n; j++) {
      const ph = ((j + 0.5) / (2 * n)) * 2 * Math.PI;
      e += radiance([Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)])[1] * k;
    }
  }
  return e;
}
const sunAt = (deg) => {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r) * 0.6, Math.sin(r), Math.cos(r) * 0.8];
};

test('the cone, its WGSL literals and the excess node count agree with the CPU', () => {
  assert.ok(Math.abs(AUREOLE_CONE - Math.cos((AUREOLE_DEGREES * Math.PI) / 180)) < 1e-15);
  assert.ok(aureoleWgsl.includes(`select(2.0,${AUREOLE_CONE.toFixed(7)},on)`));
  assert.ok(aureoleWgsl.includes(`let c=${AUREOLE_CONE.toFixed(7)};`));
  assert.ok(aureoleWgsl.includes(`return sum/${(16 * Math.PI).toFixed(7)};`));
  assert.ok(deckStubsWgsl.includes('fn deckRule(on:bool){}') && deckStubsWgsl.includes('fn deckAureole()->vec3f'));
  // The held phase: the peak's value inside the cone, the plain phase outside it, mirrored for a backward lobe.
  assert.equal(aureolePhase(1, 0.8), miePhase(AUREOLE_CONE, 0.8));
  assert.equal(aureolePhase(0.5, 0.8), miePhase(0.5, 0.8));
  assert.equal(aureolePhase(-1, -0.8), miePhase(-AUREOLE_CONE, -0.8));
});

test('the excess is the integral of the phase above its cone edge, cosine weighted, within 0.6 percent', () => {
  for (const g of [0.6, 0.8, 0.95, -0.8])
    for (const deg of [2, 20, 45, 80]) {
      const s = sunAt(deg),
        d = g >= 0 ? 1 : -1,
        edge = miePhase(d * AUREOLE_CONE, g),
        want = fine((w) => {
          const nu = w[0] * s[0] + w[1] * s[1] + w[2] * s[2],
            v = d * nu > AUREOLE_CONE ? miePhase(nu, g) - edge : 0;
          return [v, v, v];
        }, 400),
        got = aureoleExcess(s[1], g);
      // Below the horizon a backward lobe (g < 0, sun up) leaves only its tail above: compare absolutely there.
      assert.ok(Math.abs(got - want) <= 0.006 * Math.max(want, 0.01), `g ${g}, ${deg} degrees: ${got} vs ${want}`);
    }
});

// Measured (2026-11-30): the worst of each sky 5.0 to 6.0 percent with the split, against 4.1 to 101 percent for the
// rule alone (29 percent at g 0.8 and haze 0.6, 101 percent at g 0.95); at g 0.6 the rule alone did slightly better
// (4.1 and 5.9 percent against 5.6 and 6.0), its lobe being broad enough for the nodes. The rest is the rule's own
// error on a sky that brightens toward the horizon, where its lowest ring (19.6 degrees up) does not reach.
test('the deck reads a hazy sky within 6.5 percent of a fine integral for suns 3 to 89 degrees up (KB-SKY-DECKAUREOLE1)', () => {
  for (const g of [0.6, 0.8, 0.95])
    for (const tau of [0.6, 0.2])
      for (let deg = 3; deg <= 89; deg += 2) {
        const s = sunAt(deg),
          radiance = sky(tau),
          want = fine((w) => radiance(w, s, (nu) => miePhase(nu, g))),
          got = clearSkyLevel((w, phase) => radiance(w, s, phase ?? ((nu) => miePhase(nu, g))), s, g)[1];
        assert.ok(Math.abs(got / want - 1) < 0.065, `g ${g} haze ${tau}, ${deg} degrees: ${got} vs ${want}`);
      }
});

test('the deck level moves smoothly with the sun: under 0.4 percent a degree, where the rule alone jumped 3 to 37', () => {
  // Measured: 0.15 to 0.36 percent a degree with the split; the rule alone 3.4 percent at g 0.8 and 37 at g 0.95, its
  // node in the sun's vertical crossing the lobe's peak at 19.6, 45 and 70.4 degrees.
  const radiance = sky(0.6);
  for (const g of [0.8, 0.95]) {
    const ratio = (deg, split) => {
      const s = sunAt(deg),
        want = fine((w) => radiance(w, s, (nu) => miePhase(nu, g)));
      return split
        ? clearSkyLevel((w, phase) => radiance(w, s, phase), s, g)[1] / want
        : clearSkyLevel((w) => radiance(w, s, (nu) => miePhase(nu, g)), s)[1] / want;
    };
    assert.ok(ratio(45, false) > 1.1, `g ${g}: the rule alone at 45 degrees ${ratio(45, false)}`);
    let last = ratio(10, true);
    for (let deg = 11; deg <= 80; deg++) {
      const now = ratio(deg, true);
      assert.ok(Math.abs(now - last) < 0.004, `g ${g}, ${deg} degrees: ${last} to ${now}`);
      last = now;
    }
  }
  assert.equal(CLEAR_SKY_RULE.length, 15);
});
