import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  browserLabel,
  chromiumExecutablePath,
  chromiumLaunchOptions,
  FIREFOX_WEBGPU_PREFS,
  FIREFOX_WARNING_PREFS,
  firefoxExecutable,
  firefoxHome,
  firefoxLaunchOptions,
  LAUNCH_FAILED,
  launchBrowser,
  launchArgs,
  resolveBrowser,
  skipSuite,
  softwareAdapterReason,
  unsupportedReason,
} from '../scripts/lib/browser.mjs';

const pick = (env = {}, platform = 'win32', argv = []) => resolveBrowser({ env, platform, argv });

test('Windows defaults to Edge, as every browser check always did', () => {
  const browser = pick();
  assert.equal(browser.name, 'edge');
  assert.equal(browser.channel, 'msedge');
  assert.equal(browser.explicit, false);
  assert.deepEqual(launchArgs(browser, [], { gpu: () => undefined }), []);
  assert.equal(browserLabel({ env: {}, platform: 'win32', argv: [] }), 'msedge');
});

test('Linux and macOS default to Playwright chromium, never the msedge channel (regression: no /opt/microsoft/msedge)', () => {
  for (const platform of ['linux', 'darwin']) {
    const browser = pick({}, platform);
    assert.equal(browser.name, 'chromium');
    assert.equal(browser.channel, undefined);
    assert.ok(launchArgs(browser).includes('--enable-unsafe-webgpu'));
  }
  for (const flag of ['--enable-features=Vulkan', '--use-angle=vulkan'])
    assert.ok(launchArgs(pick({}, 'linux')).includes(flag), flag);
});

test('macOS asks ANGLE for Metal (regression: the headless shell got SwiftShader); Windows and Linux are unchanged', () => {
  assert.deepEqual(launchArgs(pick({}, 'darwin'), ['--x']), ['--enable-unsafe-webgpu', '--use-angle=metal', '--x']);
  assert.deepEqual(launchArgs(pick({ MARGO_BROWSER: 'chrome' }, 'darwin')), [
    '--enable-unsafe-webgpu',
    '--use-angle=metal',
  ]);
  assert.ok(!launchArgs(pick({ MARGO_SOFTWARE_GPU: '1' }, 'darwin')).includes('--use-angle=metal'));
  assert.deepEqual(launchArgs(pick({}, 'darwin'), [], { webgpu: false }), []);
  assert.ok(!launchArgs(pick({}, 'linux')).includes('--use-angle=metal'));
  assert.deepEqual(launchArgs(pick({}, 'linux')), [
    '--enable-unsafe-webgpu',
    '--enable-features=Vulkan',
    '--use-angle=vulkan',
  ]);
  assert.ok(!launchArgs(pick({ MARGO_BROWSER: 'chrome' }), [], { gpu: () => undefined }).includes('--use-angle=metal'));
});

test('a software or fallback WebGPU adapter is refused unless software was asked for', () => {
  const swift = { vendor: 'google', architecture: 'swiftshader', device: '', description: '', fallback: true };
  const metal = { vendor: 'apple', architecture: 'metal-3', device: '', description: '', fallback: false };
  const reason = softwareAdapterReason(pick({}, 'darwin'), swift);
  assert.match(reason, /software one .*swiftshader.* on darwin/);
  assert.match(softwareAdapterReason(pick({}, 'linux'), { ...swift, fallback: null }), /software/);
  assert.match(softwareAdapterReason(pick({}, 'linux'), { ...metal, fallback: true }), /software/);
  assert.equal(softwareAdapterReason(pick({}, 'darwin'), metal), null);
  assert.equal(softwareAdapterReason(pick({ MARGO_SOFTWARE_GPU: '1' }, 'linux'), swift), null);
  assert.equal(softwareAdapterReason(pick({}, 'linux'), null), null);
});

