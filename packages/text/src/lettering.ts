// Painted lettering on a flat panel: a railway car's letterboard, a tender side, a ship's bow name, a truck door. The
// glyphs come from a real font through `extrudeText`; only their front faces are kept, laid on the panel a paint
// film's height above it, so the lettering is ordinary geometry that every glTF viewer draws, that wears with the
// surface under it (the same wear masks reach it) and that needs no decal pass at run time. Sign painters condensed
// a name to fit its board rather than run it off the edge; `fit: 'condense'` does the same and reports the factor.
import { extrudeText, type ExtrudeTextOptions } from './extrude.js';

type Vec3 = readonly [number, number, number];
/**
 * A flat panel in world (or model) space: `origin` is its lower-left corner, `u` runs along the line of text to the
 * lower-right corner and `v` up to the upper-left corner. The lettering faces `u x v`, so give `u` and `v` in that
 * order seen from outside.
 */
export interface LetteringPanel {
  readonly origin: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
}
/** Options of {@link letterPanel}. */
export interface LetteringOptions {
  /** A TrueType or OpenType font (bytes, parsed outlines or a custom FontLike), as `extrudeText` takes it. */
  readonly font: ExtrudeTextOptions['font'];
  /** Letter height (the font's em size) in metres, above 0. Default 0.8 of the panel's height. */
  readonly height?: number;
  /** Where the line sits across the panel. Default 'center'. */
  readonly align?: 'left' | 'center' | 'right';
  /** Gap kept to the panel's left and right edges, metres, 0 or more. Default 0.05 of the panel's width. */
  readonly margin?: number;
  /** Height of the paint above the panel, metres, above 0. Default 0.0008 (a few coats of paint and varnish). */
  readonly offset?: number;
  /** A line wider than the panel: 'condense' squeezes it to fit (default); 'error' throws. */
  readonly fit?: 'condense' | 'error';
  /** Extra spacing between letters in em units. Default 0. */
  readonly letterSpacing?: number;
  /** Curve subdivisions per glyph segment, 1 to 64. Default 6 (plenty at a letterboard's size). */
  readonly curveSegments?: number;
  /** Passed to the OpenType reader for CFF fonts, as `extrudeText` takes it. */
  readonly openType?: ExtrudeTextOptions['openType'];
}
/** The lettering's geometry and how it was laid. */
export interface Lettering {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** The panel's own coordinates, 0 to 1 across `u` and `v`. */
  readonly uvs: Float32Array;
  readonly indices: Uint32Array;
  /** Width and height of the laid line in metres. */
  readonly width: number;
  readonly height: number;
  /** Horizontal squeeze applied to fit the panel: 1 when the line fitted as set. */
  readonly condensed: number;
}

const finite3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.sqrt(dot(a, a));
function positive(value: number | undefined, fallback: number, name: string): number {
  const v = value ?? fallback;
  if (!(typeof v === 'number' && Number.isFinite(v) && v > 0))
    throw new RangeError(`letterPanel ${name} must be a finite number above 0; pass metres`);
  return v;
}

/**
 * Lays one line of `text` on `panel` in `options.font`, returning front-facing glyph geometry a paint film above the
 * panel. An empty or all-space `text` returns no triangles.
 * @throws TypeError without a font or panel; RangeError for a degenerate or non-square panel, a bad size, or a line
 * that does not fit with `fit: 'error'`.
 */
