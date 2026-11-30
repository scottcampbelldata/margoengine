# Direction: margoengine.com/examples/

Written before the page was built (2026-11-29).

## Job
Let a visitor watch a film rendered by Margo Engine in their own browser, and see which films exist.

## First screen
One large frame from a film that runs here (Event Horizon), its name as the thing to press, and one sentence on what
runs and what does not. Real engine output opens the page, no slogan.

## Look
The site's own: `site/site.css` (Source Sans 3, one accent, light or dark with the system, 10 px corners). The films
bring the colour. The one aesthetic risk: the opening frame runs the full width of the page and the heading sits under
it, so the first thing seen is a render and not text.

## Order
1. The opening film.
2. The other films that run in the browser: large cards, two to a row.
3. Films not hosted yet: smaller cards, four to a row, each saying "Not hosted yet" and linking its source.

Search and "All films by theme" sit between 1 and 2. The theme list is a native `<details>`, so it works without
JavaScript. Search is the only thing script adds; without it the page shows every film.

## Rules
- Every card and list entry is written into the HTML by `scripts/build-examples.mjs` from `films.mjs`.
- Pictures are frames of the films from their own shot files (`scripts/examples-thumbnails.mjs`), never drawings.
- No film is called live unless the repository holds everything it loads.
- No pills, eyebrows, section numbers, gradients or glass. Nothing works only on hover.
- One motion: the opening frame settles from 103% to 100% on load, off under reduced motion.