test('MARGO_BROWSER, --browser and the older BROWSER_CHANNEL pick the browser, in that order', () => {
  assert.equal(pick({ MARGO_BROWSER: 'chrome' }).channel, 'chrome');
  assert.equal(pick({ MARGO_BROWSER: 'FireFox' }).name, 'firefox');
  assert.equal(pick({ BROWSER_CHANNEL: 'msedge' }, 'linux').name, 'edge');
  assert.equal(pick({ BROWSER_CHANNEL: 'bundled' }).name, 'chromium');
  assert.equal(pick({ MARGO_BROWSER: 'chrome', BROWSER_CHANNEL: 'msedge' }).name, 'chrome');
  assert.equal(pick({ MARGO_BROWSER: 'chrome' }, 'win32', ['--browser=firefox']).name, 'firefox');
  assert.equal(resolveBrowser({ name: 'chrome', env: { MARGO_BROWSER: 'firefox' } }).name, 'chrome');
});

test('an unknown browser names the accepted values', () => {
  assert.throws(() => pick({ MARGO_BROWSER: 'safari' }), /MARGO_BROWSER to one of edge, chrome, chromium, firefox/);
});

const LUID = '--use-adapter-luid=0,79477';
const fakeGpu = () => LUID;

test('Edge on Windows adds only the adapter switch; Chrome and Chromium also get the WebGPU switch; BROWSER_EXECUTABLE passes through', () => {
  const gpu = fakeGpu;
  assert.deepEqual(launchArgs(pick({ MARGO_BROWSER: 'edge' }), ['--x'], { gpu }), [LUID, '--x']);
  assert.deepEqual(launchArgs(pick({ MARGO_BROWSER: 'chrome' }), ['--x'], { gpu }), [
    '--enable-unsafe-webgpu',
    LUID,
    '--x',
  ]);
  assert.deepEqual(launchArgs(pick({ MARGO_BROWSER: 'chromium' }), ['--x'], { gpu }), [
    '--enable-unsafe-webgpu',
    LUID,
    '--x',
  ]);
  assert.equal(pick({ BROWSER_EXECUTABLE: 'C:/b/chrome.exe' }).executablePath, 'C:/b/chrome.exe');
  assert.equal(pick({}).executablePath, undefined);
});

test('the adapter lookup runs only on Windows Chromium-family launches with WebGPU on and no SwiftShader (bug 33)', () => {
  let calls = 0;
  const gpu = () => (calls++, LUID);
  for (const platform of ['linux', 'darwin'])
    assert.ok(!launchArgs(pick({}, platform), [], { gpu }).includes(LUID), platform);
  assert.ok(!launchArgs(pick({ MARGO_SOFTWARE_GPU: '1' }), [], { gpu }).includes(LUID));
  assert.deepEqual(launchArgs(pick({}), ['--disable-gpu'], { webgpu: false, gpu }), ['--disable-gpu']);
  assert.deepEqual(launchArgs(pick({ MARGO_BROWSER: 'firefox' }), [], { gpu }), []);
  assert.equal(calls, 0, 'no lookup was made for any of those');
  assert.deepEqual(launchArgs(pick({}), [], { gpu: () => undefined }), [], 'no switch when there is nothing to choose');
  assert.deepEqual(chromiumLaunchOptions({ env: { MARGO_GPU_LUID: '0,79477' }, platform: 'win32', argv: [] }).args, [
    LUID,
  ]);
});

test('MARGO_GPU_LUID and MARGO_GPU=default need no lookup', () => {
  assert.deepEqual(launchArgs(pick({ MARGO_GPU_LUID: '0,90115' })), ['--use-adapter-luid=0,90115']);
  assert.deepEqual(launchArgs(pick({ MARGO_GPU: 'default' })), []);
});

