// The disk folder library.js's address is served from, for the film's Node tools (the voyage bake and the foam proof).
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The asset library's underwater-first-wake folder: under MARGO_ASSET_LIBRARY, else ../../Assets/blender-library. */
export function libraryFolder(env = process.env) {
  const repository = fileURLToPath(new URL('../../', import.meta.url));
  return join(
    resolve(env.MARGO_ASSET_LIBRARY || resolve(repository, '../../Assets/blender-library')),
    'underwater-first-wake',
  );
}
