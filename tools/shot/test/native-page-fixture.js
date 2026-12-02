// The native render host's test page (tests/shot-native-page.test.js, tools/shot/native-page.mjs): the browser members a
// film page uses, with no GPU: the document and its elements, the window's size, a 2D canvas with text, fetch from the
// page's own origin, createImageBitmap of a fetched PNG, the shot clock's Math.random and requestAnimationFrame, the
// console, and data-ready for the shot's ready selector.
export async function run() {
  const viewport = document.querySelector('#viewport'),
    query = new URLSearchParams(location.search),
    canvas = document.createElement('canvas');
  viewport.appendChild(canvas);
  canvas.width = viewport.clientWidth;
  canvas.height = viewport.clientHeight;
  const context = canvas.getContext('2d');
  context.fillStyle = '#204080';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#ffffff';
  context.font = '500 24px system-ui, sans-serif';
  const measured = context.measureText('Margo');
  context.fillText('Margo', 8, 30);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 128) ink++;
  const html = await (await fetch('./native-page.html')).text(),
    bitmap = await createImageBitmap(await (await fetch(query.get('image'))).blob()),
    missing = (await fetch('/asset-library/no/such/file.glb')).status;
  globalThis.fixture = {
    size: [canvas.width, canvas.height],
    html: html.includes('native-page-fixture'),
    bitmap: [bitmap.width, bitmap.height],
    text: { width: measured.width, ink },
    missing,
    random: Math.random(),
    status: document.querySelector('#status').textContent,
  };
  console.info('fixture loaded');
  requestAnimationFrame(() => {
    viewport.dataset.ready = 'true';
  });
}
