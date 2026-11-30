#!/usr/bin/env node
// node scripts/build-examples.mjs [--check]
// Writes site/examples/index.html, the static page of margoengine.com/examples/, from examples/live/films.mjs: every
// card and list entry is in the HTML, so the page reads and links without JavaScript. --check writes nothing and exits 1
// when the committed page differs (tests/examples-page.test.js runs the same comparison).
// scripts/build-site.js calls buildExampleFilms(out): it builds the hosted films from this checkout's packages (run
// `npm run build:packages` first) into <out>/examples/, beside the page the site copy put there.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { films, groups } from '../examples/live/films.mjs';

const repo = resolve(import.meta.dirname, '..');
const github = 'https://github.com/scottcampbelldata/margoengine';
/** The page this script writes. */
export const pageFile = resolve(repo, 'site/examples/index.html');

const escape = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sourceUrl = (film) => `${github}/${/\.[a-z]+$/.test(film.source) ? 'blob' : 'tree'}/main/${film.source}`;
const counted = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'].concat([
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
]);
const number = (n) => counted[n] ?? String(n);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the search looks through for one film. */
const words = (film) => escape(`${film.title} ${film.group} ${film.description}`.toLowerCase());

function card(film) {
  const picture = `<img src="./thumbs/${film.id}.webp" width="640" height="360" alt="" loading="lazy" decoding="async">`;
  const title = escape(film.title);
  const heading = film.hosted ? `<a class="play" href="./${film.hosted.url}">${title}</a>` : title;
  return `        <li class="film" id="${film.id}" data-words="${words(film)}">
          ${picture}
          <h3>${heading}</h3>
          <p>${escape(film.description)}</p>
          <p class="film-links">${film.hosted ? '' : '<span>Not hosted yet</span> '}<a href="${sourceUrl(film)}">Source<span class="sr-only"> of ${title}</span></a></p>
        </li>`;
}

function themeList() {
  return groups
    .map((group) => {
      const entries = films
        .filter((film) => film.group === group)
        .map((film) => `          <li><a href="#${film.id}">${escape(film.title)}</a></li>`)
        .join('\n');
      return `      <div>\n        <h2>${escape(group)}</h2>\n        <ul>\n${entries}\n        </ul>\n      </div>`;
    })
    .join('\n');
}

/** The whole page as text. */
export function examplesPage() {
  const [first] = films,
    hosted = films.filter((film) => film.hosted),
    waiting = films.filter((film) => !film.hosted);
  const description = `${films.length} films made with Margo Engine. ${capital(number(hosted.length))} run live in a WebGPU browser, and every one has its source.`;
  return `<!doctype html>
<!-- Written by scripts/build-examples.mjs from examples/live/films.mjs. Change those, then run the script. -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Films that run in your browser | Margo Engine</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="https://margoengine.com/examples/">
  <meta name="theme-color" content="#0b1020">
  <meta property="og:type" content="website">
  <meta property="og:title" content="Margo Engine films">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="https://margoengine.com/examples/">
  <meta property="og:image" content="https://margoengine.com/examples/thumbs/${first.id}-large.webp">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="../favicon.ico" sizes="32x32">
  <link rel="preload" href="../fonts/SourceSans3-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="../site.css">
  <link rel="stylesheet" href="./examples.css">
  <script src="./examples.js" defer></script>
</head>
<body class="examples">
  <a class="skip" href="#main">Skip to content</a>
  <header class="nav">
    <a class="brand" href="../" translate="no">Margo Engine</a>
    <nav aria-label="Primary">
      <a href="../#start">Get started</a>
      <a href="./" aria-current="page">Films</a>
      <a href="../catalog/">Catalog</a>
      <a href="${github}">GitHub</a>
    </nav>
  </header>

  <main id="main">
    <section class="opening" id="${first.id}" data-words="${words(first)}" data-title="${escape(first.title)}">
      <a class="opening-shot" href="./${first.hosted.url}">
        <img src="./thumbs/${first.id}-large.webp" srcset="./thumbs/${first.id}.webp 640w, ./thumbs/${first.id}-large.webp 1280w" sizes="(max-width: 1180px) 100vw, 1124px" width="1280" height="720" alt="A frame from ${escape(first.title)}: ${escape(first.description)}" fetchpriority="high">
      </a>
      <div class="opening-copy">
        <div>
          <h1>Films that run in your browser</h1>
          <p class="lede">${capital(number(hosted.length))} play here with WebGPU. The other ${number(waiting.length)} are not hosted yet.</p>
        </div>
        <p class="actions">
          <a class="button primary" href="./${first.hosted.url}">Play ${escape(first.title)}</a>
          <a class="button" href="${sourceUrl(first)}">Source<span class="sr-only"> of ${escape(first.title)}</span></a>
        </p>
      </div>
    </section>

    <section class="finder" aria-label="Find a film">
      <form role="search" id="search" hidden>
        <label for="find">Search films</label>
        <input id="find" type="search" autocomplete="off">
        <p id="found" role="status"></p>
      </form>
      <details>
        <summary>All ${films.length} films by theme</summary>
        <div class="themes">
${themeList()}
        </div>
      </details>
    </section>

    <section class="shelf" aria-labelledby="here">
      <h2 id="here">Play them here</h2>
      <p class="section-lede">Use a current Chrome, Edge or Safari on a desktop. None of these play sound.</p>
      <ul class="films large">
${hosted.slice(1).map(card).join('\n')}
      </ul>
    </section>

    <section class="shelf" aria-labelledby="waiting">
      <h2 id="waiting">Not hosted yet</h2>
      <p class="section-lede">These load models and textures that are not on this site. Each picture is a frame from the film.</p>
      <ul class="films small">
${waiting.map(card).join('\n')}
      </ul>
    </section>
  </main>

  <footer>
    <p>Built with precision, named with love. For Margie.</p>
    <p><a href="../">Home</a> <a href="../catalog/">Catalog</a> <a href="../errors.html">Error help</a> <a href="${github}/blob/main/THIRD-PARTY-NOTICES.md">Credits</a></p>
  </footer>
</body>
</html>
`;
}

/** Builds every hosted film into `<out>/examples/`. */
export async function buildExampleFilms(out) {
  const { site } = await import('./site-gallery.mjs');
  const roots = new Map();
  for (const { hosted } of films.filter((film) => film.hosted)) {
    if (!roots.has(hosted.root)) roots.set(hosted.root, []);
    roots.get(hosted.root).push(hosted);
  }
  for (const [root, pages] of roots) {
    // A page's address is <folder>/<page> under /examples/; its folder is the Vite output folder.
    const folder = pages[0].url.split('/')[0];
    await site({
      configFile: false,
      root: resolve(repo, root),
      base: './',
      publicDir: false,
      build: {
        outDir: resolve(out, 'examples', folder),
        target: 'es2022',
        rollupOptions: {
          input: Object.fromEntries(pages.map(({ page }) => [page.slice(0, -5), resolve(repo, root, page)])),
        },
      },
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const page = examplesPage();
  if (process.argv.includes('--check')) {
    const committed = readFileSync(pageFile, 'utf8').replace(/\r\n/g, '\n');
    if (committed !== page) {
      console.error('site/examples/index.html is stale: run node scripts/build-examples.mjs');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(pageFile, page);
    console.log(pageFile);
  }
}
