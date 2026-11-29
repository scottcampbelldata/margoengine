// The plume entry's refusals (FIRE-03): each a coded MargoError whose message names the fix and links to its entry on
// margoengine.com/errors.
import { MargoError } from '@margoengine/math/errors';

/** A refusal of the plume entry: `unsupported` for an input it cannot use, `state` for a call it cannot answer now. */
export function plumeError(message: string, code: 'unsupported' | 'state' = 'unsupported'): MargoError {
  return new MargoError(code, `${message} See https://margoengine.com/errors#plumes`);
}
