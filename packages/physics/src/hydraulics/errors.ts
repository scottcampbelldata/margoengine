import { MargoError, type MargoErrorCode } from '@margoengine/math/errors';

/** A coded hydraulics error whose message names the fix and links its help page. */
export function hydraulicsError(message: string, code: MargoErrorCode = 'unsupported'): MargoError {
  return new MargoError(code, `${message} See https://margoengine.com/errors#pipe-hydraulics`);
}
