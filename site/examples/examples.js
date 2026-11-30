// Adds search to margoengine.com/examples/. The page already holds every film, so without this file nothing is missing.
const form = document.querySelector('#search');
const input = document.querySelector('#find');
const found = document.querySelector('#found');
const cards = [...document.querySelectorAll('.film')];
// The film the page opens with is above the search and stays there; the count includes it.
const opening = document.querySelector('.opening');

function filter() {
  const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (film) => words.every((word) => film.dataset.words.includes(word));
  const first = matches(opening);
  let shown = first ? 1 : 0;
  for (const card of cards) {
    card.hidden = !matches(card);
    if (!card.hidden) shown++;
  }
  for (const shelf of document.querySelectorAll('.shelf')) shelf.hidden = !shelf.querySelector('.film:not([hidden])');
  const count = shown === 1 ? '1 film found' : `${shown} films found`;
  const above = first ? `, including ${opening.dataset.title} above` : '';
  found.textContent = !words.length ? '' : shown ? count + above : 'No film matches that search';
}

form.hidden = false;
form.addEventListener('submit', (event) => event.preventDefault());
input.addEventListener('input', filter);
// A link to a film the search has hidden (the theme list) clears the search first.
window.addEventListener('hashchange', () => {
  const card = document.getElementById(location.hash.slice(1));
  if (!card?.hidden) return;
  input.value = '';
  filter();
  card.scrollIntoView();
});
// A search typed before this ran, or kept by the browser after going back, applies at once.
if (input.value) filter();
