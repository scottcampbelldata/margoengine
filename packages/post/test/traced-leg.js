// What a traced effect's --mode= leg can run on in the browser at hand. WebGPU lets a browser answer a request for the
// compatibility level with a full device, and Firefox and WebKit have no such level (as adapter-browser.mjs of
// @margoengine/webgl2-compat holds it), so there neither it nor the short device made at it exists: the page asks for
// the level, gets the full device and must trace on it (KB-FF-COMPATLEG1). Chromium must give the level.

/**
 * The leg for `--mode=` on `engine` (`browserType().name()`): `page` is the mode the page's tracedDevice gets, and
 * `full` says the leg expects the plain full device, with the traced assertions.
 */
export function tracedLeg(mode, engine) {
  const full = engine !== 'chromium' && (mode === 'compatibility' || mode === 'short');
  return { full, page: full ? 'compatibility' : mode };
}

/** Asserts the device a leg reports (traced-device.js `legDevice`) is the one its mode asked for. */
export function assertLegDevice(assert, leg, mode, device) {
  if (leg.full) assert.equal(device, 'webgpu', 'no compatibility level in this browser: the full device');
  else if (mode)
    assert.ok(device.includes(mode === 'half-float' ? '(half-float)' : 'compatibility level'), `${mode}: ${device}`);
}
