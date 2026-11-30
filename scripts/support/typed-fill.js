// Locator.fill on the shipped Firefox (MARGO_BROWSER=firefox-native, Playwright's WebDriver BiDi 'moz-firefox'
// channel) as on every other route (KB-FF-FILL1). Measured with Firefox 161.0 on that channel: fill('1') on a number
// input holding 0.5 left "0.51" (the old text was not replaced), and the field never fired `change` (not on Enter, not
// on blur), because the value was set by script; select all, the keys typed and Enter gave `input` then `change` with
// "1", as in Chromium, where fill gives that too. So on that route only, fill on a text field (an input that takes
// text, a textarea or an editable element) focuses it, selects all, then types the value, or deletes the selection for
// ''. Anything else (a range slider, a date, a select) keeps Playwright's own fill.
/** The input types fill types into on that route. */
export const TEXT_TYPES = ['text', 'search', 'number', 'email', 'url', 'tel', 'password'];

/**
 * Makes Locator.prototype.fill on `page`'s Playwright type keys into text fields (once per process). `page` is the
 * Page the harness opened on the BiDi Firefox route.
 */
export function typedFill(page) {
  const proto = Object.getPrototypeOf(page.locator('body'));
  if (proto.fill.margoTypedFill) return;
  const fill = proto.fill;
  const typed = async function (value, options) {
    const kind = await this.evaluate(
      (element, types) =>
        element instanceof HTMLTextAreaElement || element.isContentEditable
          ? 'text'
          : element instanceof HTMLInputElement && types.includes(element.type)
            ? 'text'
            : 'other',
      TEXT_TYPES,
      options,
    );
    if (kind !== 'text') return fill.call(this, value, options);
    await this.focus(options);
    await this.press('ControlOrMeta+a', options);
    if (value === '') await this.press('Delete', options);
    else await this.pressSequentially(value, options);
  };
  typed.margoTypedFill = true;
  proto.fill = typed;
}

/**
 * Makes Locator.prototype.dblclick on the same route end in a `dblclick` event (once per process, KB-FF-DBLCLICK1).
 * Playwright's BiDi route sends each button press and release as an input command of its own, and Firefox 161 counts
 * clicks within one command, so its two clicks arrive with `detail` 1 and no `dblclick` follows. After them, when
 * the document saw none, the event is dispatched on the element at its centre; a browser that fires its own gets no
 * second one.
 */
export function typedDblclick(page) {
  const proto = Object.getPrototypeOf(page.locator('body'));
  if (proto.dblclick.margoTypedDblclick) return;
  const dblclick = proto.dblclick;
  const typed = async function (options) {
    const seen = await this.evaluateHandle((element) => {
      const state = { fired: false };
      element.ownerDocument.addEventListener('dblclick', () => (state.fired = true), { capture: true, once: true });
      return state;
    });
    await dblclick.call(this, options);
    if (await seen.evaluate((state) => state.fired)) return;
    const box = await this.boundingBox(options);
    await this.dispatchEvent(
      'dblclick',
      { detail: 2, clientX: box ? box.x + box.width / 2 : 0, clientY: box ? box.y + box.height / 2 : 0 },
      options,
    );
  };
  typed.margoTypedDblclick = true;
  proto.dblclick = typed;
}