test('MARGO_SOFTWARE_GPU=1 selects SwiftShader as the WebGPU adapter', () => {
  const args = launchArgs(pick({ MARGO_SOFTWARE_GPU: '1' }, 'linux'), ['--x']);
  for (const flag of ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--x'])
    assert.ok(args.includes(flag), flag);
  assert.equal(new Set(args).size, args.length, 'no repeated switch');
  assert.ok(!launchArgs(pick({}, 'linux')).includes('--use-webgpu-adapter=swiftshader'));
});

test('a caller that needs no GPU gets none of the WebGPU switches', () => {
  assert.deepEqual(launchArgs(pick({}, 'linux'), ['--disable-gpu'], { webgpu: false }), ['--disable-gpu']);
});

test('Firefox runs WebGPU steps, forced-compatibility runs included; only Chromium-only steps are refused', () => {
  for (const env of [{ MARGO_BROWSER: 'firefox' }, { MARGO_BROWSER: 'firefox', MARGO_COMPAT: '1' }]) {
    const firefox = pick(env);
    assert.equal(firefox.engine, 'firefox');
    assert.equal(unsupportedReason(firefox), null, JSON.stringify(env));
    assert.equal(unsupportedReason(firefox, 'none'), null);
    assert.match(unsupportedReason(firefox, 'chromium'), /needs a Chromium browser, not firefox/);
    assert.deepEqual(launchArgs(firefox, ['--x']), [], 'no Chromium switches');
  }
  assert.equal(pick({ MARGO_BROWSER: 'firefox' }, 'win32', ['--compat']).webgpu, true);
  for (const name of ['edge', 'chrome', 'chromium'])
    assert.equal(unsupportedReason(pick({ MARGO_BROWSER: name })), null);
});

const fakeFirefox = (path = 'C:/redirected/ms-playwright/firefox-1/firefox/firefox.exe') => {
  const launched = [];
  return {
    launched,
    launcher: {
      executablePath: () => path,
      launch: async (options) => (launched.push(options), { close: async () => {} }),
    },
  };
};

test('a WebGPU step in Firefox launches headed with the WebGPU prefs, by the real path of the install', async () => {
  const { launched, launcher } = fakeFirefox();
  const real = (path) => path.replace('C:/redirected/', 'C:/real/');
  const options = firefoxLaunchOptions(
    pick({ MARGO_BROWSER: 'firefox' }),
    { headless: true, timeout: 5 },
    { launcher, realpath: real },
  );
  assert.deepEqual(options, {
    headless: false,
    timeout: 5,
    args: ['-wait-for-browser'],
    firefoxUserPrefs: {
      'dom.webgpu.enabled': true,
      'gfx.webgpu.ignore-blocklist': true,
      'webgl.max-warnings-per-context': 1_000_000,
    },
    executablePath: 'C:/real/ms-playwright/firefox-1/firefox/firefox.exe',
  });
  assert.deepEqual({ ...FIREFOX_WEBGPU_PREFS, ...FIREFOX_WARNING_PREFS }, options.firefoxUserPrefs);
  // Through launchBrowser, as every suite calls it: needs defaults to 'webgpu'.
  const opened = await launchBrowser({
    env: { MARGO_BROWSER: 'firefox' },
    platform: 'win32',
    argv: [],
    headless: true,
    launchers: { chromium: missing('chromium'), firefox: launcher },
    report: (text) => assert.fail(text),
    exit: (code) => assert.fail(`exit ${code}`),
  });
  assert.equal(typeof opened.close, 'function');
  assert.equal(launched.length, 1);
  assert.equal(launched[0].headless, false);
  assert.equal(launched[0].firefoxUserPrefs['dom.webgpu.enabled'], true);
  assert.ok(launched[0].executablePath.endsWith('firefox.exe'));
});

test('Firefox: a step that needs no WebGPU keeps its headless choice; caller prefs win; the executable order is option, BROWSER_EXECUTABLE, install', () => {
  const { launcher } = fakeFirefox('/pw/firefox');
  const same = (path) => path;
  const firefox = pick({ MARGO_BROWSER: 'firefox' });
  const none = firefoxLaunchOptions(
    firefox,
    { headless: true, firefoxUserPrefs: { 'dom.webgpu.enabled': false, 'x.y': 1 } },
    { needs: 'none', launcher, realpath: same },
  );
  assert.equal(none.headless, true);
  assert.deepEqual(none.firefoxUserPrefs, {
    'dom.webgpu.enabled': false,
    'gfx.webgpu.ignore-blocklist': true,
    'webgl.max-warnings-per-context': 1_000_000,
    'x.y': 1,
  });
  assert.equal(none.executablePath, '/pw/firefox');
  const fromEnv = pick({ MARGO_BROWSER: 'firefox', BROWSER_EXECUTABLE: '/own/firefox' });
  assert.equal(firefoxLaunchOptions(fromEnv, {}, { launcher, realpath: same }).executablePath, '/own/firefox');
  assert.equal(
    firefoxLaunchOptions(fromEnv, { executablePath: '/replay/firefox' }, { launcher, realpath: same }).executablePath,
    '/replay/firefox',
  );
});

test('Firefox on macOS starts with a private home, so it never needs ~/Library/Application Support/Firefox (regression: exit 3, "Could not find profile folder.")', async () => {
  const { launcher, launched } = fakeFirefox('/pw/firefox');
  const same = (path) => path;
  const home = '/tmp/margo-firefox-home-x';
  const mac = firefoxLaunchOptions(
    pick({ MARGO_BROWSER: 'firefox' }, 'darwin'),
    { env: { PATH: '/bin' } },
    { launcher, realpath: same, home },
  );
  assert.deepEqual(mac.env, { PATH: '/bin', CFFIXED_USER_HOME: home });
  const own = firefoxLaunchOptions(
    pick({ MARGO_BROWSER: 'firefox' }, 'darwin'),
    { env: { CFFIXED_USER_HOME: '/mine' } },
    { launcher, realpath: same, home },
  );
  assert.deepEqual(own.env, { CFFIXED_USER_HOME: '/mine' });
  for (const platform of ['win32', 'linux'])
    assert.equal(
      firefoxLaunchOptions(pick({ MARGO_BROWSER: 'firefox' }, platform), {}, { launcher, realpath: same }).env,
      undefined,
    );
  // Through launchBrowser, as every suite calls it.
  const opened = await launchBrowser({
    env: { MARGO_BROWSER: 'firefox' },
    platform: 'darwin',
    argv: [],
    launchers: { chromium: missing('chromium'), firefox: launcher },
    makeHome: () => '/tmp/fixed-home',
    report: (text) => assert.fail(text),
    exit: (code) => assert.fail(`exit ${code}`),
  });
  assert.equal(launched.at(-1).env.CFFIXED_USER_HOME, '/tmp/fixed-home');
  await opened.close();
  const made = [];
  const dir = firefoxHome({ make: (path, options) => made.push([path, options]) });
  assert.match(dir, /margo-firefox-home$/);
  assert.deepEqual(made, [[dir, { recursive: true }]]);
});

test('firefoxExecutable resolves the real path, keeps a path it cannot resolve, and gives up only without a launcher path', () => {
  assert.equal(firefoxExecutable({ executablePath: () => '/a' }, { realpath: () => '/b' }), '/b');
  const missingFile = () => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };
  assert.equal(firefoxExecutable({ executablePath: () => '/a' }, { realpath: missingFile }), '/a');
  assert.equal(firefoxExecutable({ executablePath: missingFile }), undefined);
  assert.equal(firefoxExecutable(undefined), undefined);
});

