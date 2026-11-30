// Where First Wake finds its files. Assets never go in git: they live in the asset library's underwater-first-wake
// folder (../../Assets/blender-library beside the checkout by default), which the repository's Vite dev server serves
// at /asset-library/ (vite.config.mjs assetLibrary, folder set by MARGO_ASSET_LIBRARY). A page's ?assets= parameter
// names another root, absolute or relative to the page.
import { assetRoot as namedRoot } from '../showcase-films/assets.js';

/** The default asset root: the underwater-first-wake folder of the asset library, as the examples server serves it. */
export const DEFAULT_ASSET_ROOT = '/asset-library/underwater-first-wake/';

/**
 * The asset root for a page address: its `assets` query parameter, or else {@link DEFAULT_ASSET_ROOT}.
 * @param {string | URL} [page] The page address; the current page in a browser.
 * @returns {URL} The root, always ending in a slash.
 */
export const assetRoot = (page) => namedRoot(page, DEFAULT_ASSET_ROOT);

/**
 * The address of one of the film's files.
 * @param {string} name The file's name in the root, for example `dawn.hdr`.
 * @param {string | URL} [page] The page address; the current page in a browser.
 * @returns {URL}
 */
export const asset = (name, page) => new URL(name, assetRoot(page));
