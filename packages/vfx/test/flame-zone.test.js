// The flame volume's field on the CPU (KB-VFX-FLAMELOOK1), through the twin of the shader's `zone()` in
// flame-zone-twin.js: the skin an optically thick flame shows spans a spread of temperatures like a measured front's,
// its foot is ragged, and the twin still matches what the shader writes. The real-GPU half is flame-check's skin step.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  surfaceFlame,
  skinSamples,
  rampKelvin,
  zone,
} from "./flame-zone-twin.js";

const source = readFileSync(
  new URL("../src/flame.ts", import.meta.url),
  "utf8",
);
const AIR = 300;
// Riggan et al. (2004): over 90% of the radiant energy at 830 to 1,440 K, an excess over the air of 2.15 to 1.
const MEASURED_RATIO = (1440 - AIR) / (830 - AIR);

/** The 5th to 95th percentile excess-temperature ratio of what the continuous zone (under 0.4 L) shows. */
function skinRatio(overrides) {
  const ks = [];
  for (const time of [0, 0.7, 1.9, 3.3])
    for (const seed of [0, 0.37])
      for (const s of skinSamples(
        { ...surfaceFlame({ time, seed }), ...overrides },
        { n: 24 },
      ))
        if (s.h < 0.4) ks.push(rampKelvin(s.seen));
  ks.sort((a, b) => a - b);
  const at = (p) => ks[Math.floor(p * (ks.length - 1))];
  return {
    ratio: (at(0.95) - AIR) / (at(0.05) - AIR),
    count: ks.length,
    low: at(0.05),
    high: at(0.95),
  };
}

test("the shader still writes the expressions the twin mirrors", () => {
  for (const expression of [
    "let skin=0.57*vnoise3(p+vec3f(41.3,5.9,23.7))+0.29*vnoise3(p*2.03+vec3f(8.1,29.3,3.3))+0.14*vnoise3(p*4.07+vec3f(19.9,13.1,37.7));",
    "let heat=clamp(2.0*v+0.55-${HEAT_FALL}*(1.0-mccaffrey(h))+${SKIN_SPREAD}*mccaffrey(h)*(smoothstep(0.3,0.7,skin)-0.5)*2.0,0.0,1.0);",
    "let gap=vnoise3(vec3f(along/(0.25*L)+11.3,0.5*u.turn.z*u.eye.w+4.1*u.look.w,27.9));",
    "let density=smoothstep(0.0,0.03,v)*smoothstep(0.0,0.08,h+0.3*(n-0.5)-${FOOT_LIFT}*max(2.0*gap-1.0,0.0));",
    "var v=inner+amp*(n-0.5)*2.0-0.55*smoothstep(0.45,1.55,h)+0.25;",
  ])
    assert.ok(source.includes(expression), `flame.ts writes ${expression}`);
  assert.match(source, /const SKIN_SPREAD = 1\.0;/);
  assert.match(source, /const FOOT_LIFT = 0\.25;/);
  assert.match(source, /const HEAT_FALL = 1\.56;/);
});

test("an optically thick flame shows a spread of temperatures like a measured front (KB-VFX-FLAMELOOK1)", () => {
  const before = skinRatio({ skinSpread: 0 }),
    after = skinRatio({});
  assert.ok(
    after.count > 600,
    `the continuous zone has skin to measure: ${after.count}`,
  );
  // Without the skin noise every visible point of the continuous zone reads nearly one temperature (ratio 1.2).
  assert.ok(
    before.ratio < 1.3,
    `the old field's skin was one temperature: ${JSON.stringify(before)}`,
  );
  assert.ok(
    after.ratio >= 0.85 * MEASURED_RATIO,
    `the skin's excess temperature spans near the measured ${MEASURED_RATIO.toFixed(2)}: ${JSON.stringify(after)}`,
  );
  // The hot end still reaches the core (the brightest pixel is the core gas's colour) and the cool end stays a flame.
  assert.ok(
    after.high >= 2150 && after.low >= 1100,
    `the spread stays between a flame and its core: ${JSON.stringify(after)}`,
  );
});

test("a front's foot is ragged: the ground shows under troughs along the line", () => {
  // The share of columns along the front where a ray at 0.06 flame lengths, straight through the whole depth, meets no
  // flame: the ground shows there under the flame.
  const open = (footLift) => {
    let gaps = 0,
      rays = 0;
    for (const time of [0, 0.9, 2.1, 3.4])
      for (const seed of [0, 0.37]) {
        const u = { ...surfaceFlame({ time, seed }), footLift },
          L = u.L;
        for (let i = 0; i < 80; i++) {
          const x = -0.8 * u.sx + (1.6 * u.sx * (i + 0.5)) / 80;
          let hit = false;
          for (
            let z = u.sy + 0.3 * L;
            z > -u.sy - 0.3 * L && !hit;
            z -= 0.02 * L
          )
            hit = zone([x, 0.06 * L, z], u).density > 0.5;
          rays++;
          if (!hit) gaps++;
        }
      }
    return gaps / rays;
  };
  const straight = open(0),
    ragged = open(0.25);
  assert.equal(
    straight,
    0,
    "the old foot was one unbroken wall along the front",
  );
  assert.ok(
    ragged >= 0.1 && ragged <= 0.5,
    `the ground shows under part of the front: ${ragged.toFixed(3)}`,
  );
});