test('skipSuite says "skipped" with the reason and exits 0, never printing a pass', () => {
  const lines = [];
  let code;
  skipSuite('no WebGPU in firefox', { suite: 'check-x.mjs', out: (l) => lines.push(l), exit: (c) => (code = c) });
  assert.deepEqual(lines, ['check-x.mjs: skipped: no WebGPU in firefox']);
  assert.equal(code, 0);
});

test('chromiumLaunchOptions carries channel, executable and args for a caller with its own Playwright', () => {
  const options = chromiumLaunchOptions({
    env: { MARGO_BROWSER: 'chrome', BROWSER_EXECUTABLE: '/b/chrome' },
    platform: 'linux',
    argv: [],
    args: ['--disable-gpu'],
    webgpu: false,
    headless: true,
  });
  assert.deepEqual(options, {
    headless: true,
    args: ['--disable-gpu'],
    channel: 'chrome',
    executablePath: '/b/chrome',
  });
});

test('a Chromium-only suite run with MARGO_BROWSER=firefox prints the skip and exits 0 without launching', () => {
  const script = `import { launchBrowser } from ${JSON.stringify(new URL('../scripts/lib/browser.mjs', import.meta.url).href)};
    await launchBrowser({ headless: true, needs: 'chromium' }); console.log('LAUNCHED');`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, MARGO_BROWSER: 'firefox' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /skipped: needs a Chromium browser, not firefox/);
  assert.doesNotMatch(run.stdout, /LAUNCHED/);
});

