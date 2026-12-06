// The browser a film page expects, for the native render host (tools/shot/native-page.mjs): a small document of
// elements, the window's members a page and the engine read, a 2D canvas, ImageBitmap and createImageBitmap, fetch from
// disk, and copyExternalImageToTexture. Only what Margo's film pages use; anything else throws, naming what is missing,
// so a page that needs more fails loudly instead of drawing something else. Written from the WHATWG HTML Standard
// (the 2D context's fillRect, drawImage, getImageData and putImageData, text metrics and alignment, 4.12.5; ImageBitmap
// and createImageBitmap, 8.10), the WHATWG Fetch Standard (Response) and the WebGPU specification
// (GPUQueue.copyExternalImageToTexture, 22.4: the formats it writes, flipY, premultipliedAlpha).
import { readFileSync, statSync } from 'node:fs';
import { resolveObjectURL } from 'node:buffer';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflate } from 'node:zlib';
import { promisify } from 'node:util';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

const unsupported = (what) => {
  throw Object.assign(
    new Error(`native page: ${what} is not supported by the native render host (tools/shot/native-dom.mjs)`),
    {
      code: 'native-unsupported',
    },
  );
};

// ------------------------------------------------------------------------------------------------ colours
const NAMED = {
  black: '#000000',
  white: '#ffffff',
  transparent: '#00000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
};
/** A CSS colour (#rgb, #rgba, #rrggbb, #rrggbbaa, rgb(), rgba(), a few names) as [r, g, b, a] bytes. */
export function cssColour(text) {
  const value = String(text).trim().toLowerCase(),
    named = NAMED[value];
  if (named) return cssColour(named);
  let m = /^#([0-9a-f]{3,8})$/.exec(value);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
    if (hex.length !== 6 && hex.length !== 8) unsupported(`the colour ${text}`);
    const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
    return [bytes[0], bytes[1], bytes[2], bytes[3] ?? 255];
  }
  m = /^rgba?\(([^)]+)\)$/.exec(value);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean),
      channel = (p) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p)),
      alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    return [
      ...parts.slice(0, 3).map((p) => Math.round(Math.min(255, Math.max(0, channel(p))))),
      Math.round(Math.min(1, Math.max(0, alpha)) * 255),
    ];
  }
  return unsupported(`the colour ${text}`);
}

// ------------------------------------------------------------------------------------------------ fonts
/**
 * Font files for the 2D context's text, by CSS weight and style: the system's UI face (on Windows Segoe UI, which a
 * browser's `system-ui` and `sans-serif` give there), read from MARGO_NATIVE_FONTS or the Windows fonts folder. Text is
 * rasterised by Margo from the outlines (@margoengine/text/outline), never by a library.
 */
const FACES = {
  300: 'segoeuil.ttf',
  350: 'segoeuisl.ttf',
  400: 'segoeui.ttf',
  600: 'seguisb.ttf',
  700: 'segoeuib.ttf',
  900: 'seguibl.ttf',
};
const ITALIC = { 400: 'segoeuii.ttf', 600: 'seguisbi.ttf', 700: 'segoeuiz.ttf' };
const fontDir = () => process.env.MARGO_NATIVE_FONTS || join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
const faces = new Map();
let GlyphFieldFontClass = null;
/** Loads @margoengine/text/outline once (the 2D context's text needs it before its first measure). */
export async function prepareText() {
  GlyphFieldFontClass ??= (await import('@margoengine/text/outline')).GlyphFieldFont;
}
/** The CSS font-matching weight (CSS Fonts 4, 5.2) among `available` for `wanted`. */
export function matchWeight(wanted, available) {
  const sorted = [...available].sort((a, b) => a - b);
  if (sorted.includes(wanted)) return wanted;
  const below = sorted.filter((w) => w < wanted).reverse(),
    above = sorted.filter((w) => w > wanted);
  if (wanted >= 400 && wanted <= 500) {
    const upTo500 = above.filter((w) => w <= 500);
    return upTo500[0] ?? below[0] ?? above[0];
  }
  return wanted < 400 ? (below[0] ?? above[0]) : (above[0] ?? below[0]);
}
function face(style, weight) {
  const table = style === 'normal' ? FACES : ITALIC,
    file = table[matchWeight(weight, Object.keys(table).map(Number))],
    path = join(fontDir(), file);
  let found = faces.get(path);
  if (!found) {
    if (!GlyphFieldFontClass) unsupported('text before prepareText()');
    let bytes;
    try {
      bytes = readFileSync(path);
    } catch {
      unsupported(`text: the font file ${path} is missing (set MARGO_NATIVE_FONTS to a folder holding ${file})`);
    }
    found = new GlyphFieldFontClass(bytes, { size: 64 });
    faces.set(path, found);
  }
  return found;
}
/** A CSS font shorthand's style, weight and pixel size (the family is matched to the system face). */
export function parseFont(css) {
  const m =
    /^\s*(?:(normal|italic|oblique)\s+)?(?:(normal|bold|bolder|lighter|\d{1,4})\s+)?(?:(normal|italic|oblique)\s+)?([\d.]+)px\b/.exec(
      css,
    );
  if (!m) unsupported(`the font ${css}`);
  const style = m[1] ?? m[3] ?? 'normal',
    weight =
      m[2] === 'bold'
        ? 700
        : !m[2] || m[2] === 'normal'
          ? 400
          : m[2] === 'bolder'
            ? 700
            : m[2] === 'lighter'
              ? 300
              : Number(m[2]);
  return { style: style === 'normal' ? 'normal' : 'italic', weight, size: Number(m[4]) };
}
/** Pixel pieces ([ax, ay, bx, by], y down) of `text` at `size` px from a pen at 0, and its advance in pixels. */
function textPieces(font, text, size) {
  const run = font.shape(text),
    pieces = [];
  for (let i = 0; i < run.glyphs.length; i++) {
    const loops = font.outlines.getGlyphSegments(run.glyphs[i]);
    if (!loops.length) continue;
    const contours = loops.map((loop) => loop.map((s) => s.map((v, k) => (k % 2 ? v : v + run.x[i])))),
      flat = flattenContours(contours, size);
    for (let k = 0; k < flat.length; k += 4) pieces.push(flat[k], -flat[k + 1], flat[k + 2], -flat[k + 3]);
  }
  return { pieces, advance: run.advance * size };
}
/** Contours in em (y up; lines of 4, quadratics of 6, cubics of 8 numbers) as line pieces in pixels, y up. */
function flattenContours(contours, size) {
  const out = [];
  for (const contour of contours) {
    if (!contour.length) continue;
    const start = [contour[0][0] * size, contour[0][1] * size];
    let at = start;
    for (const s of contour) {
      const p = s.map((v) => v * size),
        to = [p[p.length - 2], p[p.length - 1]],
        steps = s.length === 4 ? 1 : Math.min(32, Math.max(2, Math.ceil(Math.hypot(to[0] - p[0], to[1] - p[1]) / 2)));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps,
          u = 1 - t;
        const q =
          s.length === 4
            ? to
            : s.length === 6
              ? [u * u * p[0] + 2 * u * t * p[2] + t * t * p[4], u * u * p[1] + 2 * u * t * p[3] + t * t * p[5]]
              : [
                  u * u * u * p[0] + 3 * u * u * t * p[2] + 3 * u * t * t * p[4] + t * t * t * p[6],
                  u * u * u * p[1] + 3 * u * u * t * p[3] + 3 * u * t * t * p[5] + t * t * t * p[7],
                ];
        out.push(at[0], at[1], q[0], q[1]);
        at = q;
      }
    }
    if (at[0] !== start[0] || at[1] !== start[1]) out.push(at[0], at[1], start[0], start[1]);
  }
  return out;
}
/** Bounds [minX, minY, maxX, maxY] of pixel pieces, or null for none. */
const piecesBounds = (pieces) => {
  if (!pieces.length) return null;
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < pieces.length; k += 2) {
    b[0] = Math.min(b[0], pieces[k]);
    b[2] = Math.max(b[2], pieces[k]);
    b[1] = Math.min(b[1], pieces[k + 1]);
    b[3] = Math.max(b[3], pieces[k + 1]);
  }
  return b;
};
/** Sub-scanlines per pixel row of the coverage rasteriser. */
const SUBROWS = 16;
/**
 * Nonzero-winding coverage (0 to 1) of pixel pieces (y down) over a `width` x `height` grid: SUBROWS scanlines a row,
 * each crossing span added with its exact horizontal extent (a box filter across, SUBROWS samples down).
 */
