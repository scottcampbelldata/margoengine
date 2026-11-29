# Firefox stops requestAnimationFrame after a canvas presents frames from a destroyed device

Draft for bugzilla.mozilla.org, product Core, component Graphics: WebGPU. Not filed. Margo row: KB-FF-DESTROYPRESENT1 in
docs/known-bugs.md.

## Environment

- Firefox 161.0 (Mozilla's build), Windows 11, headless through WebDriver BiDi.
- GPU: NVIDIA RTX A6000.
- Edge 158.0.4370.45 on the same machine keeps its animation frames in every case below.

## Steps

1. Serve this folder over `http://localhost` and open `destroy-present.html` in Firefox with WebGPU enabled.
2. The page draws a WebGPU canvas each animation frame, calls `device.destroy()`, draws 3 more frames, then counts its
   animation frames for 3 seconds. `?frames=0` and `?frames=1` are controls.

## Expected

The page keeps receiving animation frames. A destroyed device's canvas should give invalid textures, not stop the
page's refresh.

## Actual

| Frames drawn after destroy | Firefox 161: frames in the next 3 s | Edge 158 |
|---|---|---|
| 0 | 112 | 171 |
| 1 | 115 | 169 |
| 3 | 0 (2 of 2 runs) | 169 (2 of 2 runs) |

No further `requestAnimationFrame` callback fires. In earlier probes, `unconfigure()` or configuring the canvas with a
new device did not bring them back. A driver script must poll with timers: a frame-based wait never ends.

## Result on this PC (2026-11-29)

Reproduces on Firefox 161.0; Edge 158 does not.

## Files

`destroy-present.html` (the repro, no libraries), `../run-page.mjs` (optional Playwright driver).