const missing = (what) => ({
  launch: async () => {
    throw new Error(
      `browserType.launch: Executable doesn't exist at C:\\x\\${what}.exe\n    at stack frame 1\n    at stack frame 2`,
    );
  },
});
const attempt = async (env, launchers = { chromium: missing('chromium'), firefox: missing('firefox') }) => {
  const printed = [];
  let code;
  await launchBrowser({
    env,
    platform: 'linux',
    argv: [],
    needs: 'none',
    launchers,
    report: (text) => printed.push(text),
    exit: (c) => {
      code = c;
    },
  });
  return { text: printed.join('\n'), code };
};

test('Chromium uses an owned loopback launch server and terminates through its driver API', async () => {
  const closed = [];
  const client = {
    close: async () => {
      closed.push('client');
    },
  };
  const hosted = [];
  const host = {
    pid: 10,
    wsEndpoint: 'ws://127.0.0.1:1234/owned',
    process: { pid: 999 },
    end: async (children) => {
      closed.push(['host end', children]);
      return { browser: 10, children: children ?? [] };
    },
    finished: async () => ({ done: true, survivors: [], elapsedMs: 1 }),
    release: () => closed.push('host released'),
  };
  const browser = await launchBrowser({
    env: { MARGO_BROWSER: 'chromium' },
    platform: 'linux',
    argv: [],
    needs: 'none',
    headless: true,
    launchers: {
      chromium: {
        launch: async () => assert.fail('a launch client cannot own forced process cleanup'),
        connect: async (endpoint, options) => {
          assert.equal(endpoint, host.wsEndpoint);
          assert.equal(options.timeout, 30000);
          return client;
        },
      },
    },
    hosting: async (options) => {
      assert.equal(options.host, '127.0.0.1');
      assert.equal(options.headless, true);
      hosted.push(options);
      return host;
    },
    report: (message) => assert.fail(message),
    exit: (code) => assert.fail(`launch failed ${code}`),
  });
  assert.equal(hosted.length, 1);
  await browser.close();
  assert.deepEqual(closed, [['host end', null], 'client', 'host released']);
});

test('webkit is Playwright WebKit: it has WebGPU, takes no Chromium switches, and is refused Chromium-only steps', async () => {
  const browser = pick({ MARGO_BROWSER: 'webkit' }, 'darwin');
  assert.equal(browser.name, 'webkit');
  assert.equal(browser.engine, 'webkit');
  assert.equal(browser.channel, undefined);
  assert.equal(unsupportedReason(browser), null);
  assert.match(unsupportedReason(browser, 'chromium'), /needs a Chromium browser, not webkit/);
  assert.deepEqual(launchArgs(browser, ['--x']), []);
  const launched = [];
  const opened = await launchBrowser({
    env: { MARGO_BROWSER: 'webkit' },
    platform: 'darwin',
    argv: [],
    headless: false,
    launchers: {
      chromium: missing('chromium'),
      firefox: missing('firefox'),
      webkit: { launch: async (options) => (launched.push(options), { close: async () => {} }) },
    },
  });
  assert.equal(typeof opened.close, 'function');
  assert.deepEqual(launched, [{ headless: false }]);
  const { text } = await attempt(
    { MARGO_BROWSER: 'webkit' },
    { chromium: missing('chromium'), webkit: missing('webkit') },
  );
  assert.ok(text.includes('npx playwright install webkit'), text);
});

