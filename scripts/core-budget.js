import assert from 'node:assert/strict';
// 25,000 until 2026-11-27; raised for the three core features Scott approved that day ("Yes to all"): snapshot
// rendering took core + stage from 24,989 to 25,099 B gzip, multi-draw to 25,149 B. 2026-11-29: the core bug fix
// KB-FF-DESTROYPRESENT1 (no frame presents on a destroyed device) took it to 25,165 B, the limit to 25,170 B. Never
// above 30,000 (AGENTS.md).
export const CORE_STAGE_GZIP_LIMIT = 25_170;
export function checkCoreBudget(bytes) {
  assert.ok(Number.isSafeInteger(bytes) && bytes >= 0, 'Invalid core + stage gzip size');
  assert.ok(bytes < CORE_STAGE_GZIP_LIMIT, `Core + stage must be below ${CORE_STAGE_GZIP_LIMIT} bytes gzip: ${bytes}`);
}