export function coverage(pieces, width, height) {
  const cover = new Float32Array(width * height),
    crossings = [];
  for (let y = 0; y < height; y++)
    for (let s = 0; s < SUBROWS; s++) {
      const sy = y + (s + 0.5) / SUBROWS;
      crossings.length = 0;
      for (let k = 0; k < pieces.length; k += 4) {
        const ay = pieces[k + 1],
          by = pieces[k + 3];
        if (ay <= sy ? by > sy : by <= sy)
          crossings.push(pieces[k] + ((sy - ay) * (pieces[k + 2] - pieces[k])) / (by - ay), by > ay ? 1 : -1);
      }
      if (!crossings.length) continue;
      const order = [];
      for (let i = 0; i < crossings.length; i += 2) order.push(i);
      order.sort((a, b) => crossings[a] - crossings[b]);
      let winding = 0;
      for (let o = 0; o < order.length - 1; o++) {
        winding += crossings[order[o] + 1];
        if (!winding) continue;
        const x0 = Math.max(0, crossings[order[o]]),
          x1 = Math.min(width, crossings[order[o + 1]]);
        if (x1 <= x0) continue;
        const row = y * width,
          w = 1 / SUBROWS;
        let px = Math.floor(x0);
        const last = Math.min(width - 1, Math.floor(x1));
        if (px === last) cover[row + px] += (x1 - x0) * w;
        else {
          cover[row + px] += (px + 1 - x0) * w;
          for (px++; px < last; px++) cover[row + px] += w;
          if (last < width) cover[row + last] += (x1 - last) * w;
        }
      }
    }
  return cover;
}

// ------------------------------------------------------------------------------------------------ pixels
/** ImageData (HTML 4.12.5.1.15): RGBA bytes, straight alpha. */
export class ImageData {
  constructor(a, b, c) {
    if (typeof a === 'number') {
      this.width = a;
      this.height = b;
      this.data = new Uint8ClampedArray(a * b * 4);
    } else {
      this.data = a instanceof Uint8ClampedArray ? a : new Uint8ClampedArray(a.buffer, a.byteOffset, a.byteLength);
      this.width = b;
      this.height = c ?? a.length / 4 / b;
    }
    this.colorSpace = 'srgb';
  }
}
const PIXELS = Symbol('pixels');
/**
 * ImageBitmap (HTML 8.10): decoded RGBA, straight alpha, top row first. Its pixels are not a member, as a browser's are
 * not, so a package that tells raw pixels (`'data' in image`) from an ImageBitmap takes the browser's route
 * (copyExternalImageToTexture) for it.
 */
