# Firefox ignores depthReadOnly and stencilReadOnly on createRenderBundleEncoder

Draft for bugzilla.mozilla.org, product Core, component Graphics: WebGPU. Not filed. Margo row: KB-FF-BUNDLEFLAGS1 in docs/known-bugs.md.

## Environment

- Firefox 161.0 (Mozilla's build), Windows 11, headless through WebDriver BiDi.
- GPU: NVIDIA RTX A6000.
- Edge 158.0.4370.45 on the same machine accepts every case below.

## Steps

1. Serve this folder over `http://localhost` and open `bundle-flags.html` in Firefox with WebGPU enabled.
2. The page makes render bundles with `depthReadOnly` and `stencilReadOnly` and runs each in a pass with the same flags.

## Expected

All five rows say `ok`: each bundle's flags equal its pass's flags.

## Actual

Only the control (nothing read-only) is accepted. Every bundle reports `false` for the flag it was asked to set, for
example on `depth24plus-stencil8` with both aspects read-only:

```
Render bundle has incompatible read-only flags: bundle has flags depth = false and stencil = false, while the pass has
flags depth = true and stencil = true. Read-only renderpasses are only compatible with read-only bundles for that aspect.
```

On `depth32float` the bundle reports `depth = false and stencil = true`: the missing stencil aspect counts as
read-only, the requested depth flag is dropped.

## Effect

No render bundle can run in a pass that holds a depth or stencil aspect read-only.

## Result on this PC (2026-11-29)

Reproduces on Firefox 161.0 (four of five rows rejected); Edge 158 accepts all five.

## Files

`bundle-flags.html` (the repro, no libraries), `../run-page.mjs` (optional Playwright driver).