test('a browser that cannot launch prints the browser, the install command and MARGO_BROWSER, with no stack trace (bug 28)', async () => {
  for (const [browser, command] of [
    ['firefox', 'npx playwright install firefox'],
    ['chromium', 'npx playwright install chromium'],
  ]) {
    const { text, code } = await attempt({ MARGO_BROWSER: browser });
    assert.equal(code, LAUNCH_FAILED);
    assert.notEqual(code, 0);
    assert.ok(text.includes(`cannot start ${browser}`), text);
    assert.ok(text.includes(command), text);
    assert.ok(text.includes('MARGO_BROWSER'), text);
    assert.doesNotMatch(text, /at stack frame|browserType\.launch/);
  }
  const chrome = await attempt({ MARGO_BROWSER: 'chrome' });
  assert.match(chrome.text, /install Google Chrome/);
});

test('a browser that launches is returned and nothing is reported', async () => {
  const browser = { fake: true };
  const { text, code } = await attempt({ MARGO_BROWSER: 'chromium' }, { chromium: { launch: async () => browser } });
  assert.equal(text, '');
  assert.equal(code, undefined);
});

const fakeChromium = (path = 'C:/redirected/ms-playwright/chromium-1/chrome-win64/chrome.exe') => {
  const launched = [];
  return {
    launched,
    launcher: {
      executablePath: () => path,
      launch: async (options) => (launched.push(options), { close: async () => {} }),
    },
  };
};
const realOf = (path) => path.replace('C:/redirected/', 'C:/real/');

test('headed Playwright Chromium starts by the real path of its install (regression: spawn UNKNOWN from a packaged app)', async () => {
  const { launched, launcher } = fakeChromium();
  const browser = pick({ MARGO_BROWSER: 'chromium' });
  assert.equal(
    chromiumExecutablePath(browser, undefined, { headless: false }, { launcher, realpath: realOf }),
    'C:/real/ms-playwright/chromium-1/chrome-win64/chrome.exe',
  );
  // Through launchBrowser, as every suite calls it (no browser host: the fake has no connect()).
  await launchBrowser({
    env: { MARGO_BROWSER: 'chromium' },
    platform: 'win32',
    argv: [],
    headless: false,
    launchers: { chromium: launcher, firefox: missing('firefox') },
    report: (text) => assert.fail(text),
    exit: (code) => assert.fail(`exit ${code}`),
  });
  assert.equal(launched.length, 1);
  assert.ok(launched[0].executablePath.endsWith('chrome.exe'));
  assert.equal(launched[0].headless, false);
});

test('Chromium: headless, Edge, Chrome, an explicit executable and a missing install keep their start unchanged', async () => {
  const { launcher } = fakeChromium();
  const same = (path) => path;
  const chromium = pick({ MARGO_BROWSER: 'chromium' });
  // Headless Playwright Chromium keeps its own headless shell (no executablePath), set or unset.
  assert.equal(chromiumExecutablePath(chromium, undefined, {}, { launcher, realpath: same }), undefined);
  assert.equal(
    chromiumExecutablePath(chromium, undefined, { headless: true }, { launcher, realpath: same }),
    undefined,
  );
  // A channel (Edge, Chrome) with no install under the env's roots starts through Playwright's own channel lookup
  // (an install that is found starts from its version folder: tests/browser-channel-install.test.js).
  assert.equal(chromiumExecutablePath(pick(), 'msedge', { headless: false }, { launcher, realpath: same }), undefined);
  assert.equal(
    chromiumExecutablePath(
      pick({ MARGO_BROWSER: 'chrome' }),
      'chrome',
      { headless: false },
      { launcher, realpath: same },
    ),
    undefined,
  );
  // An executable the caller or BROWSER_EXECUTABLE names wins.
  const own = pick({ MARGO_BROWSER: 'chromium', BROWSER_EXECUTABLE: '/own/chrome' });
  assert.equal(
    chromiumExecutablePath(own, undefined, { headless: false }, { launcher, realpath: same }),
    '/own/chrome',
  );
  assert.equal(
    chromiumExecutablePath(
      chromium,
      undefined,
      { headless: false, executablePath: '/mine' },
      { launcher, realpath: same },
    ),
    '/mine',
  );
  // No launcher path: Playwright's own launch reports it.
  assert.equal(
    chromiumExecutablePath(chromium, undefined, { headless: false }, { launcher: {}, realpath: same }),
    undefined,
  );
  // launchBrowser: a headless chromium and an Edge launch carry no executablePath.
  for (const [env, headless] of [
    [{ MARGO_BROWSER: 'chromium' }, true],
    [{ MARGO_BROWSER: 'edge' }, false],
  ]) {
    const { launched, launcher: fake } = fakeChromium();
    await launchBrowser({
      env,
      platform: 'win32',
      argv: [],
      headless,
      launchers: { chromium: fake, firefox: missing('firefox') },
    });
    assert.equal('executablePath' in launched[0], false, JSON.stringify(env));
  }
});