export class ImageBitmap {
  #data;
  constructor(width, height, data) {
    this.width = width;
    this.height = height;
    this.#data = data;
  }
  [PIXELS]() {
    return { width: this.width, height: this.height, data: this.#data };
  }
  close() {
    this.width = this.height = 0;
    this.#data = new Uint8ClampedArray(0);
  }
}
/** The RGBA bytes, width and height of anything a page draws or uploads: a canvas, an ImageBitmap, ImageData. */
export function pixelsOf(source) {
  if (source instanceof ImageData) return source;
  if (source?.[PIXELS]) return source[PIXELS]();
  if (source?.width !== undefined && source?.data) return source;
  return unsupported(`drawing or uploading ${source?.constructor?.name ?? typeof source}`);
}

/** CanvasRenderingContext2D, the part film pages use. Pixels are kept straight (not premultiplied), source-over. */
export class Context2D {
  #canvas;
  #stack = [];
  constructor(canvas) {
    this.#canvas = canvas;
    Object.assign(this, Context2D.defaults());
  }
  static defaults() {
    return {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '10px sans-serif',
      textAlign: 'start',
      textBaseline: 'alphabetic',
      lineWidth: 1,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'low',
      fontKerning: 'auto',
    };
  }
  get canvas() {
    return this.#canvas;
  }
  get #data() {
    return this.#canvas[PIXELS]().data;
  }
  #check() {
    if (this.globalCompositeOperation !== 'source-over')
      unsupported(`globalCompositeOperation ${this.globalCompositeOperation}`);
  }
  save() {
    this.#stack.push(Object.fromEntries(Object.keys(Context2D.defaults()).map((k) => [k, this[k]])));
  }
  restore() {
    Object.assign(this, this.#stack.pop() ?? {});
  }
  setTransform(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    if (typeof a === 'object') ({ a, b, c, d, e, f } = a);
    if (a !== 1 || b || c || d !== 1 || e || f) unsupported('a 2D transform other than identity');
  }
  resetTransform() {}
  scale(x, y) {
    if (x !== 1 || y !== 1) unsupported('2D scale');
  }
  #blend(at, rgba, alpha) {
    const data = this.#data,
      a = (rgba[3] / 255) * alpha;
    if (a <= 0) return;
    const under = data[at + 3] / 255,
      out = a + under * (1 - a);
    for (let c = 0; c < 3; c++) data[at + c] = Math.round((rgba[c] * a + data[at + c] * under * (1 - a)) / out);
    data[at + 3] = Math.round(out * 255);
  }
  fillRect(x, y, w, h) {
    this.#check();
    const { width, height } = this.#canvas,
      rgba = cssColour(this.fillStyle),
      x0 = Math.max(0, Math.round(x)),
      y0 = Math.max(0, Math.round(y)),
      x1 = Math.min(width, Math.round(x + w)),
      y1 = Math.min(height, Math.round(y + h));
    for (let py = y0; py < y1; py++)
      for (let px = x0; px < x1; px++) this.#blend((py * width + px) * 4, rgba, this.globalAlpha);
  }
  clearRect(x, y, w, h) {
    const { width, height } = this.#canvas,
      data = this.#data;
    for (let py = Math.max(0, Math.round(y)); py < Math.min(height, Math.round(y + h)); py++)
      data.fill(
        0,
        (py * width + Math.max(0, Math.round(x))) * 4,
        (py * width + Math.min(width, Math.round(x + w))) * 4,
      );
  }
  createImageData(w, h) {
    return typeof w === 'object' ? new ImageData(w.width, w.height) : new ImageData(w, h);
  }
  getImageData(x, y, w, h) {
    const { width, height } = this.#canvas,
      out = new ImageData(w, h),
      data = this.#data;
    for (let row = 0; row < h; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= height) continue;
      const sx0 = Math.max(0, x),
        sx1 = Math.min(width, x + w);
      if (sx1 > sx0)
        out.data.set(data.subarray((sy * width + sx0) * 4, (sy * width + sx1) * 4), (row * w + (sx0 - x)) * 4);
    }
    return out;
  }
  putImageData(image, dx, dy) {
    const { width, height } = this.#canvas,
      data = this.#data;
    for (let row = 0; row < image.height; row++) {
      const y = dy + row;
      if (y < 0 || y >= height) continue;
      const x0 = Math.max(0, dx),
        x1 = Math.min(width, dx + image.width);
      if (x1 > x0)
        data.set(
          image.data.subarray((row * image.width + (x0 - dx)) * 4, (row * image.width + (x1 - dx)) * 4),
          (y * width + x0) * 4,
        );
    }
  }
  drawImage(source, ...args) {
    this.#check();
    const image = pixelsOf(source);
    const [sx, sy, sw, sh, dx, dy, dw, dh] =
      args.length === 2
        ? [0, 0, image.width, image.height, args[0], args[1], image.width, image.height]
        : args.length === 4
          ? [0, 0, image.width, image.height, ...args]
          : args;
    const { width, height } = this.#canvas,
      same =
        sw === dw &&
        sh === dh &&
        Number.isInteger(dx) &&
        Number.isInteger(dy) &&
        Number.isInteger(sx) &&
        Number.isInteger(sy),
      // Scaled down, each destination pixel is the area mean of the source it covers (a box filter: at a whole ratio
      // the mip level a browser's smoothed drawImage reads, so a mip chain's top keeps the image's mean); scaled up,
      // bilinear at the pixel centre.
      area = !same && dw <= sw && dh <= sh,
      columns = area ? areaWeights(sx, sw, dx, dw, image.width) : null,
      rows = area ? areaWeights(sy, sh, dy, dh, image.height) : null;
    for (let y = Math.max(0, Math.floor(dy)); y < Math.min(height, Math.ceil(dy + dh)); y++)
      for (let x = Math.max(0, Math.floor(dx)); x < Math.min(width, Math.ceil(dx + dw)); x++) {
        let rgba;
        if (same) {
          const at = ((y - dy + sy) * image.width + (x - dx + sx)) * 4;
          rgba = image.data.subarray(at, at + 4);
        } else if (area) rgba = areaMean(image, columns[x - Math.floor(dx)], rows[y - Math.floor(dy)]);
        else rgba = bilinear(image, sx + ((x + 0.5 - dx) / dw) * sw - 0.5, sy + ((y + 0.5 - dy) / dh) * sh - 0.5);
        this.#blend((y * width + x) * 4, rgba, this.globalAlpha);
      }
  }
  // Text: Margo's own rasteriser over the system face's outlines (fonts above).
  #face() {
    const { style, weight, size } = parseFont(this.font);
    return { font: face(style, weight), size };
  }
  measureText(text) {
    const { font, size } = this.#face(),
      { pieces, advance } = textPieces(font, String(text), size),
      b = piecesBounds(pieces) ?? [0, 0, 0, 0],
      ascent = (font.outlines.ascender / font.unitsPerEm) * size,
      descent = (-font.outlines.descender / font.unitsPerEm) * size;
    return {
      width: advance,
      actualBoundingBoxLeft: -b[0],
      actualBoundingBoxRight: b[2],
      actualBoundingBoxAscent: -b[1],
      actualBoundingBoxDescent: b[3],
      fontBoundingBoxAscent: ascent,
      fontBoundingBoxDescent: descent,
    };
  }
  fillText(text, x, y, maxWidth) {
    this.#check();
    const { font, size } = this.#face(),
      { pieces, advance } = textPieces(font, String(text), size);
    if (maxWidth !== undefined && advance > maxWidth) unsupported('fillText with a maxWidth narrower than the text');
    const ascent = (font.outlines.ascender / font.unitsPerEm) * size,
      descent = (-font.outlines.descender / font.unitsPerEm) * size,
      align = this.textAlign,
      left = align === 'center' ? x - advance / 2 : align === 'right' || align === 'end' ? x - advance : x,
      base = {
        alphabetic: y,
        top: y + ascent,
        hanging: y + ascent * 0.8,
        middle: y + (ascent - descent) / 2,
        bottom: y - descent,
        ideographic: y - descent,
      }[this.textBaseline];
    if (base === undefined) unsupported(`textBaseline ${this.textBaseline}`);
    const { width, height } = this.#canvas,
      placed = pieces.map((v, k) => (k % 2 ? v + base : v + left)),
      b = piecesBounds(placed);
    if (!b) return;
    const x0 = Math.max(0, Math.floor(b[0])),
      y0 = Math.max(0, Math.floor(b[1])),
      x1 = Math.min(width, Math.ceil(b[2]) + 1),
      y1 = Math.min(height, Math.ceil(b[3]) + 1);
    if (x1 <= x0 || y1 <= y0) return;
    const w = x1 - x0,
      cover = coverage(
        placed.map((v, k) => (k % 2 ? v - y0 : v - x0)),
        w,
        y1 - y0,
      ),
      rgba = cssColour(this.fillStyle);
    for (let i = 0; i < cover.length; i++)
      if (cover[i] > 0)
        this.#blend(
          ((y0 + Math.floor(i / w)) * width + x0 + (i % w)) * 4,
          rgba,
          this.globalAlpha * Math.min(1, cover[i]),
        );
  }
  strokeRect() {
    unsupported('strokeRect');
  }
}
/**
 * For each destination pixel of a span from `d` of `dw` (whole pixels from floor(d)), the source pixels of the span
 * from `s` of `sw` it covers and how much of each: [index, weight, ...], weights summing to 1.
 */
