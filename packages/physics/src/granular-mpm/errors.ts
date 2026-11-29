import { MargoError } from '@margoengine/math/errors';

export function granularMpmError(message: string, code: 'state' | 'failed' = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#granular-mpm'), { cause });
}
