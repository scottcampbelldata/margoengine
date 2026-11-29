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
