// The showcase films' haze under a physical sky takes the sky's own colour. A fixed fog colour is also what the sky
// draws below the horizon where a film's ground stops short of it (KB-SKY-BAREBELOW1), so a colour unlike the sky's
// horizon showed as a flat band with a ruler-straight top edge behind the hills (KB-FILMS-HORSEBAND1,
// KB-FILMS-SOLARFOG1). Plain data: no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(import.meta.dirname, '../examples/showcase-films');

/** The argument text of every `Sky.attach(...)` call in `source`. */
function skyCalls(source) {
  return [...source.matchAll(/\bSky\.attach\(/g)].map(({ index }) => {
    const from = source.indexOf('(', index);
    let depth = 0;
    for (let i = from; i < source.length; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')' && --depth === 0) return source.slice(from, i + 1);
    }
    throw new Error('an unclosed Sky.attach call');
  });
}

test('no showcase film gives its sky a fixed fog colour', () => {
  let hazed = 0;
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.js')))
    for (const call of skyCalls(readFileSync(resolve(dir, name), 'utf8'))) {
      const fog = /\bfog\s*:\s*\{([^{}]*)\}/.exec(call);
      if (!fog) continue;
      hazed++;
      assert.doesNotMatch(fog[1], /\bcolor\b/, `${name} fixes the colour of its sky's fog`);
    }
  assert.ok(hazed >= 3, `only ${hazed} hazed skies found: the films' fog is no longer being read`);
});
