// A check that needs an external tool fails when the tool is missing, naming it and how to install it; it never
// returns early as a pass (AGENTS.md, every mandatory gate fails closed; fail-open audit P2 helper 3).
/**
 * Returns `found` (a path or command) when it is there; otherwise throws `TOOL_MISSING` naming `name` and `hint`.
 * @template T
 * @param {T | null | undefined | false | ''} found
 * @param {string} name What the check needs, for example 'Python 3' or 'the C# compiler (csc)'.
 * @param {string} hint How to install it.
 * @returns {T}
 */
export function requireTool(found, name, hint) {
  if (found) return found;
  throw Object.assign(new Error(`${name} is required for this check and was not found: ${hint}`), {
    code: 'TOOL_MISSING',
  });
}
