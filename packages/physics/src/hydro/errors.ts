import { MargoError } from '@margoengine/math/errors';

export function shallowError(fix: string, cause?: unknown): MargoError {
  const error = new MargoError('state', fix + ' See https://margoengine.com/errors#physics-shallow-water');
  return cause === undefined ? error : Object.assign(error, { cause });
}