function areaWeights(s, sw, d, dw, limit) {
  const out = [],
    scale = sw / dw;
  for (let p = Math.floor(d); p < Math.ceil(d + dw); p++) {
    const a = s + (Math.max(p, d) - d) * scale,
      b = s + (Math.min(p + 1, d + dw) - d) * scale,
      list = [];
    for (let i = Math.floor(a); i < Math.ceil(b); i++) {
      const w = Math.min(b, i + 1) - Math.max(a, i);
      if (w > 0) list.push(Math.max(0, Math.min(limit - 1, i)), w / (b - a));
    }
    out.push(list);
  }
  return out;
}
function areaMean(image, columns, rows) {
  const out = [0, 0, 0, 0],
    d = image.data;
  for (let r = 0; r < rows.length; r += 2)
    for (let c = 0; c < columns.length; c += 2) {
      const w = rows[r + 1] * columns[c + 1],
        at = (rows[r] * image.width + columns[c]) * 4;
      for (let k = 0; k < 4; k++) out[k] += d[at + k] * w;
    }
  return out;
}
function bilinear(image, u, v) {
  const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(u))),
    y0 = Math.max(0, Math.min(image.height - 1, Math.floor(v))),
    x1 = Math.min(image.width - 1, x0 + 1),
    y1 = Math.min(image.height - 1, y0 + 1),
    fx = Math.max(0, Math.min(1, u - x0)),
    fy = Math.max(0, Math.min(1, v - y0)),
    d = image.data,
    out = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = d[(y0 * image.width + x0) * 4 + c] * (1 - fx) + d[(y0 * image.width + x1) * 4 + c] * fx,
      bottom = d[(y1 * image.width + x0) * 4 + c] * (1 - fx) + d[(y1 * image.width + x1) * 4 + c] * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
  return out;
}

/** PNG file bytes (W3C PNG, 8-bit RGBA, each row filtered Up) of RGBA pixels, deflated off the main thread. */
export async function pngFile(width, height, data) {
  const stride = width * 4,
    rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    rows[at] = 2;
    for (let x = 0; x < stride; x++) rows[at + 1 + x] = data[y * stride + x] - (y > 0 ? data[(y - 1) * stride + x] : 0);
  }
  const zlib = await promisify(deflate)(rows, { level: 6 }),
    chunk = (type, body) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, 'latin1');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
      return Buffer.concat([head, body, crc]);
    },
    ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
