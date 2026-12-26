// Colors of the `presentation` look, all derived from one accent color.
//
// Builders read them through `palette()`, so colors the author set with
// `style` or `classDef` still win.

import { contrast, formatColor, parseColor, type Rgba } from './look';

/** Used when no accent is given: a calm navy. */
export const DEFAULT_ACCENT = '#1e4e8c';

export interface Swatch {
  fill: string;
  /** Black, white or slate, whichever reads well on the fill. */
  text: string;
  /** Lines drawn on top of the fill. */
  detail: string;
}

export interface Brand {
  /** The accent, then three steps towards the canvas. */
  tints: Swatch[];
  /** For the one thing that should stand out. */
  highlight: Swatch;
  danger: Swatch;
  neutral: Swatch;
  /** Barely tinted, for notes, bands and groups. */
  soft: Swatch;
  softHighlight: Swatch;
  /** The accent as text or a line on the canvas. */
  ink: string;
  border: string;
  grid: string;
  /** Eight colors that can be told apart, for data series. */
  series: string[];
}

const WHITE: Rgba = [255, 255, 255, 1];
const BLACK: Rgba = [0, 0, 0, 1];
const SLATE: Rgba = [30, 41, 59, 1];
const LIGHT_CANVAS = WHITE;
const DARK_CANVAS: Rgba = [15, 23, 42, 1];

/** An opaque hex color, or undefined when `color` cannot be read. */
export function parseAccent(color: string): string | undefined {
  const c = parseColor(color);
  return c ? formatColor([c[0], c[1], c[2], 1]) : undefined;
}

function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
}

/** Move `c` away from the canvas until it stands out by `ratio`. */
function standOut(c: Rgba, canvas: Rgba, ratio: number): Rgba {
  const away = canvas === DARK_CANVAS ? WHITE : BLACK;
  for (let t = 0; t < 1; t += 0.05) {
    const moved = mix(c, away, t);
    if (contrast(moved, canvas) >= ratio) return moved;
  }
  return away;
}

function textOn(fill: Rgba): Rgba {
  return [WHITE, SLATE].find((c) => contrast(c, fill) >= 4.5) ?? (contrast(WHITE, fill) > contrast(BLACK, fill) ? WHITE : BLACK);
}

function swatch(fill: Rgba): Swatch {
  const text = textOn(fill);
  return { fill: formatColor(fill), text: formatColor(text), detail: formatColor(mix(fill, text, 0.4)) };
}

/** Hue in degrees; grays count as blue, which amber goes well with. */
function hue([r, g, b]: Rgba): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d < 20) return 220;
  const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

export function brandFor(accent: string | undefined, dark: boolean): Brand {
  const canvas = dark ? DARK_CANVAS : LIGHT_CANVAS;
  const base = parseColor((accent && parseAccent(accent)) || DEFAULT_ACCENT)!;
  const main = standOut(base, canvas, dark ? 2.5 : 1.6);
  // Amber stands out from most colors, but not from its neighbours.
  const h = hue(base);
  const pop: Rgba = h < 75 || h > 340 ? [13, 148, 136, 1] : [245, 158, 11, 1];
  const gray: Rgba = dark ? [100, 116, 139, 1] : [148, 163, 184, 1];
  const tint = (t: number) => mix(main, canvas, t);
  // Bright amber is worth a little contrast: 3:1 would turn it brown.
  const line = (c: Rgba) => formatColor(standOut(c, canvas, c === pop ? 2.4 : 3));
  // The second step goes as far as the text color of the first allows.
  const second = [0.3, 0.25, 0.2, 0.15].find((t) => contrast(textOn(main), tint(t)) >= 4.5) ?? 0.12;
  // Shades of the accent for data, darker or lighter, wherever there is room.
  const strong = standOut(base, canvas, 3);
  const towards = contrast(strong, canvas) > 12 ? canvas : dark ? WHITE : BLACK;
  const shade = (t: number) => mix(strong, towards, t);
  return {
    tints: [main, tint(second), tint(0.6), tint(0.8)].map(swatch),
    highlight: swatch(pop),
    danger: swatch(dark ? [239, 68, 68, 1] : [185, 28, 28, 1]),
    neutral: swatch(gray),
    soft: swatch(tint(0.93)),
    softHighlight: swatch(mix(pop, canvas, 0.82)),
    ink: formatColor(standOut(base, canvas, 4.5)),
    border: formatColor(tint(dark ? 0.5 : 0.7)),
    grid: dark ? '#273449' : '#e8edf3',
    series: [strong, pop, shade(0.5), gray, shade(0.25), mix(pop, main, 0.45), [190, 80, 120, 1] as Rgba, mix(gray, main, 0.5)].map(line),
  };
}

const plain = (label: string) => label.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether `wanted` turns highlighting off. A label of that name comes first. */
export function isNone(names: string[], wanted: string): boolean {
  return plain(wanted) === 'none' && !names.some((n) => plain(n) === 'none');
}

/** Positions of the label to highlight. Empty when there is none like it. */
export function findLabel(names: string[], wanted: string): number[] {
  return names.flatMap((n, i) => (plain(n) === plain(wanted) ? [i] : []));
}

/** A color stepping back behind the highlighted ones. */
export function fade(fill: string, dark: boolean): string {
  return formatColor(mix(parseColor(fill) ?? WHITE, dark ? DARK_CANVAS : LIGHT_CANVAS, 0.65));
}

/** One shade per slice. Highlights the slices at `chosen`, by default the
 *  largest one, if there is one. */
export function sliceFills(values: number[], brand: Brand, dark: boolean, chosen?: number[]): string[] {
  const top = new Set(chosen ?? [soleMaximum(values)].filter((i) => i !== -1));
  const rest = values.length - top.size;
  if (rest > 5) {
    // The highlight color is one of the series; keep it for the chosen ones.
    if (!chosen?.length) return values.map((_, i) => brand.series[i % brand.series.length]);
    const others = brand.series.filter((_, i) => i !== 1);
    return values.map((_, i) => (top.has(i) ? brand.highlight.fill : others[i % others.length]));
  }
  const from = parseColor(brand.tints[0].fill)!;
  let step = 0;
  return values.map((_, i) =>
    top.has(i) ? brand.highlight.fill : formatColor(mix(from, dark ? DARK_CANVAS : LIGHT_CANVAS, (step++ * 0.72) / Math.max(1, rest - 1))),
  );
}

/** Index of the largest of three or more values; -1 when it is shared. */
export function soleMaximum(values: (number | null)[]): number {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 3) return -1;
  const max = known.reduce((a, b) => Math.max(a, b));
  return known.filter((v) => v === max).length === 1 ? values.indexOf(max) : -1;
}

/** Text for a fill from `brandFor` or `sliceFills`. */
export function brandText(fill: string): string {
  return formatColor(textOn(parseColor(fill) ?? WHITE));
}

/** A soft shadow under a shape, from plain copies of it: SVG filters are lost
 *  in many slide editors. */
export function withShadow(shape: string, dark: boolean): string {
  const tag = shape.match(/^<\w+[^<>]*>/)?.[0];
  if (!tag) return shape;
  const bare = tag.replace(/\s(?:fill|stroke|stroke-[a-z]+|class)="[^"]*"/g, '');
  const copy = (dy: number, opacity: number) =>
    bare.replace(/\s*\/>$/, ` transform="translate(0,${dy})" fill="#0f172a" fill-opacity="${dark ? opacity * 3 : opacity}"/>`);
  return copy(4, 0.05) + copy(2.5, 0.07) + copy(1, 0.08) + shape;
}
