import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const engine = resolve(import.meta.dirname, '../..');
const inside = (root, file) => {
  const path = relative(root, file);
  return path !== '..' && !path.startsWith('..'+sep) && !isAbsolute(path);
};
function productionFile(root, path) {
  if (!isAbsolute(root)) throw Error('The private production root must be absolute');
  const base = realpathSync(root), file = realpathSync(path);
  if (!inside(base,file)) throw Error('Page is outside the private production root');
  return file;
}
/** The same canonical file is preflighted, hashed and opened by the capture host. */
export function pictureFile(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  return root ? productionFile(root,resolve(root,path)) : resolve(engine,path);
}
export function pictureRoute(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  return root ? '/@fs/'+pictureFile(path,root).replaceAll('\\','/').split('/').map(encodeURIComponent).join('/') : '/'+path;
}
export function nativePictureFile(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  if (!path.startsWith('/@fs/')) return resolve(engine,path.slice(1));
  if (!root) throw Error('A private native picture requires a production root');
  return productionFile(root,path.slice(5));
}

/** Serve the same private picture and resolve its package imports from the pinned engine checkout. */
export function privatePictureServer(root = process.env.MARGO_PRODUCTION_ROOT) {
  if (!root) return [];
  if (!isAbsolute(root)) throw Error('The private production root must be absolute');
  const base = realpathSync(root);
  return [{
    name: 'margo-private-picture',
    enforce: 'pre',
    config: () => ({ server: { fs: { allow: [engine, base] } } }),
    resolveId(specifier, importer, options) {
      if (!importer || !specifier.startsWith('@margoengine/')) return;
      const file = importer.split('?')[0];
      if (isAbsolute(file) && inside(base, file))
        return this.resolve(specifier, join(engine, 'vite.config.mjs'), { ...options, skipSelf: true });
    },
  }];
}