export function letterPanel(text: string, panel: LetteringPanel, options: LetteringOptions): Lettering {
  if (typeof text !== 'string') throw new TypeError('letterPanel text must be a string; pass the words to paint');
  if (text.includes('\n')) throw new RangeError('letterPanel paints one line; call it once per panel line');
  if (!panel || !finite3(panel.origin) || !finite3(panel.u) || !finite3(panel.v))
    throw new TypeError('letterPanel panel needs origin, u and v as three finite numbers each');
  if (!options?.font) throw new TypeError('letterPanel needs a font; pass {font: bytes or parsed outlines}');
  const width = len(panel.u),
    tall = len(panel.v);
  if (!(width > 0 && tall > 0)) throw new RangeError('letterPanel panel u and v must not be zero; pass its edges');
  if (Math.abs(dot(panel.u, panel.v)) > 1e-6 * width * tall)
    throw new RangeError('letterPanel panel u and v must be at right angles; pass a rectangle');
  const size = positive(options.height, 0.8 * tall, 'height'),
    offset = positive(options.offset, 0.0008, 'offset'),
    margin = options.margin ?? 0.05 * width;
  if (!(Number.isFinite(margin) && margin >= 0 && 2 * margin < width))
    throw new RangeError('letterPanel margin must be 0 or more and leave room on the panel; pass metres');
  const segments = options.curveSegments ?? 6;
  if (!Number.isInteger(segments) || segments < 1 || segments > 64)
    throw new RangeError('letterPanel curveSegments must be an integer from 1 to 64');
  if (size > tall) throw new RangeError(`letterPanel height ${size} m is taller than the ${tall} m panel`);
  const glyphs = extrudeText(text, {
    font: options.font,
    size,
    depth: 0,
    curveSegments: segments,
    letterSpacing: options.letterSpacing ?? 0,
    ...(options.openType ? { openType: options.openType } : {}),
  });
  const { min, max } = glyphs.boundingBox,
    lineWidth = max[0] - min[0],
    lineHeight = max[1] - min[1],
    room = width - 2 * margin;
  let condensed = 1;
  if (lineWidth > room) {
    if (options.fit === 'error')
      throw new RangeError(
        `letterPanel '${text}' is ${lineWidth.toFixed(3)} m wide; the panel holds ${room.toFixed(3)} m`,
      );
    condensed = room / lineWidth;
  }
  const laid = lineWidth * condensed,
    align = options.align ?? 'center',
    left = align === 'left' ? margin : align === 'right' ? width - margin - laid : (width - laid) / 2,
    bottom = (tall - lineHeight) / 2;
  const ue: Vec3 = [panel.u[0] / width, panel.u[1] / width, panel.u[2] / width],
    ve: Vec3 = [panel.v[0] / tall, panel.v[1] / tall, panel.v[2] / tall],
    n: Vec3 = [ue[1] * ve[2] - ue[2] * ve[1], ue[2] * ve[0] - ue[0] * ve[2], ue[0] * ve[1] - ue[1] * ve[0]];
  // Keep the front caps only: the first group holds both caps, and a front triangle's normal is +z.
  const capCount = glyphs.groups.find((g) => g.materialIndex === 0)?.count ?? 0,
    keep: number[] = [],
    remap = new Map<number, number>();
  for (let t = 0; t < capCount; t += 3) {
    const a = glyphs.indices[t];
    if (glyphs.normals[a * 3 + 2] <= 0) continue;
    for (let k = 0; k < 3; k++) {
      const i = glyphs.indices[t + k];
      if (!remap.has(i)) remap.set(i, remap.size);
      keep.push(remap.get(i) as number);
    }
  }
  const count = remap.size,
    positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3),
    uvs = new Float32Array(count * 2);
  for (const [from, to] of remap) {
    const s = left + (glyphs.positions[from * 3] - min[0]) * condensed,
      t = bottom + (glyphs.positions[from * 3 + 1] - min[1]);
    for (let c = 0; c < 3; c++) {
      positions[to * 3 + c] = panel.origin[c] + ue[c] * s + ve[c] * t + n[c] * offset;
      normals[to * 3 + c] = n[c];
    }
    uvs[to * 2] = s / width;
    uvs[to * 2 + 1] = t / tall;
  }
  return { positions, normals, uvs, indices: Uint32Array.from(keep), width: laid, height: lineHeight, condensed };
}
