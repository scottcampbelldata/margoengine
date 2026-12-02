// A queue job for tests/shot-queue-recovery.test.js: appends "start <out>" to <log>, waits <ms>, writes <out> and
// appends "end <out>"; with --fail it exits 1 instead. Each run is counted in <log>, so a test sees what ran twice.
import { appendFileSync, writeFileSync } from 'node:fs';

const [log, out, ms = '0', mode = ''] = process.argv.slice(2);
appendFileSync(log, `start ${out}\n`);
await new Promise((resolve) => setTimeout(resolve, Number(ms)));
if (mode === '--fail') process.exit(1);
writeFileSync(out, 'made');
appendFileSync(log, `end ${out}\n`);
