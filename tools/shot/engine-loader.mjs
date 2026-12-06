import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const hostDependencies = new Set(['webgpu', 'vite', 'sharp']);

// Resolve production imports from the checkout that owns this preload, even if the
// production's own node_modules contains a package with the same name.
registerHooks({
  resolve(specifier, context, next) {
    const enginePackage = specifier.startsWith('@margoengine/');
    if (!enginePackage && !hostDependencies.has(specifier)) return next(specifier, context);
    const result = next(specifier, { ...context, parentURL: import.meta.url });
    const path = relative(root, realpathSync(fileURLToPath(result.url)));
    if (
      isAbsolute(path) ||
      path === '..' ||
      path.startsWith('..' + sep) ||
      (enginePackage && !path.startsWith('packages' + sep))
    ) {
      throw new Error('Production dependency resolved outside its engine workspace: ' + specifier);
    }
    return result;
  },
});
