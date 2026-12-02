# Fail-open gates: audit of 2026-12-02 (P1 work list)

AGENTS.md, "Every mandatory gate fails closed": a check that cannot do its job fails; PASS, FAIL and NOT RUN are
separate; every gate is tested against a planted defect. A read-only audit of `main` at 5b0d9a3ce5 found the gates
below still failing open. Most gates already fail closed: `run-with-timeout`, `verify`, `runLimited`, the shot queue's
job runner, `push:main`, `check:merge`, `api-report`, the `build-modern` size asserts, `core-budget`, `readme-types`,
`openBrowser` (throws on no adapter or a software adapter) and the Python venv suite. Fix each row at its root with a
regression test that plants the failing condition, and strike it from this list in the same commit.

| # | Where | Condition | How it fails open | Severity |
|---|---|---|---|---|
| ~~1~~ | ~~`examples/package-benchmarks/proofs/run.mjs:50,65`~~ | ~~killed / interrupted~~ | ~~`close(code)` uses `code \|\| ...`; a proof killed by a signal has `code === null` and reports PASS; no `error` handler. Runs in verify (`proofs --current`).~~ | ~~high~~ (fixed: proof-outcome.mjs, tests/proof-outcome.test.js) |
| ~~2~~ | ~~`scripts/verify.mjs:40` -> `scripts/wasm-blueprints.mjs:1529-1531`~~ | ~~tool not installed~~ | ~~`check:wasm-repro --where-toolchain` prints "not rebuilt here" and exits 0 with no or the wrong rustc.~~ | ~~high~~ (fixed: NOT RUN exit 77, scripts/support/not-run.mjs; tests/wasm-repro-not-run.test.js) |
| ~~3~~ | ~~`scripts/support/fix-regression.mjs:22-24`~~ | ~~checker cannot start~~ | ~~any `git rev-list` error or 30 s timeout returns `[]`, so "a fix commit needs a regression test" passes.~~ | ~~high~~ (fixed: fix-regression throws naming the range; tests/hygiene-fix-regression.test.js) |
| ~~4~~ | ~~`scripts/verify.mjs:68` (test glob)~~ | ~~zero matched~~ | ~~13 `examples/showcase-films/tests/*.test.mjs` and 11 `examples/package-benchmarks/*.test.js` match no gate glob and never run, yet fix-regression accepts them and known-bugs.md cites some.~~ | ~~high~~ (fixed: verify runs them; the two page tests run in test:films:browser; tests/test-files-run.test.js, P2 helper 5) |
| ~~5~~ | ~~`packages/exporters/tests/precision-native.test.js:129,159,172`, `pixel-art.test.js:111`, `unity-png-trns.test.js:89`~~ | ~~missing dependency~~ | ~~`if (!python) return;` and `if (!sharp) return;` (the C# compiler) pass without checking.~~ | ~~high~~ (fixed: requireTool (scripts/support/require-tool.mjs); tests/require-tool.test.js; a machine without Python or csc now fails these tests) |
| 6 | `scripts/check-fixture-skips.mjs:44` | missing dependency | the skip auditor only sees `existsSync`/`readFile` guards; `findPython()`/`findCSharp()` guards slip past (how #5 got in). | medium |
| 7 | `scripts/lib/browser.mjs:153-158` | browser/GPU result missing | `skipSuite` exits 0; under `MARGO_BROWSER=firefox`/`webkit`, `needs:'chromium'` callers (`bundler-matrix.mjs`, `run-readme-examples.mjs`, both in `check:merge:steps`) count as passes. | medium |
| 8 | `scripts/gpu-package-tests.mjs:838-843` | zero run | `exitCode([])` is 0: an empty or fully excluded plan passes the GPU gate. | medium |
| 9 | `scripts/lint.mjs:104` | killed | `tree.status \|\| ...`: a Biome run killed by a signal (`status: null`) counts as clean. | medium |
| 10 | `scripts/support/unit-readers.mjs:92-93` | checker cannot start | `changedAgainstMain` catch returns `[]`: with no `origin/main` or a git error the changed-document readers run nothing. | medium |
| 11 | `scripts/hygiene.js:151,557` | missing binary | in `--verify`, a missing Biome only warns; format and lint report 0 violations. | medium |
| 12 | `scripts/check-wgsl.mjs` (summary) | partial coverage | builders that throw are logged, not failed; a run that compiles 0 modules passes. | medium |
| 13 | `tools/shot/repeats.mjs:76,95` | zero inputs | ffmpeg returning no frames gives 0 hashes, 0 repeats, exit 0. | medium |
| 14 | `tools/shot/compare-bakes.mjs:18,43` | missing assets | a missing before or after folder lists as `[]`, exit 0; `gone`/`new` files never fail. | medium |
| 15 | `tools/shot/interior-heights.mjs:400-426` | zero matched | a `--doors`/`--racks` pattern matching no node gives no heights, no faults, exit 0. | medium |
| 16 | `scripts/visual-compat-budget.mjs:95,116` | GPU result missing | "refused" or "webgpu only" demos get no problems; all skipped passes the budget. | medium |
| 17 | `.github/workflows/ci.yml:65` | zero matched | the CI test glob leaves out `packages/*/tests/coupling/*.test.js`, which verify runs. | medium |
| 18 | `scripts/support/scene-ready.mjs:110` | result missing | `verdict == null` counts as ready (latent; current callers are fine). | low |
| 19 | `scripts/rust-kernel-tests.mjs:99,180` | zero run | 0 kernels found, or `checks()` returning 0, passes. | low |
| 20 | `scripts/check-mass-deletion.mjs:147-150` | checker error | `undoneFiles` returns `[]` for any rev-parse error, not just a root commit; STALE-REVERT is skipped. | low |
| 21 | `scripts/typecheck.js` (`checkAll`) | zero matched | "passed for all 0 packages" is possible. | low |
| 22 | `tools/shot/film.mjs:116-117` (freshness) | missing assets | `'server'` and `'missing'` hash alike on both sides, so a shot with an unresolvable input never goes stale. | low |
| 23 | `git grep` callers: `tests/engine-bench.test.js:60-70`, `tests/no-gpu-lock.test.js:29-36`, `tests/no-film-imports.test.js:15-19`, `scripts/push-main.mjs:65-73`, `scripts/support/conflict-markers.mjs:12-16`, `scripts/api-report-scope.mjs:261`, `packages/webgl2-compat/test/corpus/store.mjs:101-103` | zero matched | errors are handled (only exit 1 is clean), but there is no positive control, so a pathspec or pattern matching nothing passes (`tests/process-kill.test.js:154` shows the right pattern). | low |

Added 2026-12-02 (Scott): an agent must never build or test against compiled packages borrowed from an outdated
checkout. A worktree that linked `node_modules` from a checkout 120 commits behind `main` compiled against stale
`dist` output (`@margoengine/animator/ccd` "not found"). The build and the test runners must detect compiled packages
that do not match their sources (the way `MEASURE_SIZE_STALE_DIST` already does for the size gate) and either rebuild
them or refuse with a clear error: never compile or pass against them.

## Shared fixes (P2), which close most rows at once

1. `runChecked(cmd, args, { okCodes })`: throws on a spawn error, ENOENT, `status === null`, a signal, a timeout, and
   any exit code not listed (`okCodes: [0, 1]` for `git grep` and `check-ignore`). Fixes #1, #9, and the git catches
   in #3, #10, #20.
2. `assertRan(count, what)`: fails when 0 tests, files, frames, kernels, results or heights were checked; gates that
   scan for "no X" pair it with one positive control. Fixes #8, #12-#15, #19, #21, #23.
3. `requireTool(name)`: fails with the install hint instead of `if (!tool) return` (#2, #5, #11); extend the skip
   auditor (#6) to flag an early return guarded by any `find*()` result.
4. `skipSuite` exits with a NOT RUN code (for example 77) that gate runners treat as "did not run", never as a pass
   (#7, #16).
5. One test that every `*.test.{js,mjs}` in the repository matches a glob that verify or a workspace test script runs
   (#4, #17).
