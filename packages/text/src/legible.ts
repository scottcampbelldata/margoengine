// Legible text over any picture: WCAG contrast of linear colours, the halo a label needs to hold a contrast ratio
// against the worst background it can sit on, and the scrim a card needs. Pure maths, no GPU, no globals.
// Source: WCAG 2.1 success criterion 1.4.3 "Contrast (Minimum)" (W3C Recommendation, 2018): ratio (L1 + 0.05) / (L2 + 0.05)
// of relative luminances, at least 4.5 for text under 18 pt.

/** A linear-light RGB colour, channels 0..1 (values above 1 are clamped when measured). */
export type LinearRGB = readonly [number, number, number];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const mix = (a: LinearRGB, b: LinearRGB, t: number): LinearRGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Relative luminance (Rec. 709 weights) of a linear colour. */
export function relativeLuminance(c: LinearRGB): number {
  return 0.2126 * clamp01(c[0]) + 0.7152 * clamp01(c[1]) + 0.0722 * clamp01(c[2]);
}
/** WCAG contrast ratio of two linear colours, 1 to 21. */
export function contrastRatio(a: LinearRGB, b: LinearRGB): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export interface LegibleOptions {
  /** The contrast ratio to hold. Default 4.5 (WCAG AA for body text). */
  min?: number;
  /** Linear colour of the local background the label sits on. Default: the worst case for the halo (white under a light label, black under a dark one). */
  background?: LinearRGB;
  /** Halo colour. Default: near-black under a light label, near-white under a dark one. */
  halo?: LinearRGB;
  /** Halo width in em (the text's font size). Default 0.1; the text package clamps an outline to about 0.14 em. */
  width?: number;
}
/** Text options (`Text` outline and shadow fields) that keep a label legible, and the contrast they reach. */
export interface LegibleStyle {
  outlineColor: [number, number, number];
  /** In em: multiply by the font size for `Text.outlineWidth`. */
  outlineWidthEm: number;
  outlineOpacity: number;
  shadowColor: [number, number, number];
  shadowOpacity: number;
  /** In em: multiply by the font size for `Text.shadowBlur`. */
  shadowBlurEm: number;
  /** Contrast of the fill against the halo as it lies over the background. */
  contrast: number;
}

/**
 * The halo a label of colour `fill` needs: a dark outline under light text (a light one under dark text), as opaque as
 * the contrast needs, plus a soft shadow. The fill is measured against the halo laid over the background, which is
 * what every glyph edge sits on, so the ratio holds on any picture behind (snow, plaster or footage).
 * @example
 * const s = legibleStyle([0.9, 0.85, 0.7]);
 * new Text({ text: 'DAVOS', fontSize: 40, outlineColor: s.outlineColor, outlineWidth: s.outlineWidthEm * 40, outlineOpacity: s.outlineOpacity });
 */
export function legibleStyle(fill: LinearRGB, options: LegibleOptions = {}): LegibleStyle {
  const { min = 4.5, width = 0.1 } = options;
  const light = relativeLuminance(fill) > 0.18;
  const halo: LinearRGB = options.halo ?? (light ? [0.004, 0.006, 0.009] : [0.95, 0.94, 0.9]);
  const background: LinearRGB = options.background ?? (light ? [1, 1, 1] : [0, 0, 0]);
  let opacity = 1,
    contrast = contrastRatio(fill, halo);
  // The least halo that holds the ratio, in steps of 5%, so a label over a dark background stays light.
  for (let o = 0.5; o <= 1.0001; o += 0.05) {
    const c = contrastRatio(fill, mix(background, halo, o));
    if (c >= min) {
      opacity = Math.min(1, o);
      contrast = c;
      break;
    }
  }
  return {
    outlineColor: [halo[0], halo[1], halo[2]],
    outlineWidthEm: width,
    outlineOpacity: opacity,
    shadowColor: [halo[0], halo[1], halo[2]],
    shadowOpacity: Math.min(1, opacity * 0.7),
    shadowBlurEm: width * 1.2,
    contrast,
  };
}

/**
 * The opacity of a dark scrim (a soft panel or gradient laid behind a card's text) that lifts the contrast of `fill`
 * over a picture whose brightest part behind the text is `background`, to `min`. 0 when it already holds; 1 when even
 * an opaque scrim cannot (the fill is too dark for it).
 */
export function scrimOpacity(
  fill: LinearRGB,
  background: LinearRGB,
  { min = 4.5, scrim = [0.004, 0.006, 0.009] as LinearRGB } = {},
): number {
  if (contrastRatio(fill, background) >= min) return 0;
  if (contrastRatio(fill, scrim) < min) return 1;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(fill, mix(background, scrim, mid)) >= min) hi = mid;
    else lo = mid;
  }
  return hi;
}
