/**
 * A loop body with its guard clauses written as `if`/`else` (KB-FF-COMPOSETIME1). Direct3D 11's compiler spends far
 * longer on a loop that leaves an iteration early with `continue` than on the same loop with the rest of the body in
 * the other branch: one 7 x 7 filter loop of the voxel path tracer's denoiser linked in 9.2 to 11.3 s with its
 * `continue` and 0.83 s without it, on native Firefox 161.0 over ANGLE Direct3D 11 (RTX A6000). The rewrite runs the
 * same statements in the same order: goto elimination by moving what follows a jump under the jump's negated
 * condition (Erosa and Hendren, "Taming control flow: a structured approach to eliminating goto statements", ICCL
 * 1994, https://doi.org/10.1109/ICCL.1994.288377), without its flags, since a `continue` that ends a branch needs
 * none. A `continue` anywhere else stays.
 */
import type { IRStmt } from '../wgsl/ir.js';

// The `if`s a body may nest one inside another before its further guard clauses stay: Direct3D shader model 5 allows
// 64 levels of flow control, which the loops and branches around this body also count against.
const MAX_NESTED = 32;

const endsInContinue = (list: readonly IRStmt[] | undefined): boolean => list?.at(-1)?.kind === 'continue';

/** `list`, after which the iteration ends: control that falls off its end does what `continue` does. */
function tail(list: readonly IRStmt[], nested: number): readonly IRStmt[] {
  for (let i = 0; i < list.length; i++) {
    const s = list[i],
      last = i === list.length - 1;
    // What follows a `continue` in its own list never runs.
    if (s.kind === 'continue') return list.slice(0, i);
    if (s.kind === 'block' && last) return [...list.slice(0, i), { ...s, body: tail(s.body, nested) }];
    if (s.kind !== 'if') continue;
    const thenLeaves = endsInContinue(s.then),
      elseLeaves = endsInContinue(s.else),
      moves = !last && (thenLeaves || elseLeaves) && nested < MAX_NESTED;
    if (!moves && !last) continue;
    // The statements after the `if` go to the end of each branch that reaches them: the one that does not `continue`.
    const rest = list.slice(i + 1),
      branch = (body: readonly IRStmt[], leaves: boolean) =>
        tail(leaves ? body.slice(0, -1) : [...body, ...rest], nested + (moves ? 1 : 0)),
      then = branch(s.then, thenLeaves),
      other = branch(s.else ?? [], elseLeaves);
    return [...list.slice(0, i), { ...s, then, else: other.length ? other : undefined }];
  }
  return list;
}

/** The body of a `for`, `while` or `loop` with every `continue` that ends a branch written as structure. */
export const structureContinues = (body: readonly IRStmt[]): readonly IRStmt[] => tail(body, 0);
