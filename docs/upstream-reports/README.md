# Upstream report drafts

One folder per known-bugs row whose cause is in a browser, driver or library. Each has `report.md` (a draft in that project's bug-report format:
environment, steps, expected, actual, the result on the workstation) and the smallest page or script that shows it, written without Margo code. Nothing here has been filed or sent;
the owner files them.

Use the known-bugs ID for the folder and both ID cells in the table. IDs can include hyphens.

`run-page.mjs` is an optional Playwright driver for the pages: `node docs/upstream-reports/run-page.mjs docs/upstream-reports/<id>/<page>.html --browser=edge|chrome|firefox|webkit [--query=...] [--luid=high,low] [--shots=N]` (`--shots` screenshots the first canvas between a page's N steps).

| Row | Folder | Goes to | Still reproduces (2026-11-11) |
|---|---|---|---|
| KB0003 | `KB0003` | Mozilla (Firefox WebGPU) | yes, Firefox 157 |
| KB0171 | `KB0171` | AMD, Dawn, ANGLE | yes, on the AMD RDNA2 iGPU of the workstation; not on the RTX A6000 |
| KB0401 | `KB0401` | WebKit | not run here (no MediaRecorder in Playwright WebKit for Windows); Mac record only |
| KB0425 | `KB0425` | WebKit | not run here (no WebGPU in Playwright WebKit for Windows); Mac record only |
| KB1703 | `KB1703` | Microsoft, Chromium | multi-second case not reproduced on a quiet PC; latency grows with load |
| KB1042f | `KB1042f` | ANGLE, NVIDIA | standalone page does not trigger it (0 of 300 frames); full Margo grid still does (KB5822a) |
| KB2224c | `KB2224c` | Playwright, WebKit | draft only, no repro |
| KB2426 | `KB2426` | NVIDIA | evidence only, no trigger |
| KB2481 | `KB2481` | Intel, NVIDIA | NVIDIA half yes; Intel half yes, Arc 140V with msaa-additive-repeat.html (2026-11-21) |
| KB3497 | `KB3497` | NVIDIA (via KB3508) | link to KB3508 not proven |
| KB3508 | `KB3508` | NVIDIA, Dawn, ANGLE | yes, RTX A6000 (WebGPU and WebGL2 on ANGLE D3D11); exact on an Intel Arc 140V, ANGLE D3D11 (2026-11-21) |
| KB5185b | `KB5185b` | ANGLE, NVIDIA | draft only, no standalone repro |
| KB5247d | `KB5247d` | ANGLE, NVIDIA | draft; also holds KB5822a's candidate page `hdr-resolve-repeat.html`: exact on an Intel Arc 140V under ANGLE D3D11 and Vulkan (2026-11-25), not yet run on the RTX A6000 |
| KB5700f | `KB5700f` | NVIDIA, Dawn, ANGLE | yes, RTX A6000 (fold-blend-repeat.html, D3D12 and ANGLE D3D11); exact on AMD and Apple |
| KB6171a | `KB6171a` | ANGLE, Apple | draft only, needs a Mac |
| KBL3c | `KBL3c` | Mozilla (Firefox WebGL) | yes, Firefox 157 |
| KB-WEBKIT-BITMAPALPHA1 | `KB-WEBKIT-BITMAPALPHA1` | WebKit | yes, Playwright WebKit 27.2 on Windows (2026-11-27) |
| KB-COMPAT-LOSTWHY1 | `KB-COMPAT-LOSTWHY1` | WebKit | yes, Playwright WebKit 27.2 on Windows, RTX A6000 (2026-11-27: a 15 s call loses the context every time; Edge 158 waits 30 s) |
| KB-ANGLE-CAPTUREDRAW1 | `KB-ANGLE-CAPTUREDRAW1` | ANGLE, Chromium, NVIDIA | yes, RTX A6000, Edge 158, ANGLE D3D11 (2026-11-27: 6 of 120 cycles with `run-page.mjs --shots=30`, 0 of 180 without captures) |
| KB-WATER-FLOODFILM-COMPAT1 | `KB-WATER-FLOODFILM-COMPAT1` | ANGLE, Intel | yes, Intel Arc 140V, ANGLE D3D11 (2026-11-21: 6 of 32 launches); draft only, no standalone repro |
| KB-FF-BUNDLEFLAGS1 | `KB-FF-BUNDLEFLAGS1` | Mozilla (Firefox WebGPU) | yes, Firefox 161.0, RTX A6000 (2026-11-29: four of five cases rejected; Edge 158 accepts all) |
| KB-FF-DESTROYPRESENT1 | `KB-FF-DESTROYPRESENT1` | Mozilla (Firefox WebGPU) | yes, Firefox 161.0, RTX A6000 (2026-11-29: 2 of 2 runs get no animation frame after 3 presents; Edge 158 unaffected) |
