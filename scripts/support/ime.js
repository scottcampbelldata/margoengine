// An IME composition in the focused text field, on every browser route (KB-FF-IME1). Chromium drives the browser's
// own editing engine through DevTools (Input.imeSetComposition, then Input.insertText to commit). WebDriver BiDi, the
// route of the shipped Firefox (MARGO_BROWSER=firefox-native), has no IME input at all, so there the composition is
// the DOM sequence Firefox's IME produces (UI Events, "Composition Events"; Firefox fires the last `input` before
// `compositionend`): compositionstart at the selection, then for each update compositionupdate, the text written over
// the composed span and an `input` with isComposing true and inputType 'insertCompositionText', and on commit
// compositionend. The field's text and caret end where the browser's own IME leaves them.

/**
 * Opens a composition driver for `page`. `browserName` is the harness's `hardware.browserName`. `update(text)` shows
 * `text` as the composition in progress (the caret after it), `commit(text)` ends the composition with `text`, and
 * `close()` releases the driver.
 */
export async function imeComposer(page, browserName) {
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    return {
      update: (text) =>
        cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }),
      commit: (text) => cdp.send('Input.insertText', { text }),
      close: () => cdp.detach(),
    };
  }
  const compose = (text, commit) =>
    page.evaluate(
      ([text, commit]) => {
        const el = document.activeElement;
        if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement))
          throw new Error(`no text field has the focus to compose in (${el?.tagName})`);
        let span = el.margoImeSpan;
        if (!span) {
          span = el.margoImeSpan = [el.selectionStart, el.selectionEnd];
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        }
        el.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
        el.setRangeText(text, span[0], span[1], 'end');
        span[1] = span[0] + text.length;
        el.dispatchEvent(
          new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText', data: text }),
        );
        if (commit) {
          delete el.margoImeSpan;
          el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
        }
      },
      [text, commit],
    );
  return { update: (text) => compose(text, false), commit: (text) => compose(text, true), close: async () => {} };
}
