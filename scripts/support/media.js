// Media features (prefers-color-scheme, prefers-reduced-motion) on every browser route (KB-FF-MEDIA1). Chromium and
// WebKit emulate them at run time (Playwright's page.emulateMedia). WebDriver BiDi, the route of the shipped Firefox
// (MARGO_BROWSER=firefox-native), has no run-time route Playwright uses: its BiDi page ignores emulateMedia, and
// Firefox 161's emulation.setMediaFeaturesOverride covers prefers-color-scheme alone. So on Firefox the features are
// Firefox's own settings, given at launch: openBrowser({ media }) sets them, and a page.emulateMedia that asks for
// anything else fails naming the fix instead of silently doing nothing.

/** Firefox's settings for each feature and value. */
export const FIREFOX_MEDIA_PREFS = {
  colorScheme: { pref: 'layout.css.prefers-color-scheme.content-override', values: { dark: 0, light: 1 } },
  reducedMotion: { pref: 'ui.prefersReducedMotion', values: { reduce: 1, 'no-preference': 0 } },
};
/** What Firefox shows with no setting given (a light page, no motion preference). */
const FIREFOX_DEFAULT = { colorScheme: 'light', reducedMotion: 'no-preference' };

/** Checks `media` ({ colorScheme?, reducedMotion? }) and returns the Firefox prefs that give it. */
export function firefoxMediaPrefs(media = {}) {
  const prefs = {};
  for (const [feature, value] of Object.entries(media)) {
    const entry = FIREFOX_MEDIA_PREFS[feature];
    if (!entry) throw new TypeError(`media.${feature} is not supported; pass colorScheme or reducedMotion`);
    if (!(value in entry.values))
      throw new TypeError(`media.${feature} ${value}; pass one of ${Object.keys(entry.values).join(', ')}`);
    prefs[entry.pref] = entry.values[value];
  }
  return prefs;
}

/**
 * On Firefox, makes page.emulateMedia accept only what the browser was opened with (`media`): the same values are a
 * no-op, others throw naming openBrowser({ media }). Other options (media: 'print', forcedColors) throw too.
 */
export function firefoxEmulateMedia(page, media = {}) {
  const launched = { ...FIREFOX_DEFAULT, ...media };
  page.emulateMedia = async (options = {}) => {
    const differs = Object.entries(options).filter(([feature, value]) => {
      if (value === null || value === undefined) return false;
      if (!(feature in FIREFOX_MEDIA_PREFS)) return true;
      return value !== launched[feature];
    });
    if (differs.length)
      throw new Error(
        `page.emulateMedia(${JSON.stringify(Object.fromEntries(differs))}) cannot change a Firefox page over WebDriver BiDi; ` +
          `open the browser with openBrowser({ media: { colorScheme, reducedMotion } }) instead (KB-FF-MEDIA1)`,
      );
  };
}

/**
 * Runs `step(page)` on a page showing `media` and resolves to its result: the suite's own page, emulated, on Chromium
 * and WebKit; on Firefox a browser `open(media)` opens with those settings (the suite's page, closed after the step),
 * since its page cannot change them. `context` is the suite's openBrowser result.
 */
export async function inMedia(context, media, open, step) {
  firefoxMediaPrefs(media);
  if (context.hardware.browserName !== 'firefox') {
    await context.page.emulateMedia(media);
    return step(context.page);
  }
  const other = await open(media);
  try {
    return await step(other.page);
  } finally {
    await other.close();
  }
}

/**
 * On Firefox, makes `browser.newContext` and `browser.newPage` accept only the media the browser was launched with
 * (`prefs`, its firefoxUserPrefs): a context asking for the same gets the context without the option, one asking for
 * anything else throws naming launchBrowser({ media }). Over WebDriver BiDi the context option did nothing, with no
 * error, so a check of reduced motion ran with motion on (KB-FF-MEDIA2).
 */
export function firefoxContextMedia(browser, prefs = {}) {
  const launched = Object.fromEntries(
    Object.entries(FIREFOX_MEDIA_PREFS).map(([feature, { pref, values }]) => [
      feature,
      Object.keys(values).find((value) => values[value] === prefs[pref]) ?? FIREFOX_DEFAULT[feature],
    ]),
  );
  for (const name of ['newContext', 'newPage']) {
    const original = browser[name]?.bind(browser);
    if (!original) continue;
    browser[name] = async (options = {}) => {
      const { colorScheme, reducedMotion, ...rest } = options;
      const differs = Object.entries({ colorScheme, reducedMotion }).filter(
        ([feature, value]) => value !== undefined && value !== null && value !== launched[feature],
      );
      if (differs.length)
        throw new Error(
          `browser.${name}(${JSON.stringify(Object.fromEntries(differs))}) cannot set a Firefox context over WebDriver BiDi; ` +
            'launch the browser with launchBrowser({ media: { colorScheme, reducedMotion } }) instead (KB-FF-MEDIA2)',
        );
      return original(rest);
    };
  }
  return browser;
}
