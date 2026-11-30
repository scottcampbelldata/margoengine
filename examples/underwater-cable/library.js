// Where Below the Swell finds its files. Assets never go in git: they live in the asset library's underwater-cable
// folder (../../Assets/blender-library beside the checkout by default), which the repository's Vite dev server serves
// at /asset-library/ (vite.config.mjs assetLibrary, folder set by MARGO_ASSET_LIBRARY). A page's ?assets= parameter
// names another root, absolute or relative to the page.

/** The default asset root: the underwater-cable folder of the asset library, as the examples server serves it. */
export const DEFAULT_ASSET_ROOT = '/asset-library/underwater-cable/';

/**
 * The asset root for a page address: its `assets` query parameter, or else {@link DEFAULT_ASSET_ROOT}.
 * @param {string | URL} [page] The page address; the current page in a browser.
 * @returns {URL} The root, always ending in a slash.
 */
export function assetRoot(page = globalThis.location?.href) {
  if (page === undefined) throw new TypeError('assetRoot needs a page address outside a browser');
  const base = new URL(page),
    named = base.searchParams.get('assets');
  const root = named?.trim() ? named.trim() : DEFAULT_ASSET_ROOT;
  return new URL(root.endsWith('/') ? root : root + '/', base);
}
