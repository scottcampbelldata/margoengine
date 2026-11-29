// The ballistics entry's refusals (BREAK-04, BREAK-05): each a coded MargoError whose message names the fix and links to
// its entry on margoengine.com/errors, as the crater entry's are.
import { MargoError } from '@margoengine/math/errors';

/** A refusal of the ballistics entry: `unsupported` for an input it cannot use, `state` for a call it cannot answer now. */
export function ballisticsError(message: string, code: 'unsupported' | 'state' = 'unsupported'): MargoError {
  return new MargoError(code, `${message} See https://margoengine.com/errors#ballistics`);
}
