// NOT RUN is its own result, never a pass (AGENTS.md, every mandatory gate fails closed; fail-open audit P2 helper 4):
// a gate that could not do its job (its tool or hardware is missing) says so and exits with NOT_RUN, which every gate
// runner, verify and CI included, reads as "did not run", a failure, not as success.
/** The exit code of a gate that did not run (the conventional "skipped" code of automake test harnesses). */
export const NOT_RUN = 77;

/** Says why a gate did not run and sets the process to exit NOT_RUN; returns NOT_RUN. */
export function notRun(why, { log = console.error } = {}) {
  log(`NOT RUN: ${why}`);
  process.exitCode = NOT_RUN;
  return NOT_RUN;
}
