// The structure entry's input errors: code `unsupported`, a message naming the input and its fix, and the help link.
import { MargoError } from '@margoengine/math/errors';

/** A structure input the solver cannot use, with the change to make and its help page. */
export function invalidStructure(message: string): MargoError {
  return new MargoError('unsupported', `${message} See https://margoengine.com/errors#structures`);
}
