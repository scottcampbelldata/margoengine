import assert from 'node:assert/strict';
// 25,000 until 2026-11-27; raised for the three core features Scott approved that day ("Yes to all"): snapshot
// rendering took core + stage from 24,989 to 25,099 B gzip, multi-draw to 25,149 B. 2026-11-29: the core bug fix
// KB-FF-DESTROYPRESENT1 (no frame presents on a destroyed device) took it to 25,165 B, the limit to 25,170 B; the core
// bug fix KB-DEMO-DISPOSEGRAPH1 (a dispose asked for during a draw waits for it to end) to 25,193 B, the limit to
// 25,200 B. 2026-11-30: the core bug fix KB-FF-DEVICEKEEP1 (a destroyed device keeps no event listener, so the 65th
// Engine.create of a Firefox page starts) took it to 25,207 B, the limit to 25,210 B. 2026-12-01: the core bug fix KB-LASTTRAIN-TEXTURES16 (the device asks
// for the adapter's sampled textures per stage) took it to 25,224 B, the limit to 25,230 B. Never above 30,000 (AGENTS.md).
export const CORE_STAGE_GZIP_LIMIT = 25_230;
export function checkCoreBudget(bytes) {
  assert.ok(Number.isSafeInteger(bytes) && bytes >= 0, 'Invalid core + stage gzip size');
  assert.ok(bytes < CORE_STAGE_GZIP_LIMIT, `Core + stage must be below ${CORE_STAGE_GZIP_LIMIT} bytes gzip: ${bytes}`);
}
