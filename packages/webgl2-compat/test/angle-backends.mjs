// The real ANGLE back ends of each platform, with the WebGL renderer string each must report. Forcing a back end the
// platform does not have (d3d11 on macOS) makes Chromium fall back to SwiftShader, which openBrowser refuses, so each
// platform names its own (lane L, 2026-11-10).
export const ANGLE_BACKENDS = {
  win32: [
    ['d3d11', /Direct3D11/],
    ['vulkan', /Vulkan/],
  ],
  darwin: [['metal', /Metal/]],
  linux: [
    ['vulkan', /Vulkan/],
    ['gl', /OpenGL/],
  ],
};

// Firefox picks its own WebGL back end and has no switch for it (Chromium's --use-angle does nothing there): ANGLE
// Direct3D 11 on Windows, and the system's GL elsewhere. So on Firefox each check runs the one back end Firefox gives,
// matched by its renderer where it is ANGLE, once (KB-FF-ANGLEPICK1; the Vulkan leg failed on Firefox 161).
export const FIREFOX_BACKENDS = {
  win32: [['d3d11', /Direct3D11/]],
};

/**
 * The back ends a check runs for `platform` in `browserName` (openBrowser's `hardware.browserName`), each
 * `[backend, renderer, args]`: the renderer string the browser must report and the launch switches that pick it.
 */
export function angleBackends(platform, browserName) {
  if (browserName === 'firefox') return (FIREFOX_BACKENDS[platform] ?? [['default', /./]]).map(([b, r]) => [b, r, []]);
  const list = ANGLE_BACKENDS[platform];
  if (!list) throw new Error(`No ANGLE backends listed for ${platform}; add its real backends to ANGLE_BACKENDS`);
  return list.map(([b, r]) => [b, r, [`--use-angle=${b}`]]);
}
