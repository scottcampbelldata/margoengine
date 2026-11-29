// Regression (KB-FF-IME1, 2026-11-29): the ui input checks composed text through a DevTools session, which only
// Chromium has, so on the shipped Firefox over WebDriver BiDi (MARGO_BROWSER=firefox-native) text-input-browser.mjs
// failed "CDP session is only available in Chromium". scripts/support/ime.js composes on every route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { imeComposer } from '../scripts/support/ime.js';

test('Chromium composes through DevTools: imeSetComposition, then insertText, then detach', async () => {
  const sent = [];
  const page = {
    context: () => ({
      newCDPSession: async () => ({ send: async (...a) => sent.push(a), detach: async () => sent.push(['detach']) }),
    }),
  };
  const ime = await imeComposer(page, 'chromium');
  await ime.update('日本');
  await ime.commit('日本語');
  await ime.close();
  assert.deepEqual(sent, [
    ['Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 }],
    ['Input.insertText', { text: '日本語' }],
    ['detach'],
  ]);
});

// A field and the DOM event classes, enough to run the in-page step of the Firefox route in node.
function firefoxPage(value, start, end) {
  const events = [];
  class Field {
    value = value;
    selectionStart = start;
    selectionEnd = end;
    setRangeText(text, from, to, mode) {
      assert.equal(mode, 'end');
      this.value = this.value.slice(0, from) + text + this.value.slice(to);
      this.selectionStart = this.selectionEnd = from + text.length;
    }
    dispatchEvent(e) {
      events.push([e.type, e.data, e.isComposing, e.inputType, this.value]);
    }
  }
  const field = new Field();
  class Event {
    constructor(type, init) {
      Object.assign(this, { type }, init);
    }
  }
  const globals = {
    HTMLInputElement: Field,
    HTMLTextAreaElement: class {},
    CompositionEvent: Event,
    InputEvent: Event,
  };
  const page = {
    evaluate: async (fn, arg) => {
      const saved = Object.fromEntries(Object.keys(globals).map((k) => [k, globalThis[k]]));
      Object.assign(globalThis, globals, { document: { activeElement: field } });
      try {
        return fn(arg);
      } finally {
        Object.assign(globalThis, saved);
        delete globalThis.document;
      }
    },
  };
  return { page, field, events };
}

test("Firefox gets its IME's DOM sequence over the selection, the caret after the text", async () => {
  const { page, field, events } = firefoxPage('First\nSecond', 0, 12);
  const ime = await imeComposer(page, 'firefox');
  await ime.update('日本');
  await ime.commit('日本語');
  await ime.close();
  assert.deepEqual(events, [
    ['compositionstart', '', undefined, undefined, 'First\nSecond'],
    ['compositionupdate', '日本', undefined, undefined, 'First\nSecond'],
    ['input', '日本', true, 'insertCompositionText', '日本'],
    ['compositionupdate', '日本語', undefined, undefined, '日本'],
    ['input', '日本語', true, 'insertCompositionText', '日本語'],
    ['compositionend', '日本語', undefined, undefined, '日本語'],
  ]);
  assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], ['日本語', 3, 3]);
  // A second composition starts again at the caret.
  await ime.commit('!');
  assert.equal(field.value, '日本語!');
});

test('both ui IME checks compose through the helper, not a DevTools session of their own', () => {
  for (const name of ['text-input-browser.mjs', 'dom-host-browser.mjs']) {
    const source = readFileSync(new URL(`../packages/ui/tests/${name}`, import.meta.url), 'utf8');
    assert.match(source, /imeComposer\(page, [\w.]+\.browserName\)/, name);
    assert.doesNotMatch(source, /newCDPSession/, name);
  }
});
