// Regression (KB-FF-FILL1, 2026-11-29): on the shipped Firefox over WebDriver BiDi (MARGO_BROWSER=firefox-native),
// Playwright's fill('1') on a number input holding 0.5 left "0.51" and no `change` ever fired, so shader's editor-pass
// check saw no rebuild. scripts/browser.js swaps fill for typed keys on that route (scripts/support/typed-fill.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEXT_TYPES, typedFill, typedDblclick } from '../scripts/support/typed-fill.js';

// A Locator double: `kind` is what the page reports for the element; every call is logged.
function fakePage() {
  const log = [];
  class Locator {
    constructor(kind) {
      this.kind = kind;
    }
    async evaluate(fn, types) {
      assert.deepEqual(types, TEXT_TYPES);
      return this.kind;
    }
    async fill(value) {
      log.push(['fill', value]);
    }
    async focus() {
      log.push(['focus']);
    }
    async press(key) {
      log.push(['press', key]);
    }
    async pressSequentially(text) {
      log.push(['type', text]);
    }
  }
  return { log, Locator, page: { locator: () => new Locator('text') } };
}

test('fill on a text field selects all and types the value, or deletes it for an empty value', async () => {
  const { log, Locator, page } = fakePage();
  typedFill(page);
  await new Locator('text').fill('1');
  await new Locator('text').fill('');
  assert.deepEqual(log, [
    ['focus'],
    ['press', 'ControlOrMeta+a'],
    ['type', '1'],
    ['focus'],
    ['press', 'ControlOrMeta+a'],
    ['press', 'Delete'],
  ]);
});

test('fill on anything else keeps Playwright fill, and the swap happens once', async () => {
  const { log, Locator, page } = fakePage();
  typedFill(page);
  const once = Locator.prototype.fill;
  typedFill(page);
  assert.equal(Locator.prototype.fill, once, 'not wrapped twice');
  await new Locator('other').fill('0.5');
  assert.deepEqual(log, [['fill', '0.5']]);
});

test('the harness swaps fill on the BiDi Firefox route only', () => {
  const source = readFileSync(new URL('../scripts/browser.js', import.meta.url), 'utf8');
  assert.match(
    source,
    /if \(browser\.browserType\(\)\.name\(\) === 'firefox' && resolveBrowser\(\{ argv: \[\] \}\)\.name === 'firefox-native'\)\s*\{\s*typedFill\(page\);\s*typedDblclick\(page\);/,
  );
});

// Regression (KB-FF-DBLCLICK1, 2026-11-30): Locator.dblclick on the shipped Firefox gave two clicks of detail 1 and no
// dblclick event, so a legend's double-click isolation was never run there.
test('on that route a double click ends in one dblclick event', async () => {
  for (const native of [false, true]) {
    const log = [];
    const state = { fired: false };
    class Locator {
      async fill() {}
      async dblclick() {
        log.push('clicks');
        if (native) state.fired = true;
      }
      async evaluateHandle() {
        return { evaluate: async (read) => read(state) };
      }
      async boundingBox() {
        return { x: 10, y: 20, width: 30, height: 40 };
      }
      async dispatchEvent(type, init) {
        log.push([type, init]);
      }
    }
    const page = { locator: () => new Locator() };
    typedDblclick(page);
    typedDblclick(page);
    await page.locator('b').dblclick();
    assert.deepEqual(log, native ? ['clicks'] : ['clicks', ['dblclick', { detail: 2, clientX: 25, clientY: 40 }]]);
  }
});