test('firefox-native drives a shipped Firefox over the moz-firefox channel, and a named Firefox starts by its real path (KB5076)', () => {
  const { launcher } = fakeFirefox('/pw/firefox');
  const real = (path) => path.replace('/Local/', '/Packages/App/LocalCache/Local/');
  const native = pick({ MARGO_BROWSER: 'firefox-native' });
  assert.equal(native.engine, 'firefox');
  assert.equal(native.channel, 'moz-firefox');
  assert.equal(browserLabel({ env: { MARGO_BROWSER: 'firefox-native' }, platform: 'win32', argv: [] }), 'moz-firefox');
  // No binary named: Playwright's moz-firefox channel finds the install; never Playwright's own patched build.
  const found = firefoxLaunchOptions(native, {}, { launcher, realpath: real });
  assert.equal(found.channel, 'moz-firefox');
  assert.equal(found.executablePath, undefined);
  assert.equal(found.headless, false, 'WebGPU steps run headed');
  assert.equal(found.firefoxUserPrefs['dom.webgpu.enabled'], true);
  // A packaged app sees %LOCALAPPDATA% redirected: the named binary starts by its real path (spawn UNKNOWN otherwise).
  const named = pick({ MARGO_BROWSER: 'firefox-native', BROWSER_EXECUTABLE: '/Users/u/Local/ff/firefox.exe' });
  assert.equal(
    firefoxLaunchOptions(named, {}, { launcher, realpath: real }).executablePath,
    '/Users/u/Packages/App/LocalCache/Local/ff/firefox.exe',
  );
  const own = pick({ MARGO_BROWSER: 'firefox', BROWSER_EXECUTABLE: '/Users/u/Local/ff/firefox.exe' });
  const ownOptions = firefoxLaunchOptions(own, {}, { launcher, realpath: real });
  assert.equal(ownOptions.executablePath, '/Users/u/Packages/App/LocalCache/Local/ff/firefox.exe');
  assert.equal(ownOptions.channel, undefined, 'plain firefox keeps Playwright\'s own protocol');
});

test("Firefox on Windows keeps its launcher as the browser's parent, so a tree kill ends the browser (regression: KB-FF-ORPHAN1, a timed-out suite left Firefox running)", () => {
  const { launcher } = fakeFirefox();
  const same = (path) => path;
  for (const name of ['firefox', 'firefox-native']) {
    const windows = pick({ MARGO_BROWSER: name, BROWSER_EXECUTABLE: 'C:/ff/firefox.exe' });
    assert.deepEqual(firefoxLaunchOptions(windows, {}, { launcher, realpath: same }).args, ['-wait-for-browser']);
    assert.deepEqual(
      firefoxLaunchOptions(windows, { args: ['-x', '-wait-for-browser'] }, { launcher, realpath: same }).args,
      ['-x', '-wait-for-browser'],
    );
    const linux = pick({ MARGO_BROWSER: name, BROWSER_EXECUTABLE: '/ff/firefox' }, 'linux');
    assert.equal(firefoxLaunchOptions(linux, {}, { launcher, realpath: same }).args, undefined);
  }
});
