// The start page settles before a suite leaves it (KB-FF-NAVIMPORT3). openBrowser opens every suite on its start page
// and many suites navigate at once (page.goto to the same page with a query, or another page). A start page that was
// still loading (its engine awaiting a module import, the WebGL2 layer's runtime for one) had that load cut off: Firefox
// reports a cut-off import of the page being left as a page error, Chromium aborts it quietly, and either way the
// page under test never finished starting. So the harness's page.goto and page.reload first wait for the start
// document to settle: no script of it in flight for QUIET_MS (a module import starts within a task of the one before
// it finishing). The wait for scripts is bounded and names what is still loading.
//
// Its downloads (fetch and XHR) are waited for too: Firefox delivers a cut-off fetch to the page being left while that
// page still runs, so a start page that rethrows a failed model load raises a page error before the next document
// commits (storm-light's models; Chromium stays quiet). A page may never stop fetching (a stream of tiles, a long
// poll), so past FETCH_MS the navigation proceeds instead of failing. Images and media do not hold it.
//
// A navigation that does not go through them (location.href or location.reload() in page.evaluate, a click on a
// link) is caught instead: a script request of the start document that the browser aborts is a navigation before the
// page settled (as is a main-frame navigation with start-page scripts in flight), recorded in `violations` and thrown
// by openBrowser's close.

/** How long the start document must have no script in flight. */
export const QUIET_MS = 250;
/** The longest wait for it; past this the navigation fails naming the scripts still loading. */
export const SETTLE_MS = 60_000;
/** The longest wait for its fetch and XHR requests; past this the navigation proceeds with them in flight. */
export const FETCH_MS = 15_000;
/** The failure texts of a request aborted by navigation (Chromium, Firefox, WebKit). */
export const ABORTED = /ERR_ABORTED|NS_BINDING_ABORTED|cancelled|Load request cancelled/i;

/**
 * Watches `page`'s start document and wraps page.goto and page.reload so they wait for it to settle. Call before the
 * start page is opened, and opened() once it has loaded. `now` and `sleep` are injectable for tests.
 */
export function settleStartPage(
  page,
  {
    quietMs = QUIET_MS,
    settleMs = SETTLE_MS,
    fetchMs = FETCH_MS,
    now = () => Date.now(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  const pending = new Set(),
    downloads = new Set(),
    violations = [];
  // The start document's scripts and downloads are counted from the harness's first navigation (opened() once it has
  // loaded) until the first wrapped navigation has seen them settle.
  let opened = false,
    left = false,
    lastActivity = now(),
    lastDownload = lastActivity;
  const main = (request) => {
    try {
      return request.frame() === page.mainFrame();
    } catch {
      return false; // a request of a frame already gone
    }
  };
  page.on('request', (request) => {
    if (left) return;
    const type = request.resourceType();
    if ((type !== 'script' && type !== 'fetch' && type !== 'xhr') || !main(request)) return;
    if (type === 'script') {
      pending.add(request);
      lastActivity = now();
    } else {
      downloads.add(request);
      lastDownload = now();
    }
  });
  const violation = (url) =>
    violations.push(
      `the suite left its start page while it loaded ${url} (navigate with page.goto or page.reload, which wait for the start page to settle; KB-FF-NAVIMPORT3)`,
    );
  const done = (request) => {
    if (downloads.delete(request)) lastDownload = now();
    if (pending.delete(request)) lastActivity = now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', (request) => {
    const script = pending.has(request);
    done(request);
    // A download cut off past the cap, or by the page itself, is not a violation.
    if (!script) return;
    if (ABORTED.test(request.failure()?.errorText ?? '')) violation(request.url());
  });
  // Chromium drops an aborted request of the document it leaves without a requestfailed event, so a main-frame
  // navigation that the wrappers did not start, while start-page scripts are in flight, is recorded too.
  page.on('framenavigated', (frame) => {
    if (!opened || left || frame !== page.mainFrame() || !pending.size) return;
    const urls = [...pending].map((r) => r.url());
    pending.clear();
    for (const url of urls) violation(url);
  });
  const settle = async () => {
    // The harness's own first navigation opens the start page; there is nothing to wait for before it.
    if (left || !opened) return;
    const start = now();
    for (;;) {
      const scripts = !pending.size && now() - lastActivity >= quietMs,
        fetched = (!downloads.size && now() - lastDownload >= quietMs) || now() - start >= fetchMs;
      if (scripts && fetched) break;
      if (!scripts && now() - start > settleMs)
        throw new Error(
          `the start page did not settle within ${settleMs / 1000} s; still loading: ${[...pending]
            .map((r) => r.url())
            .slice(0, 10)
            .join(', ')}`,
        );
      // Sleep out what is left of the quiet time; look again every quietMs while something is in flight.
      const since = now() - (scripts ? lastDownload : lastActivity);
      await sleep(Math.max(10, since < quietMs ? quietMs - since : quietMs));
    }
    left = true;
    downloads.clear();
  };
  for (const name of ['goto', 'reload']) {
    const original = page[name].bind(page);
    page[name] = async (...args) => {
      await settle();
      return original(...args);
    };
  }
  return {
    violations,
    settle,
    pending,
    downloads,
    /** The harness opened the start page: wrapped navigations wait for it from now on. */
    opened() {
      opened = true;
    },
    /** A reload the dev server forced during startup aborted the start page's scripts: not the suite's doing. */
    forgive() {
      violations.length = 0;
    },
  };
}