let crcTable;
function crc32(bytes) {
  crcTable ??= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------------------------------------ elements
const sizeOf = (el) => el.ownerDocument?.defaultView?.__viewport ?? { width: 0, height: 0 };
/** A DOM element: attributes, dataset, children, events and the box the window gives it. */
export class HTMLElement extends EventTarget {
  constructor(document, tagName) {
    super();
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this.nodeName = this.tagName;
    this.nodeType = 1;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.style = { cssText: '', setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
    this.hidden = false;
    this._text = '';
    const element = this;
    this.dataset = new Proxy(
      {},
      {
        get: (_, key) => (typeof key === 'string' ? (element.getAttribute(dataName(key)) ?? undefined) : undefined),
        set: (_, key, value) => (element.setAttribute(dataName(key), String(value)), true),
        deleteProperty: (_, key) => (element.removeAttribute(dataName(key)), true),
        has: (_, key) => element.hasAttribute(dataName(key)),
        ownKeys: () =>
          [...element.attributes.keys()]
            .filter((n) => n.startsWith('data-'))
            .map((n) => n.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())),
        getOwnPropertyDescriptor: (_, key) =>
          element.hasAttribute(dataName(key))
            ? { enumerable: true, configurable: true, value: element.getAttribute(dataName(key)) }
            : undefined,
      },
    );
    this.classList = {
      add: (...names) => this.setAttribute('class', [...new Set([...this.#classes(), ...names])].join(' ')),
      remove: (...names) =>
        this.setAttribute(
          'class',
          this.#classes()
            .filter((n) => !names.includes(n))
            .join(' '),
        ),
      contains: (name) => this.#classes().includes(name),
      toggle: (name, force) => {
        const on = force ?? !this.#classes().includes(name);
        on ? this.classList.add(name) : this.classList.remove(name);
        return on;
      },
    };
  }
  #classes() {
    return (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  }
  get id() {
    return this.getAttribute('id') ?? '';
  }
  set id(value) {
    this.setAttribute('id', value);
  }
  get className() {
    return this.getAttribute('class') ?? '';
  }
  set className(value) {
    this.setAttribute('class', value);
  }
  setAttribute(name, value) {
    this.attributes.set(name.toLowerCase(), String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  hasAttribute(name) {
    return this.attributes.has(name.toLowerCase());
  }
  removeAttribute(name) {
    this.attributes.delete(name.toLowerCase());
  }
  toggleAttribute(name, force) {
    const on = force ?? !this.hasAttribute(name);
    on ? this.setAttribute(name, '') : this.removeAttribute(name);
    return on;
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._text = String(value ?? '');
  }
  get innerText() {
    return this.textContent;
  }
  set innerText(value) {
    this.textContent = value;
  }
  get innerHTML() {
    return this.textContent;
  }
  set innerHTML(value) {
    this.textContent = '';
    if (String(value).trim()) parseInto(this.ownerDocument, this, String(value));
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get childNodes() {
    return this.children;
  }
  get parentElement() {
    return this.parentNode instanceof HTMLElement ? this.parentNode : null;
  }
  get isConnected() {
    for (let n = this; n; n = n.parentNode) if (n === this.ownerDocument.documentElement) return true;
    return false;
  }
  appendChild(child) {
    child.remove?.();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) typeof node === 'string' ? (this._text += node) : this.appendChild(node);
  }
  prepend(...nodes) {
    for (const node of nodes.reverse())
      typeof node === 'string' ? (this._text = node + this._text) : this.insertBefore(node, this.children[0] ?? null);
  }
  insertBefore(child, before) {
    child.remove?.();
    const i = before ? this.children.indexOf(before) : -1;
    child.parentNode = this;
    if (i < 0) this.children.push(child);
    else this.children.splice(i, 0, child);
    return child;
  }
  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes) {
    this.textContent = '';
    this.append(...nodes);
  }
  remove() {
    this.parentNode?.removeChild?.(this);
  }
  after(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const at = parent.children[parent.children.indexOf(this) + 1] ?? null;
    for (const node of nodes) parent.insertBefore(node, at);
  }
  before(...nodes) {
    const parent = this.parentNode;
    if (parent) for (const node of nodes) parent.insertBefore(node, this);
  }
  replaceWith(...nodes) {
    this.before(...nodes);
    this.remove();
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (matches(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  matches(selector) {
    return matches(this, selector);
  }
  closest(selector) {
    for (let n = this; n instanceof HTMLElement; n = n.parentNode) if (matches(n, selector)) return n;
    return null;
  }
  getElementsByTagName(tag) {
    return this.querySelectorAll(tag);
  }
  get clientWidth() {
    return sizeOf(this).width;
  }
  get clientHeight() {
    return sizeOf(this).height;
  }
  get offsetWidth() {
    return this.clientWidth;
  }
  get offsetHeight() {
    return this.clientHeight;
  }
  getBoundingClientRect() {
    const { width, height } = sizeOf(this);
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON() {} };
  }
  focus() {}
  blur() {}
  click() {
    this.dispatchEvent(new Event('click'));
    this.onclick?.(new Event('click'));
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() {
    return false;
  }
}
const dataName = (key) => `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/** A canvas element: `webgpu` gives a headless context (the frame stays readable), `2d` the context above. */
export class HTMLCanvasElement extends HTMLElement {
  #width = 300;
  #height = 150;
  #pixels = null;
  #context = null;
  get width() {
    return this.#width;
  }
  set width(value) {
    this.#width = Math.max(0, Math.floor(value));
    this.#pixels = null;
  }
  get height() {
    return this.#height;
  }
  set height(value) {
    this.#height = Math.max(0, Math.floor(value));
    this.#pixels = null;
  }
  [PIXELS]() {
    if (this.#context && !(this.#context instanceof Context2D))
      unsupported('reading a WebGPU canvas on the CPU (drawImage of it)');
    if (!this.#pixels || this.#pixels.data.length !== this.#width * this.#height * 4)
      this.#pixels = new ImageData(this.#width, this.#height);
    return this.#pixels;
  }
  getContext(type) {
    if (this.#context) return (type === '2d') === this.#context instanceof Context2D ? this.#context : null;
    if (type === '2d') this.#context = new Context2D(this);
    else if (type === 'webgpu') {
      const Context = globalThis.GPUCanvasContext;
      if (typeof Context !== 'function') unsupported('a WebGPU canvas before the native GPU is installed');
      this.#context = new Context(this);
    } else return null;
    return this.#context;
  }
  toBlob(callback, type = 'image/png') {
    if (type !== 'image/png') unsupported(`toBlob as ${type}`);
    const { width, height, data } = this[PIXELS]();
    pngFile(width, height, data).then(
      (bytes) => callback(new Blob([bytes], { type })),
      () => callback(null),
    );
  }
  transferControlToOffscreen() {
    unsupported('transferControlToOffscreen');
  }
}
/** OffscreenCanvas: a canvas with no element. */
export class OffscreenCanvas extends HTMLCanvasElement {
  constructor(width, height) {
    super(null, 'canvas');
    this.width = width;
    this.height = height;
  }
  convertToBlob({ type = 'image/png' } = {}) {
    return new Promise((resolve, reject) =>
      this.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))), type),
    );
  }
  transferToImageBitmap() {
    const { width, height, data } = this[PIXELS]();
    return new ImageBitmap(width, height, new Uint8ClampedArray(data));
  }
}

const TAGS = { canvas: HTMLCanvasElement };
/** Simple selectors joined by spaces (descendant) and commas: tag, #id, .class, [attr] and [attr="value"]. */
export function matches(el, selector) {
  return String(selector)
    .split(',')
    .some((group) => {
      const parts = group
        .trim()
        .split(/\s+(?![^[]*\])/)
        .filter(Boolean);
      if (!parts.length || !simple(el, parts.at(-1))) return false;
      let at = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (at instanceof HTMLElement && !simple(at, parts[i])) at = at.parentNode;
        if (!(at instanceof HTMLElement)) return false;
        at = at.parentNode;
      }
      return true;
    });
}
function simple(el, part) {
  const re = /([#.]?)([\w-]+)|\[([\w-]+)(?:([~^$*|]?=)"?([^"\]]*)"?)?\]|(\*)|(:[\w-]+(?:\([^)]*\))?)/g;
  let m,
    used = 0;
  while ((m = re.exec(part))) {
    used += m[0].length;
    if (m[6]) continue;
    if (m[7]) unsupported(`the selector ${part}`);
    if (m[3]) {
      const value = el.getAttribute(m[3]);
      if (value === null || (m[4] === '=' && value !== m[5]) || (m[4] && m[4] !== '=')) {
        if (m[4] && m[4] !== '=') unsupported(`the selector ${part}`);
        return false;
      }
    } else if (
      m[1] === '#' ? el.id !== m[2] : m[1] === '.' ? !el.classList.contains(m[2]) : el.localName !== m[2].toLowerCase()
    )
      return false;
  }
  if (used !== part.length) unsupported(`the selector ${part}`);
  return true;
}

// ------------------------------------------------------------------------------------------------ HTML
const VOID = new Set([
  'meta',
  'link',
  'input',
  'br',
  'img',
  'hr',
  'source',
  'area',
  'base',
  'col',
  'embed',
  'param',
  'track',
  'wbr',
]);
/** Parses simple HTML into `parent`'s children: elements, their attributes and text; scripts and styles keep their text. */
export function parseInto(document, parent, html) {
  const stack = [parent],
    re =
      /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    const top = stack.at(-1);
    if (m[5] !== undefined) {
      if (m[5].trim())
        top._text += m[5]
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&hellip;/g, '…');
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const i = stack.findLastIndex((el) => el.localName === tag);
      if (i > 0) stack.length = i;
      continue;
    }
    const el = document.createElement(tag);
    for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
      el.setAttribute(a[1], a[2] ?? a[3] ?? a[4] ?? '');
    if (el.hasAttribute('hidden')) el.hidden = true;
    top.appendChild(el);
    if (tag === 'script' || tag === 'style') {
      const end = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      el._text = html.slice(re.lastIndex, end < 0 ? html.length : end);
      re.lastIndex = end < 0 ? html.length : html.indexOf('>', end) + 1;
    } else if (!VOID.has(tag) && !m[4]) stack.push(el);
  }
}

/** The document: html, head and body, element creation and queries. */
export class Document extends EventTarget {
  constructor(window) {
    super();
    this.defaultView = window;
    this.nodeType = 9;
    this.documentElement = this.createElement('html');
    this.head = this.documentElement.appendChild(this.createElement('head'));
    this.body = this.documentElement.appendChild(this.createElement('body'));
    this.readyState = 'loading';
    this.visibilityState = 'visible';
    this.hidden = false;
    this.currentScript = null;
    this.activeElement = this.body;
    this.fonts = {
      ready: Promise.resolve(),
      load: async () => [],
      add() {},
      has: () => false,
      check: () => true,
      addEventListener() {},
      removeEventListener() {},
    };
  }
  get ownerDocument() {
    return null;
  }
  get title() {
    return this.querySelector('title')?.textContent ?? '';
  }
  createElement(tag) {
    const Element = TAGS[String(tag).toLowerCase()] ?? HTMLElement;
    return new Element(this, String(tag));
  }
  createElementNS(_, tag) {
    return this.createElement(tag);
  }
  createTextNode(text) {
    const node = this.createElement('#text');
    node._text = String(text);
    return node;
  }
  getElementById(id) {
    return this.documentElement.querySelector(`#${id}`);
  }
  querySelector(selector) {
    return matches(this.documentElement, selector)
      ? this.documentElement
      : this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector) {
    return [
      ...(matches(this.documentElement, selector) ? [this.documentElement] : []),
      ...this.documentElement.querySelectorAll(selector),
    ];
  }
  getElementsByTagName(tag) {
    return this.querySelectorAll(tag);
  }
}

// ------------------------------------------------------------------------------------------------ images
/** How many worker threads decode a page's images at once: the machine's cores less two, at most 8. */
export const DECODE_THREADS = Math.max(1, Math.min(8, availableParallelism() - 2));
let pool = null;
/**
 * Decodes image file bytes on a pool of DECODE_THREADS worker threads (tools/shot/native-decode.mjs), each job to the
 * least busy thread: a browser decodes off the page's thread, and Last Train's 71 train maps of up to 4K took the
 * native page 2 min 50 s decoded one by one on its own thread (runner job 20261202-110000-016d-native-lt-full3).
 * Resolves { width, height, data } (RGBA bytes); rejects with the decoder's error.
 */
export function decodePool(bytes) {
  pool ??= Array.from({ length: DECODE_THREADS }, () => {
    const worker = new Worker(new URL('./native-decode.mjs', import.meta.url), { execArgv: [] }),
      jobs = new Map();
    worker.on('message', ({ id, error, ...image }) => {
      const job = jobs.get(id);
      jobs.delete(id);
      if (!jobs.size) worker.unref();
      error ? job.reject(new Error(error)) : job.resolve(image);
    });
    worker.on('error', (error) => {
      for (const job of jobs.values()) job.reject(error);
      jobs.clear();
    });
    // After the listeners, which hold the thread's port open: an idle pool never keeps the page process alive.
    worker.unref();
    return { worker, jobs };
  });
  const thread = pool.reduce((least, t) => (t.jobs.size < least.jobs.size ? t : least)),
    id = (decodePool.next = (decodePool.next ?? 0) + 1);
  return new Promise((resolve, reject) => {
    thread.jobs.set(id, { resolve, reject });
    thread.worker.ref();
    thread.worker.postMessage({ id, bytes }, [bytes.buffer]);
  });
}

/** createImageBitmap (HTML 8.10): a Blob's image decoded by @margoengine/decoders, or a canvas, ImageData or bitmap copied. */
export async function createImageBitmap(source, a, b, c, d, options) {
  options = typeof a === 'object' ? a : options;
  if (typeof a === 'number') unsupported('createImageBitmap of a cropped rectangle');
  if (options?.resizeWidth || options?.resizeHeight) unsupported('createImageBitmap with resizeWidth or resizeHeight');
  let image;
  if (source instanceof Blob) {
    const decoded = await decodePool(new Uint8Array(await source.arrayBuffer()));
    image = {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
    };
  } else {
    const p = pixelsOf(source);
    image = { width: p.width, height: p.height, data: new Uint8ClampedArray(p.data) };
  }
  let data = image.data;
  if (options?.imageOrientation === 'flipY') {
    const flipped = new Uint8ClampedArray(data.length),
      stride = image.width * 4;
    for (let y = 0; y < image.height; y++)
      flipped.set(data.subarray(y * stride, (y + 1) * stride), (image.height - 1 - y) * stride);
    data = flipped;
  }
  if (options?.premultiplyAlpha === 'premultiply') {
    data = data === image.data ? new Uint8ClampedArray(data) : data;
    for (let i = 0; i < data.length; i += 4)
      for (let k = 0; k < 3; k++) data[i + k] = Math.round((data[i + k] * data[i + 3]) / 255);
  }
  return new ImageBitmap(image.width, image.height, data);
}

/** Half floats (IEEE 754 binary16) of numbers, round to nearest even. */
const f32 = new Float32Array(1),
  u32 = new Uint32Array(f32.buffer);
export function toHalf(value) {
  f32[0] = value;
  const x = u32[0],
    sign = (x >>> 16) & 0x8000,
    exp = ((x >>> 23) & 0xff) - 112,
    mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = (mant | 0x800000) >>> (1 - exp),
      half = m >>> 13,
      rest = m & 0x1fff;
    return sign | (half + (rest > 0x1000 || (rest === 0x1000 && half & 1) ? 1 : 0));
  }
  if (exp >= 31) return sign | 0x7c00 | (((x >>> 23) & 0xff) === 0xff && mant ? 0x200 : 0);
  const half = (exp << 10) | (mant >>> 13),
    rest = mant & 0x1fff;
  return sign | (half + (rest > 0x1000 || (rest === 0x1000 && half & 1) ? 1 : 0));
}

/**
 * GPUQueue.copyExternalImageToTexture for this host's images (WebGPU 22.4): the source's RGBA bytes, flipped with
 * `flipY` and premultiplied when the destination asks, written with writeTexture into the formats the specification
 * allows. 8-bit formats take the bytes as they are (an -srgb format keeps them encoded, as the specification says).
 */
export function copyExternalImage(queue, { source, origin = [0, 0], flipY = false }, destination, size) {
  const image = pixelsOf(source),
    [ox, oy] = Array.isArray(origin) ? origin : [origin.x ?? 0, origin.y ?? 0],
    [w, h] = Array.isArray(size) ? size : [size.width, size.height ?? 1],
    { texture } = destination,
    format = texture.format,
    premultiply = destination.premultipliedAlpha === true;
  if (ox + w > image.width || oy + h > image.height)
    throw new RangeError(
      `copyExternalImageToTexture: ${w} x ${h} at ${ox}, ${oy} is outside the ${image.width} x ${image.height} source`,
    );
  const channels = {
    r8unorm: 1,
    rg8unorm: 2,
    rgba8unorm: 4,
    'rgba8unorm-srgb': 4,
    bgra8unorm: 4,
    'bgra8unorm-srgb': 4,
    r16float: 1,
    rg16float: 2,
    rgba16float: 4,
    r32float: 1,
    rg32float: 2,
    rgba32float: 4,
  }[format];
  if (!channels) unsupported(`copyExternalImageToTexture into ${format}`);
  const half = format.endsWith('16float'),
    float = format.endsWith('32float'),
    bgra = format.startsWith('bgra'),
    out = float
      ? new Float32Array(w * h * channels)
      : half
        ? new Uint16Array(w * h * channels)
        : new Uint8Array(w * h * channels),
    src = image.data;
  for (let y = 0; y < h; y++) {
    const sy = flipY ? oy + h - 1 - y : oy + y;
    for (let x = 0; x < w; x++) {
      const at = (sy * image.width + ox + x) * 4,
        alpha = src[at + 3],
        to = (y * w + x) * channels;
      for (let c = 0; c < channels; c++) {
        const from = bgra && c < 3 ? 2 - c : c;
        let v = src[at + from];
        if (premultiply && from < 3) v = (v * alpha) / 255;
        if (float) out[to + c] = v / 255;
        else if (half) out[to + c] = toHalf(v / 255);
        else out[to + c] = Math.round(v);
      }
    }
  }
  const bytesPerTexel = channels * (float ? 4 : half ? 2 : 1);
  queue.writeTexture(
    {
      texture,
      mipLevel: destination.mipLevel ?? 0,
      origin: destination.origin ?? [0, 0, 0],
      aspect: destination.aspect ?? 'all',
    },
    out,
    { bytesPerRow: w * bytesPerTexel, rowsPerImage: h },
    [w, h, 1],
  );
}

// ------------------------------------------------------------------------------------------------ fetch
const TYPES = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
  '.hdr': 'image/vnd.radiance',
  '.exr': 'image/x-exr',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wav': 'audio/wav',
  '.txt': 'text/plain',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
};
/** Inside `root` (no `..` out of it), or null. */
const within = (root, name) => {
  const file = resolve(root, name),
    rel = relative(root, file);
  return !name || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..') ? null : file;
};
/**
 * The fetch of a native page: the page's own origin is served from disk as the dev server serves it (the checkout at
 * `root`, the asset library at /asset-library/, the film cache at /film-cache/, absolute files at /@fs/), file: URLs
 * read from disk, blob: URLs from this process, `special` (path prefix to handler) for the host's own routes, and every
 * other URL by Node's fetch. `loaded(path)` hears each path served from the origin, as a page's requests are recorded.
 */
export function pageFetch({ origin, root, library, cache, loaded = () => {}, special = {}, real = globalThis.fetch }) {
  const serve = (file, method, path) => {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return new Response(`not found: ${path}`, { status: 404, statusText: 'Not Found' });
    }
    if (!stat.isFile()) return new Response(`not a file: ${path}`, { status: 404, statusText: 'Not Found' });
    loaded(path);
    const headers = {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(stat.size),
    };
    return new Response(method === 'HEAD' ? null : readFileSync(file), { status: 200, headers });
  };
  return async function fetch(input, init = {}) {
    const request = input instanceof Request ? input : null,
      url = new URL(request ? request.url : String(input), globalThis.location?.href ?? origin),
      method = (init.method ?? request?.method ?? 'GET').toUpperCase();
    init.signal?.throwIfAborted?.();
    if (url.protocol === 'file:') return serve(fileURLToPath(url), method, url.pathname);
    if (url.protocol === 'blob:') {
      const blob = resolveObjectURL(url.href);
      return blob
        ? new Response(blob, { status: 200, headers: { 'content-type': blob.type } })
        : new Response('no blob', { status: 404 });
    }
    if (url.origin !== origin) return real(input, init);
    const path = decodeURIComponent(url.pathname);
    for (const [prefix, handler] of Object.entries(special))
      if (path.startsWith(prefix)) return handler(path.slice(prefix.length), init, request);
    if (method !== 'GET' && method !== 'HEAD') return new Response('read only', { status: 405 });
    for (const [prefix, base] of [
      ['/asset-library/', library],
      ['/film-cache/', cache],
    ])
      if (path.startsWith(prefix)) {
        const file = base && within(base, path.slice(prefix.length));
        return file ? serve(file, method, path) : new Response(`outside ${prefix}`, { status: 403 });
      }
    if (path.startsWith('/@fs/'))
      return serve(path.slice('/@fs/'.length).replace(/^\/?([A-Za-z]:)/, '$1'), method, path);
    const file = within(root, path.slice(1));
    return file ? serve(file, method, path) : new Response('outside the checkout', { status: 403 });
  };
}

// ------------------------------------------------------------------------------------------------ the window
/** FileReader, the part pages use: readAsDataURL and readAsArrayBuffer of a Blob. */
export class FileReader extends EventTarget {
  result = null;
  error = null;
  #read(blob, as) {
    blob.arrayBuffer().then(
      (buffer) => {
        this.result = as(buffer);
        this.onload?.({ target: this });
        this.dispatchEvent(new Event('load'));
        this.onloadend?.({ target: this });
      },
      (error) => {
        this.error = error;
        this.onerror?.({ target: this });
        this.dispatchEvent(new Event('error'));
      },
    );
  }
  readAsDataURL(blob) {
    this.#read(
      blob,
      (buffer) => `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`,
    );
  }
  readAsArrayBuffer(blob) {
    this.#read(blob, (buffer) => buffer);
  }
  readAsText(blob) {
    this.#read(blob, (buffer) => new TextDecoder().decode(buffer));
  }
}
/** Storage (HTML 12.2): the page's localStorage and sessionStorage, empty at each load, as a fresh browser profile's. */
export class Storage {
  #items = new Map();
  get length() {
    return this.#items.size;
  }
  key(i) {
    return [...this.#items.keys()][i] ?? null;
  }
  getItem(key) {
    return this.#items.get(String(key)) ?? null;
  }
  setItem(key, value) {
    this.#items.set(String(key), String(value));
  }
  removeItem(key) {
    this.#items.delete(String(key));
  }
  clear() {
    this.#items.clear();
  }
}
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

/**
 * Makes this process a page: `window`, `self` and `document` (with `html` parsed into it), `location` at `url`, a
 * navigator, the elements' classes, the 2D canvas, images, fetch (`fetch` options as pageFetch takes), and the window
 * size every element reports (`viewport`). Returns the document.
 */
export function installPage({
  url,
  viewport,
  html = '',
  fetch: fetchOptions,
  userAgent = 'Mozilla/5.0 (Margo native render; Node; Dawn)',
}) {
  const g = globalThis,
    events = new EventTarget(),
    define = (name, value) => Object.defineProperty(g, name, { value, configurable: true, writable: true });
  define('window', g);
  define('self', g);
  define('__viewport', { ...viewport });
  for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent'])
    define(name, events[name].bind(events));
  define('location', new URL(url));
  // The navigator installGPU put `gpu` on, with a browser's members as own properties over Node's getters.
  if (!g.navigator) define('navigator', {});
  for (const [name, value] of Object.entries({
    userAgent,
    language: 'en-US',
    languages: ['en-US'],
    platform: process.platform,
    onLine: true,
    maxTouchPoints: 0,
  }))
    Object.defineProperty(g.navigator, name, { value, configurable: true });
  define('innerWidth', viewport.width);
  define('innerHeight', viewport.height);
  define('outerWidth', viewport.width);
  define('outerHeight', viewport.height);
  define('devicePixelRatio', 1);
  define('screen', {
    width: viewport.width,
    height: viewport.height,
    availWidth: viewport.width,
    availHeight: viewport.height,
  });
  define('matchMedia', (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  define('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  define('requestIdleCallback', (callback) =>
    setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 50 }), 1),
  );
  define('cancelIdleCallback', clearTimeout);
  // A display's frames at 60 Hz until the shot driver puts the page on the shot's clock.
  define('requestAnimationFrame', (callback) => setTimeout(() => callback(performance.now()), 16));
  define('cancelAnimationFrame', clearTimeout);
  for (const [name, value] of Object.entries({
    ResizeObserver: Observer,
    IntersectionObserver: Observer,
    MutationObserver: Observer,
    PerformanceObserver: Observer,
  }))
    define(name, value);
  for (const [name, value] of Object.entries({
    HTMLElement,
    Element: HTMLElement,
    Node: HTMLElement,
    HTMLCanvasElement,
    OffscreenCanvas,
    ImageData,
    ImageBitmap,
    FileReader,
    Document,
    CanvasRenderingContext2D: Context2D,
    OffscreenCanvasRenderingContext2D: Context2D,
  }))
    define(name, value);
  define('HTMLImageElement', class HTMLImageElement extends HTMLElement {});
  define('HTMLVideoElement', class HTMLVideoElement extends HTMLElement {});
  define('createImageBitmap', createImageBitmap);
  // Node's own localStorage is experimental and warns on first read; a page gets the browser's.
  define('localStorage', new Storage());
  define('sessionStorage', new Storage());
  define('Storage', Storage);
  // The JS heap the page's load log reads (Chrome's performance.memory): the process's own figures here.
  Object.defineProperty(performance, 'memory', {
    configurable: true,
    get: () => {
      const m = process.memoryUsage();
      return {
        usedJSHeapSize: m.heapUsed,
        totalJSHeapSize: m.heapTotal,
        jsHeapSizeLimit: m.heapTotal,
        arrayBuffers: m.arrayBuffers,
        rss: m.rss,
      };
    },
  });
  define('fetch', pageFetch({ origin: new URL(url).origin, ...fetchOptions }));
  const document = new Document(g);
  define('document', document);
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1],
    head = /<head[^>]*>([\s\S]*)<\/head>/i.exec(html)?.[1];
  if (head) parseInto(document, document.head, head);
  parseInto(document, document.body, body ?? html);
  const queue = g.GPUQueue?.prototype;
  if (queue)
    queue.copyExternalImageToTexture = function (source, destination, size) {
      copyExternalImage(this, source, destination, size);
    };
  return document;
}
