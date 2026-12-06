import { createReadStream, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const engine = resolve(import.meta.dirname, '../..');
const inside = (root, file) => {
  const path = relative(root, file);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
};
function productionFile(root, path) {
  if (!isAbsolute(root)) throw Error('The private production root must be absolute');
  const base = realpathSync(root),
    file = realpathSync(path);
  if (!inside(base, file)) throw Error('Page is outside the private production root');
  return file;
}
/** The same canonical file is preflighted, hashed and opened by the capture host. */
export function pictureFile(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  return root ? productionFile(root, resolve(root, path)) : resolve(engine, path);
}
export function pictureRoute(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  if (!root) return '/' + path;
  const file = pictureFile(path, root).replaceAll('\\', '/');
  return (
    '/@fs/' +
    file
      .split('/')
      .map(encodeURIComponent)
      .join('/')
      .replace(/^([A-Z])%3A\//i, '$1:/')
  );
}
export function nativePictureFile(path, root = process.env.MARGO_PRODUCTION_ROOT) {
  if (!path.startsWith('/@fs/')) return resolve(engine, path.slice(1));
  if (!root) throw Error('A private native picture requires a production root');
  return productionFile(root, path.slice(5));
}

const privateAsset = /\.(?:gltf|glb|bin|jpeg|jpg|png|webp|avif|ktx2|basis|hdr|exr)$/i;

// Vite's raw filesystem handler resolves a Windows drive against the server's own drive. Serve the canonical
// production files here so a snapshot on C: can read a picture and its model on a mapped render drive.
function servePrivatePicture(server, base) {
  return async (request, response, next) => {
    if (!request.url?.startsWith('/@fs/')) return next();
    const url = new URL(request.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname.slice(5));
    if (!isAbsolute(path) || !inside(base, path) || url.searchParams.has('html-proxy')) return next();
    const html = /\.html?$/i.test(path);
    if (!html && !privateAsset.test(path)) return next();
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.statusCode = 405;
      return response.end();
    }
    const file = productionFile(base, path);
    const stat = statSync(file);
    if (!stat.isFile()) return next();
    if (html) {
      const document = await server.transformIndexHtml(url.pathname, await readFile(file, 'utf8'), request.url);
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      return response.end(request.method === 'HEAD' ? undefined : document);
    }
    response.setHeader('Content-Length', stat.size);
    response.setHeader(
      'Content-Type',
      extname(file).toLowerCase() === '.gltf' ? 'model/gltf+json' : 'application/octet-stream',
    );
    if (request.method === 'HEAD') return response.end();
    const readable = createReadStream(file);
    response.on('close', () => readable.destroy());
    readable.on('error', (error) => response.destroy(error));
    readable.pipe(response);
  };
}

/** Serve the same private picture and resolve its package imports from the pinned engine checkout. */
export function privatePictureServer(root = process.env.MARGO_PRODUCTION_ROOT) {
  if (!root) return [];
  if (!isAbsolute(root)) throw Error('The private production root must be absolute');
  const base = realpathSync(root);
  return [
    {
      name: 'margo-private-picture',
      enforce: 'pre',
      config: () => ({ server: { preTransformRequests: false, fs: { allow: [engine, base] } } }),
      configureServer(server) {
        const serve = servePrivatePicture(server, base);
        server.middlewares.use((request, response, next) => {
          serve(request, response, next).catch(next);
        });
      },
      resolveId(specifier, importer, options) {
        if (!importer || !specifier.startsWith('@margoengine/')) return;
        const file = importer.split('?')[0];
        if (isAbsolute(file) && inside(base, file))
          return this.resolve(specifier, join(engine, 'vite.config.mjs'), { ...options, skipSelf: true });
      },
    },
  ];
}
