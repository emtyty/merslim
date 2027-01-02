// XY chart (bar and line) → standalone SVG and text.
//
// Both outputs share `resolve`, which settles what the source leaves open:
// the range of the value axis, and where each value sits on the other one.

import { displayWidth, padRight, truncate } from './ascii/textWidth';
import { estimateTextWidth, splitOnBr, wrapText } from './layout/flowchartGeometry';
import { TECHNICAL_SHADES, applyLook } from './look';
import { NOVA_SERIES } from './nova';
import { emphasize, findLabel, highlightList } from './highlight';
import { findTarget, isError, placeNear, stackNotes } from './notes';
import { soleMaximum } from './presentation';
import { drawNote, escXml, palette, svgOpen, tspans, type BuildOptions } from './svgBuilders';
import type { BBox } from './layout/flowchartGeometry';
import type { NoteIR, XYChartIR, XYChartSeries } from './types';
import { MAX_VALUE, markerPlace, stackSpans } from './xyChartParser';

// ── Scales ───────────────────────────────────────────────────────────────

interface Range {
  min: number;
  max: number;
}

interface Resolved {
  series: XYChartSeries[];
  /** Most values in any series, or the number of categories. */
  slots: number;
  /** Names along the x axis. Absent when it has a numeric range. */
  categories?: string[];
  xRange?: Range;
  /** `min` is where the axis starts; it is above `max` on a reversed axis. */
  value: Range;
  ticks: number[];
  /** Where stacked bars start and end, for each bar series. */
  spans?: ([from: number, to: number] | null)[][];
}

/** Round steps covering a range, about `count` of them. */
function tickStep(span: number, count: number): number {
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

function ticksIn({ min, max }: Range, count: number): number[] {
  const [lo, hi] = [Math.min(min, max), Math.max(min, max)];
  if (tooNarrow(lo, hi)) return [lo];
  const step = tickStep(hi - lo, count);
  const first = Math.ceil(lo / step - 1e-9);
  const last = Math.floor(hi / step + 1e-9);
  // Counted, because adding 1 to a huge `first` may not change it.
  return Array.from({ length: Math.min(last - first, count * 2) + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

/** Too close together, for their size, to tell steps between them apart. */
function tooNarrow(lo: number, hi: number): boolean {
  return hi - lo <= Math.max(Math.abs(lo), Math.abs(hi)) * 1e-9 || hi - lo < 1e-290;
}

const usable = (v: number | null | undefined): v is number => typeof v === 'number' && Math.abs(v) <= MAX_VALUE;

function resolve(ir: XYChartIR): Resolved {
  const named = ir.xAxis.categories;
  const longest = ir.series.reduce((n, s) => Math.max(n, s.values.length), 0);
  const slots = named ? named.length : longest;
  const series = ir.series.map((s) => ({ ...s, values: s.values.slice(0, slots).map((v) => (usable(v) ? v : null)) }));
  const xRange = named ? undefined : ir.xAxis.range;
  const bars = series.filter((s) => s.kind === 'bar');
  const spans = ir.stacked && bars.length > 1 ? stackSpans(bars) : undefined;
  if (spans) {
    // Parts of a stack belong together by position, so a short series ends
    // early rather than being spread over the whole axis.
    const longestBar = bars.reduce((n, s) => Math.max(n, s.values.length), 0);
    for (const s of bars) while (s.values.length < longestBar) s.values.push(null);
  }
  const categories = named ?? (xRange ? undefined : Array.from({ length: slots }, (_, i) => String(i + 1)));

  let value = ir.yAxis.range;
  if (!value) {
    // Bars show size by their length, so they need zero on the axis.
    let lo = series.some((s) => s.kind === 'bar') ? 0 : Infinity;
    let hi = lo === 0 ? 0 : -Infinity;
    for (const s of series) {
      const ends = spans && s.kind === 'bar' ? spans[bars.indexOf(s)].map((span) => span?.[1] ?? null) : s.values;
      for (const v of ends) {
        if (v === null) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    if (lo > hi) [lo, hi] = [0, 1];
    if (tooNarrow(lo, hi)) {
      const room = Math.abs(lo) * 0.1 || 1;
      [lo, hi] = [lo - room, hi + room];
    }
    const step = tickStep(hi - lo, 5);
    value = { min: Math.floor(lo / step + 1e-9) * step, max: Math.ceil(hi / step - 1e-9) * step };
  } else if (tooNarrow(Math.min(value.min, value.max), Math.max(value.min, value.max))) {
    const room = Math.abs(value.min) * 0.1 || 1;
    value = { min: value.min - room, max: value.min + room };
  }
  return { series, slots, categories, xRange, value, ticks: ticksIn(value, 5), spans };
}

/** Position of `v` along a range, 0 to 1 inside it. */
function fraction(v: number, { min, max }: Range): number {
  return max === min ? 0.5 : v / (max - min) - min / (max - min);
}

/** The x value a series puts its `i`-th value at: spread evenly, as in mermaid. */
function spread(range: Range, i: number, count: number): number {
  return count < 2 ? range.min : range.min + (range.max / (count - 1) - range.min / (count - 1)) * i;
}

/** Where bars start: at zero, or at the edge nearest to it. */
function baseline({ min, max }: Range): number {
  return Math.max(Math.min(min, max), Math.min(Math.max(min, max), 0));
}

export function formatNumber(v: number, grouped = true): string {
  const n = Number(v.toPrecision(12));
  if (n === 0) return '0';
  if (Math.abs(n) >= 1e15 || Math.abs(n) < 1e-6) return n.toExponential().replace('e+', 'e');
  const [whole, part] = String(n).split('.');
  return (grouped ? whole.replace(/\B(?=(\d{3})+$)/g, ',') : whole) + (part ? `.${part}` : '');
}

export const oneLine = (text: string) => splitOnBr(text).join(' ');

/** What the `i`-th of `total` values in a series is called on the x axis. */
function nameAt({ categories, xRange }: Resolved, i: number, total: number): string {
  return categories ? oneLine(categories[i]) : formatNumber(spread(xRange!, i, total), false);
}

/** What was given as not measured, by name, with the parts it applies to. */
export function unmeasuredNote(entries: { name: string; part?: string; note?: string }[]): string | undefined {
  const byName = new Map<string, string[]>();
  for (const { name, part, note } of entries) {
    const detail = [part, note].filter(Boolean).join(': ');
    byName.set(name, [...(byName.get(name) ?? []), ...(detail ? [detail] : [])]);
  }
  if (byName.size === 0) return undefined;
  return `Not measured: ${[...byName].map(([name, details]) => (details.length > 0 ? `${name} (${details.join('; ')})` : name)).join(', ')}`;
}

function missingValues(ir: XYChartIR, resolved: Resolved): string | undefined {
  const { series, slots } = resolved;
  const missing = series.map((s) => (s.unmeasured ?? []).filter((i) => i < slots));
  return unmeasuredNote(
    series.flatMap((s, k) =>
      missing[k].map((i) => ({
        name: nameAt(resolved, i, s.values.length),
        // The series only matters if another one has a value there.
        part: s.name && !missing.every((m) => m.includes(i)) ? oneLine(s.name) : undefined,
        note: s.labels?.[i] && oneLine(s.labels[i]),
      })),
    ),
  );
}

/** What can be highlighted: categories with bars, then whole series. */
export function xyChartLabels(ir: XYChartIR): string[] {
  return [...new Set([...barNames(ir), ...ir.series.flatMap((s) => (s.name ? [oneLine(s.name)] : []))])];
}

function barNames(ir: XYChartIR): string[] {
  const resolved = resolve(ir);
  return resolved.series.flatMap((s) => (s.kind === 'bar' ? s.values.map((_, i) => nameAt(resolved, i, s.values.length)) : []));
}

/** The values a note is about: one of a series (`Sales, Feb`), or all in a
 *  category. */
function noteTargets(resolved: Resolved, name: string): { s: number; i: number }[] {
  const all = resolved.series.flatMap((s, k) => s.values.map((_, i) => ({ s: k, i, at: nameAt(resolved, i, s.values.length), series: s.name && oneLine(s.name) })));
  return findTarget(all.map((v) => [v.at, v.series && `${v.series}, ${v.at}`]), name).map((n) => all[n]);
}

/** Whether a note can name this. */
export const chartHas = (ir: XYChartIR, name: string) => noteTargets(resolve(ir), name).length > 0;

const CHART_NOTE_CHARS = 32;

// ── SVG ──────────────────────────────────────────────────────────────────

// Neighbours stay apart for color-blind readers, and every color has a
// contrast of at least 3:1 on both the light and the dark canvas.
const SERIES_COLORS = ['#3b82f6', '#d97706', '#059669', '#ef4444', '#8b5cf6', '#0891b2', '#db2777', '#65a30d'];
const MODERN_SERIES = ['#4a6ff3', '#b87d0f', '#139c75', '#de586a', '#8a5bd0', '#1c93ab', '#c94f8c', '#6b8f2a'];
/** Tell lines apart where color can't: in grayscale, and past the last color. */
const DASHES = ['', '7 4', '2 4', '10 4 2 4'];

const LABEL = 12;
const LINE_H = 15;
const BAR_MAX = 24;
/** Slides are read from afar, with fewer bars. */
const BAR_MAX_WIDE = 56;
const BAR_GAP = 2;
const PLOT_W = 600;
const PLOT_W_MAX = 2400;
const PLOT_H = 340;

/** One color per series, in the shades of the look. */
export function seriesColors(options: BuildOptions): string[] {
  const { brand, nova } = palette(options);
  return brand?.series ?? (options.look === 'technical' ? TECHNICAL_SHADES : options.look === 'modern' ? MODERN_SERIES : nova ? NOVA_SERIES : SERIES_COLORS);
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function buildXYChartSvg(ir: XYChartIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const padding = options.padding ?? 24;
  const technical = options.look === 'technical';
  const across = ir.horizontal ?? false;
  const resolved = resolve(ir);
  const { series, slots, categories, xRange, value, ticks, spans } = resolved;
  const bars = series.filter((s) => s.kind === 'bar');
  /** Bars next to each other in one category. */
  const lanes = spans ? 1 : bars.length;

  // Everything is placed relative to the top left of the plot; the canvas is
  // fitted around it at the end.
  const box = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const parts: string[] = [];
  /** What notes should not cover. */
  const taken: BBox[] = [];
  const cover = (x0: number, y0: number, x1: number, y1: number) => {
    box.x0 = Math.min(box.x0, x0);
    box.y0 = Math.min(box.y0, y0);
    box.x1 = Math.max(box.x1, x1);
    box.y1 = Math.max(box.y1, y1);
  };
  const text = (lines: string[], x: number, y: number, anchor: 'start' | 'middle' | 'end', size = LABEL, attrs = `fill="${common.subtle}"`) => {
    const w = lines.reduce((max, l) => Math.max(max, estimateTextWidth(l, size)), 0);
    const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    cover(left, y - size, left + w, y + (lines.length - 1) * LINE_H + 4);
    taken.push({ x: left, y: y - size, width: w, height: (lines.length - 1) * LINE_H + size + 4 });
    const content = lines.length === 1 ? escXml(lines[0]) : tspans(lines, r2(x), LINE_H);
    parts.push(`<text x="${r2(x)}" y="${r2(y)}" text-anchor="${anchor}" font-size="${size}" ${attrs}>${content}</text>`);
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: string) =>
    parts.push(`<line x1="${r2(x1)}" y1="${r2(y1)}" x2="${r2(x2)}" y2="${r2(y2)}" stroke="${color}" stroke-width="1"/>`);

  // ── Size of the plot
  const count = Math.max(1, slots);
  const barRoom = lanes * 10 + 8;
  const sideLabels = across && categories ? categories.map((c) => wrapText(c, 28)) : [];
  const rowH = sideLabels.reduce((h, l) => Math.max(h, l.length * LINE_H + 8), Math.max(28, barRoom));
  const length = across
    ? (categories ? count * rowH : Math.max(PLOT_H, count * barRoom))
    : Math.max(PLOT_W, Math.min(PLOT_W_MAX, count * Math.max(16, barRoom)));
  const [width, height] = across ? [PLOT_W, length] : [length, PLOT_H];
  // Points and labels at the edge stick out a little.
  cover(0, -6, width, height);

  const band = length / count;
  // On a numeric axis the outer bars need room beside their value.
  const inset = categories || bars.length === 0 ? 0 : band / 2;
  const along = (i: number, total: number) =>
    categories ? (i + 0.5) * band : inset + fraction(spread(xRange!, i, total), xRange!) * (length - inset * 2);
  const up = (v: number) => (across ? fraction(v, value) * width : (1 - fraction(v, value)) * height);

  // ── Value axis
  for (const t of ticks) {
    const p = up(t);
    if (across) {
      line(p, 0, p, height, brand?.grid ?? common.border);
      text([formatNumber(t)], p, height + 20, 'middle');
    } else {
      line(0, p, width, p, brand?.grid ?? common.border);
      text([formatNumber(t)], -10, p + 4, 'end');
    }
  }

  // ── Category axis
  if (!categories) {
    for (const t of ticksIn(xRange!, across ? 6 : 8)) {
      const p = inset + fraction(t, xRange!) * (length - inset * 2);
      if (across) text([formatNumber(t, false)], -10, p + 4, 'end');
      else text([formatNumber(t, false)], p, height + 20, 'middle');
    }
  } else if (across) {
    sideLabels.forEach((lines, i) => text(lines, -10, (i + 0.5) * band + 4 - ((lines.length - 1) * LINE_H) / 2, 'end'));
  } else {
    const flat = categories.map((c) => wrapText(c, Math.max(4, Math.floor((band - 6) / 7))));
    const fits = flat.every((lines) => lines.length <= 3 && lines.every((l) => estimateTextWidth(l, LABEL) <= band - 6));
    // Numbers that only count the values may be thinned out; names are kept
    // for as long as they can be read.
    const every = fits ? 1 : Math.ceil((ir.xAxis.categories ? 14 : 30) / band);
    categories.forEach((c, i) => {
      if (i % every !== 0) return;
      const x = (i + 0.5) * band;
      if (fits || !ir.xAxis.categories) return text(fits ? flat[i] : [c], x, height + 20, 'middle');
      const label = oneLine(c);
      const reach = estimateTextWidth(label, LABEL) * Math.SQRT1_2;
      cover(x - reach - 8, height, x, height + reach + 22);
      parts.push(`<text x="${r2(x + 4)}" y="${height + 16}" text-anchor="end" font-size="${LABEL}" fill="${common.subtle}" transform="rotate(-45 ${r2(x + 4)} ${height + 16})">${escXml(label)}</text>`);
    });
  }

  // ── Markers. Their labels go above all else, so they are drawn later.
  const behindSeries = parts.length;
  const markers = (ir.markers ?? []).flatMap((m) => {
    const place = markerPlace(ir, m);
    if (place === null) return [];
    const p = categories ? (place + 0.5) * band : inset + fraction(place, xRange!) * (length - inset * 2);
    return [{ p, label: oneLine(m.label) }];
  });
  /** Whether a marker runs through here, where a value label would sit. */
  const marked = (p: number) => markers.some((m) => Math.abs(m.p - p) < 1);

  // ── Series
  const shades = seriesColors(options);
  const paint = (index: number) => {
    const dash = DASHES[(technical ? index : Math.floor(index / shades.length)) % DASHES.length];
    return { color: shades[index % shades.length], dash: dash && ` stroke-dasharray="${dash}"` };
  };
  // Looks redraw outlines, so a bar needs one there. By default the gap
  // between bars separates them.
  const barOutline = (color: string) =>
    technical ? ` stroke="${common.subtle}" stroke-width="1"` : options.look === 'sketch' ? ` stroke="${color}" stroke-width="1.5"` : '';
  const ink = `font-weight="500" fill="${common.text}"`;
  const nameOf = (i: number, total: number) => nameAt(resolved, i, total);
  const tooltip = (s: XYChartSeries, i: number, v: number) =>
    `<title>${escXml(`${s.name ? `${oneLine(s.name)}, ` : ''}${nameOf(i, s.values.length)}: ${formatNumber(v)}`)}</title>`;
  const [lo, hi] = [Math.min(value.min, value.max), Math.max(value.min, value.max)];
  const labels: (() => void)[] = [];

  const thick = Math.max(0.5, Math.min(brand ? BAR_MAX_WIDE : BAR_MAX, (band * 0.84 - BAR_GAP * (lanes - 1)) / Math.max(1, lanes)));
  const gap = lanes > 1 ? Math.min(BAR_GAP, band * 0.1) : 0;
  const group = lanes * thick + (lanes - 1) * gap;
  const zero = up(baseline(value));
  // Values go on the bars if there is room for all of them, and no line that
  // would run across them.
  const onlyBars = brand !== undefined && bars.length === series.length;
  const room = lanes > 1 ? thick + gap : band - 6;
  // A stack shows its total, unless a part of it is unknown.
  const totals = spans && Array.from({ length: slots }, (_, i) => bars.reduce((sum: number | null, s) => (sum === null || (s.values[i] ?? null) === null ? null : sum + s.values[i]!), 0));
  const numbered = onlyBars && (totals ? [totals] : bars.map((s) => s.values)).every((values) => values.every((v) => v === null || (across ? thick >= 12 : estimateTextWidth(formatNumber(v), 11) <= room)));
  // A single series gets the highlight color. With more, colors tell the
  // series apart, so the other bars fade instead.
  const single = onlyBars && bars.length === 1;
  const wanted = highlightList(options.highlight);
  const peak = single ? soleMaximum(bars[0].values) : -1;
  // A category comes before a series of the same name.
  const names = barNames(ir);
  const inNames = wanted?.filter((w) => findLabel(names, w).length > 0) ?? [];
  const others = wanted?.filter((w) => !inNames.includes(w)) ?? [];
  const isChosen = (i: number, total: number) => inNames.some((w) => findLabel([nameOf(i, total)], w).length > 0);
  const isNamed = (s: XYChartSeries) => s.name !== undefined && others.some((w) => findLabel([s.name!], w).length > 0);
  const anyNamed = series.some(isNamed);
  // Lines have no part that belongs to a category, so they stay as they are.
  const kept = brand ? undefined : 'strong';
  const showSeries = (s: XYChartSeries, markup: string) => emphasize(markup, anyNamed ? (isNamed(s) ? kept : 'faded') : undefined);
  const showBar = (s: XYChartSeries, i: number, markup: string) =>
    single || (!anyNamed && inNames.length === 0) ? markup : emphasize(markup, isNamed(s) || isChosen(i, s.values.length) ? kept : 'faded');
  const barFill = (s: XYChartSeries, i: number, color: string): string =>
    nova && series.length === 1 && isChosen(i, s.values.length) ? nova.accent : brand && single && (wanted ? isChosen(i, s.values.length) : i === peak) ? brand.highlight.fill : color;
  const labelBar = (label: string | undefined, tip: number, from: number, center: number) => {
    if (!label) return;
    const away = Math.sign(tip - zero) || (across ? 1 : -1);
    const middle = from + thick / 2;
    const aside = marked(center) && Math.abs(middle - center) < 1;
    labels.push(() =>
      across
        ? text([oneLine(label)], tip + away * 6, middle + (aside ? -4 : 4), away > 0 ? 'start' : 'end', 11, ink)
        : text([oneLine(label)], middle + (aside ? 5 : 0), tip + (away > 0 ? 14 : -6), aside ? 'start' : 'middle', 11, ink),
    );
  };
  let barIndex = 0;
  series.forEach((s, index) => {
    if (s.kind !== 'bar') return;
    const { color } = paint(index);
    const own = spans?.[barIndex];
    const offset = (spans ? 0 : barIndex) * (thick + gap) - group / 2;
    barIndex++;
    s.values.forEach((v, i) => {
      if (v === null) return;
      const center = along(i, s.values.length);
      const from = center + offset;
      const inRange = (n: number) => Math.max(lo, Math.min(hi, n));
      const [start, end] = own?.[i] ?? [0, v];
      const tip = up(inRange(end));
      const [near, far] = [Math.min(tip, zero), Math.max(tip, zero)];
      taken.push(across ? { x: near, y: from, width: far - near, height: thick } : { x: from, y: near, width: thick, height: far - near });
      const cut = end < lo || end > hi;
      // Only the last part of a stack is rounded; the others leave a gap.
      const last = !spans || !bars.slice(barIndex).some((other) => (other.values[i] ?? 0) * v > 0);
      let foot = spans ? up(inRange(start)) : zero;
      if (start !== 0) foot += Math.sign(tip - foot) * Math.min(1.5, Math.abs(tip - foot) / 3);
      const d = barPath(across, from, thick, foot, tip, technical || cut || !last ? 0 : 4);
      const bar = `<g>${tooltip(s, i, v)}<path d="${d}" fill="${barFill(s, i, color)}"${barOutline(color)}/></g>`;
      parts.push(showBar(s, i, bar));
      if (!spans) labelBar(s.labels?.[i] || (numbered ? formatNumber(v) : undefined), tip, from, center);
    });
  });
  // The parts of a stack are too close for labels, so they go on its end.
  if (spans) {
    totals!.forEach((total, i) => {
      const own = bars.flatMap((s) => (s.values[i] !== null && s.labels?.[i] ? [s.labels[i]] : []));
      if (numbered && total !== null) own.unshift(formatNumber(total));
      const ends = spans.flatMap((s) => (s[i] ? [s[i]![1]] : []));
      const [least, most] = [Math.min(0, ...ends), Math.max(0, ...ends)];
      const center = along(i, bars[0].values.length);
      labelBar(own.join(', '), up(Math.max(lo, Math.min(hi, most > 0 ? most : least))), center - thick / 2, center);
    });
  }

  // Zero is only worth a line of its own when bars stand on it.
  if (across) line(zero, 0, zero, height, common.subtle);
  else line(0, zero, width, zero, common.subtle);

  series.forEach((s, index) => {
    if (s.kind !== 'line') return;
    const first = parts.length;
    const { color, dash } = paint(index);
    const at = (i: number, v: number) => {
      const [a, b] = [along(i, s.values.length), up(v)];
      return across ? `${r2(b)} ${r2(a)}` : `${r2(a)} ${r2(b)}`;
    };
    let d = '';
    let pen = '';
    for (let i = 1; i < s.values.length; i++) {
      const [a, b] = [s.values[i - 1], s.values[i]];
      const part = a === null || b === null ? null : clip(a, b, lo, hi);
      if (!part) continue;
      const point = (t: number, v: number) => {
        const [p, q] = [along(i - 1, s.values.length), along(i, s.values.length)];
        const x = r2(p + (q - p) * t);
        return across ? `${r2(up(v))} ${x}` : `${x} ${r2(up(v))}`;
      };
      const [from, to] = [along(i - 1, s.values.length), along(i, s.values.length)];
      for (let t = 0; t <= 1; t += 0.05) {
        const [p, q] = [from + (to - from) * t, up(part.v0 + (part.v1 - part.v0) * t)];
        taken.push({ x: (across ? q : p) - 4, y: (across ? p : q) - 4, width: 8, height: 8 });
      }
      const start = point(part.t0, part.v0);
      d += `${start === pen ? '' : `${d && ' '}M ${start}`} L ${(pen = point(part.t1, part.v1))}`;
    }
    // Lifts the line off the solid bars behind it.
    if (d && brand && bars.length > 0) parts.push(`<path d="${d}" fill="none" stroke="${common.canvasBg}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/>`);
    if (d) parts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"${dash}/>`);

    s.values.forEach((v, i) => {
      if (v === null || v < lo || v > hi) return;
      const alone = (s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null;
      const label = s.labels?.[i];
      if (!alone && !label && band < 14) return;
      const [cx, cy] = at(i, v).split(' ').map(Number);
      parts.push(`<g>${tooltip(s, i, v)}<circle cx="${cx}" cy="${cy}" r="4.5" fill="${color}" stroke="${common.canvasBg}" stroke-width="2"/></g>`);
      const aside = marked(across ? cy : cx);
      if (label) labels.push(() => (across ? text([oneLine(label)], cx + 9, cy + (aside ? -4 : 4), 'start', 11, ink) : text([oneLine(label)], cx + (aside ? 5 : 0), cy - 10, aside ? 'start' : 'middle', 11, ink)));
    });
    parts.push(showSeries(s, parts.splice(first).join('')));
  });
  for (const draw of labels) draw();

  // ── Notes, next to their value with a line to it
  const byTarget = new Map<string, NoteIR[]>();
  for (const note of ir.notes ?? []) byTarget.set(note.target, [...(byTarget.get(note.target) ?? []), note]);
  for (const [target, notes] of byTarget) {
    // Of several values in a category, the one that ends furthest out.
    const ends = noteTargets(resolved, target).map(({ s, i }) => {
      const own = series[s];
      const v = (own.kind === 'bar' && spans ? spans[bars.indexOf(own)][i]?.[1] : own.values[i]) ?? baseline(value);
      const side = own.kind === 'bar' && !spans ? bars.indexOf(own) * (thick + gap) - group / 2 + thick / 2 : 0;
      return { s, i, v: Math.max(lo, Math.min(hi, v)), p: along(i, own.values.length) + side };
    });
    if (ends.length === 0) continue;
    const end = ends.reduce((a, b) => (b.v > a.v ? b : a));
    const at = across ? { x: up(end.v), y: end.p } : { x: end.p, y: up(end.v) };
    const stack = stackNotes(notes.map((n) => n.text), ir.noteWidth ?? CHART_NOTE_CHARS);
    // Clear of the axis labels, but free to stick out where nothing else is.
    const spot = placeNear(at, stack, taken, across ? { x: 0, y: 0, width: width + 1000, height } : { x: 0, y: -1000, width, height: height + 1000 });
    const box = { ...spot, width: stack.width, height: stack.height };
    cover(box.x, box.y, box.x + box.width, box.y + box.height);
    // The next one keeps some distance.
    taken.push({ x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 });
    const nearest = (v: number, from: number, size: number) => Math.max(from, Math.min(v, from + size));
    const [nx, ny] = [nearest(at.x, box.x, box.width), nearest(at.y, box.y, box.height)];
    const fades = (anyNamed || inNames.length > 0) && !isNamed(series[end.s]) && !isChosen(end.i, series[end.s].values.length);
    const show = (markup: string, text: string) => emphasize(markup, fades && !isError(text) ? 'faded' : undefined);
    parts.push(show(`<line x1="${r2(at.x)}" y1="${r2(at.y)}" x2="${r2(nx)}" y2="${r2(ny)}" stroke="${common.text}" stroke-width="1.5"/>`, notes[0].text));
    for (const n of stack.notes) parts.push(show(drawNote({ ...n, x: r2(box.x), y: r2(box.y + n.y) }, options), n.text));
  }

  // Labels fly from their line like flags. Going from the last to the first,
  // each one clears those after it, so no line runs through a label.
  const flags: { from: number; tier: number }[] = [];
  const [edge, top0] = [box.x1 + 8, box.y0 - 4];
  const markerLines: string[] = [];
  const dashed = (x1: number, y1: number, x2: number, y2: number) =>
    markerLines.push(`<line x1="${r2(x1)}" y1="${r2(y1)}" x2="${r2(x2)}" y2="${r2(y2)}" stroke="${common.subtle}" stroke-width="1.5" stroke-dasharray="5 4"/>`);
  if (across) {
    for (const p of new Set(markers.map((m) => m.p))) {
      dashed(0, p, edge - 4, p);
      text([markers.filter((m) => m.p === p).map((m) => m.label).join(', ')], edge, p + 4, 'start', 11, ink);
    }
  } else {
    for (const { p, label } of [...markers].sort((a, b) => b.p - a.p)) {
      const reach = p + 5 + estimateTextWidth(label, 11) + 8;
      const tier = flags.reduce((t, f) => (f.from < reach ? Math.max(t, f.tier + 1) : t), 0);
      flags.push({ from: p, tier });
      const y = top0 - tier * LINE_H;
      dashed(p, height, p, y - 10);
      text([label], p + 5, y, 'start', 11, ink);
    }
  }
  parts.splice(behindSeries, 0, ...markerLines);

  // ── Titles and legend, around what is there by now
  const below = across ? ir.yAxis.title : ir.xAxis.title;
  const beside = across ? ir.xAxis.title : ir.yAxis.title;
  if (below) text(splitOnBr(below), width / 2, box.y1 + 18, 'middle', 13, ink);
  if (beside) {
    const label = oneLine(beside);
    const x = box.x0 - 14;
    const half = estimateTextWidth(label, 13) / 2;
    cover(x - 13, height / 2 - half, x, height / 2 + half);
    parts.push(`<text x="${r2(x)}" y="${r2(height / 2)}" text-anchor="middle" font-size="13" ${ink} transform="rotate(-90 ${r2(x)} ${r2(height / 2)})">${escXml(label)}</text>`);
  }

  const missing = missingValues(ir, resolved);
  if (missing) text(wrapText(missing, Math.floor(width / 6.5)), 0, box.y1 + 20, 'start', 11);

  const rows: { x: number; name: string; index: number }[][] = [];
  let rowW = Infinity;
  series.forEach((s, index) => {
    if (!s.name) return;
    const name = oneLine(s.name);
    const w = 28 + estimateTextWidth(name, LABEL) + 18;
    if (rowW + w > width) {
      rows.push([]);
      rowW = 0;
    }
    rows[rows.length - 1].push({ x: rowW, name, index });
    rowW += w;
  });
  const top = box.y0 - 16;
  rows.reverse().forEach((row, k) => {
    const y = top - k * 20;
    for (const { x, name, index } of row) {
      const first = parts.length;
      const { color, dash } = paint(index);
      if (series[index].kind === 'bar') parts.push(`<rect x="${r2(x + 5)}" y="${y - 10}" width="12" height="12" rx="2" fill="${color}"${barOutline(color)}/>`);
      else parts.push(`<line x1="${r2(x)}" y1="${y - 4}" x2="${r2(x + 22)}" y2="${y - 4}" stroke="${color}" stroke-width="2.5"${dash}/>`);
      text([name], x + 28, y, 'start');
      parts.push(showSeries(series[index], parts.splice(first).join('')));
    }
  });
  if (ir.title) {
    const lines = splitOnBr(ir.title);
    text(lines, width / 2, box.y0 - 14 - (lines.length - 1) * LINE_H, 'middle', 16, `font-weight="600" fill="${common.text}"`);
  }

  const x = Math.floor(box.x0 - padding);
  const y = Math.floor(box.y0 - padding);
  const open = svgOpen(x, y, Math.ceil(box.x1 + padding) - x, Math.ceil(box.y1 + padding) - y, common.canvasBg, ir.title ? oneLine(ir.title) : 'XY chart');
  return applyLook(`${open}${parts.join('')}</svg>`, options.look);
}

/** A bar from `zero` to `tip`, rounded at the tip only. */
function barPath(across: boolean, from: number, thick: number, zero: number, tip: number, radius: number): string {
  const r = Math.min(radius, thick / 2, Math.abs(tip - zero));
  const back = tip - Math.sign(tip - zero) * r;
  const to = from + thick;
  const p = (a: number, v: number) => (across ? `${r2(v)} ${r2(a)}` : `${r2(a)} ${r2(v)}`);
  if (r < 0.5) return `M ${p(from, zero)} L ${p(from, tip)} L ${p(to, tip)} L ${p(to, zero)} Z`;
  return `M ${p(from, zero)} L ${p(from, back)} Q ${p(from, tip)} ${p(from + r, tip)} L ${p(to - r, tip)} Q ${p(to, tip)} ${p(to, back)} L ${p(to, zero)} Z`;
}

/** The part of a line from `a` to `b` that lies between `lo` and `hi`. */
function clip(a: number, b: number, lo: number, hi: number): { t0: number; v0: number; t1: number; v1: number } | null {
  if (Math.max(a, b) < lo || Math.min(a, b) > hi) return null;
  const bound = (v: number) => Math.max(lo, Math.min(hi, v));
  const [v0, v1] = [bound(a), bound(b)];
  const t = (v: number) => (a === b ? 0 : (v / 2 - a / 2) / (b / 2 - a / 2));
  return { t0: v0 === a ? 0 : t(v0), v0, t1: v1 === b ? 1 : t(v1), v1 };
}

// ── Text ─────────────────────────────────────────────────────────────────

const BAR_CELLS = 40;
const LABEL_CELLS = 30;
const FILLS = ['█', '▒', '▓', '░'];
const POINTS = ['●', '◆', '○', '◇'];

/** Text chart with one row per value, next to the number itself. Rows run
 *  sideways for both orientations: that leaves room for names and numbers. */
export function buildXYChartAscii(ir: XYChartIR): string {
  const resolved = resolve(ir);
  const { series, slots, categories, xRange, value, spans } = resolved;
  const out: string[] = [];
  if (ir.title) out.push(oneLine(ir.title), '═'.repeat(Math.max(4, displayWidth(oneLine(ir.title)))), '');

  let bars = 0;
  let lines = 0;
  const marks = series.map((s) => (s.kind === 'bar' ? FILLS[bars++ % FILLS.length] : POINTS[lines++ % POINTS.length]));
  const key = series.flatMap((s, k) => (s.name ? [`${marks[k]} ${oneLine(s.name)}`] : []));
  if (key.length > 0) out.push(key.join('   '));
  // Bars that don't start at zero exaggerate differences, so say where.
  const start = baseline(value);
  const from = start === 0 ? '' : `from ${formatNumber(start)}`;
  const axes = [
    ir.xAxis.title && `x: ${oneLine(ir.xAxis.title)}`,
    (ir.yAxis.title || from) && `y: ${[ir.yAxis.title && oneLine(ir.yAxis.title), from].filter(Boolean).join(', ')}`,
  ].filter(Boolean);
  if (axes.length > 0) out.push(axes.join('   '));
  if (key.length > 0 || axes.length > 0) out.push('');

  // On a numeric axis, series of different lengths sit at different places.
  const rows = new Map<string, { label: string; order: number; cells: string[] }>();
  const zero = Math.round(fraction(start, value) * BAR_CELLS);
  if (categories) categories.forEach((c, i) => rows.set(String(i), { label: truncate(oneLine(c), LABEL_CELLS), order: i, cells: [] }));
  const stackRows = new Map<number, string>();
  if (spans) {
    const parts = series.flatMap((s, k) => (s.kind === 'bar' ? [{ s, mark: marks[k] }] : []));
    for (let i = 0; i < parts[0].s.values.length; i++) stackRows.set(i, stackedTextBar(parts, spans, i, zero, value));
  }
  series.forEach((s, k) => {
    for (let i = 0; i < Math.min(slots, s.values.length); i++) {
      const v = s.values[i];
      const x = categories ? i : spread(xRange!, i, s.values.length);
      const id = categories ? String(i) : formatNumber(x, false);
      let row = rows.get(id);
      if (!row) rows.set(id, (row = { label: id, order: x, cells: [] }));
      if (spans && s.kind === 'bar') {
        // One bar for all parts, in the place of the first.
        const stack = stackRows.get(i);
        stackRows.delete(i);
        if (stack) row.cells.push(stack);
      } else if (v !== null) row.cells.push(textBar(s.kind, marks[k], zero, fraction(v, value), [formatNumber(v), oneLine(s.labels?.[i] ?? '')].filter(Boolean).join(' ')));
    }
  });

  const sorted = [...rows.values()];
  if (!categories) sorted.sort((a, b) => (a.order - b.order) * (xRange!.max < xRange!.min ? -1 : 1));
  const labelW = sorted.reduce((w, r) => Math.max(w, displayWidth(r.label)), 0);
  const grouped = spans ? series.some((s) => s.kind === 'line') : series.length > 1;
  sorted.forEach((row, i) => {
    if (grouped && i > 0) out.push('');
    const cells = row.cells.length > 0 ? row.cells : [`${' '.repeat(zero)}│`];
    cells.forEach((cell, k) => out.push(`${padRight(k === 0 ? row.label : '', labelW)}  ${cell}`.trimEnd()));
  });
  const markers = (ir.markers ?? []).filter((m) => markerPlace(ir, m) !== null).map((m) => `${oneLine(m.at)}: ${oneLine(m.label)}`);
  const missing = missingValues(ir, resolved);
  if (markers.length > 0) out.push('', `Markers: ${markers.join(', ')}`);
  if (missing) out.push('', missing);
  return out.join('\n');
}

/** All parts of one stack in a row, then `1 + 2 = 3`. Empty without values. */
function stackedTextBar(parts: { s: XYChartSeries; mark: string }[], spans: NonNullable<Resolved['spans']>, i: number, zero: number, value: Range): string {
  const cells: string[] = Array.from({ length: BAR_CELLS + 1 }, () => ' ');
  const cell = (v: number) => Math.round(Math.max(0, Math.min(1, fraction(v, value))) * BAR_CELLS);
  const numbers: string[] = [];
  const notes: string[] = [];
  let total: number | null = 0;
  let cut = false;
  parts.forEach(({ s, mark }, k) => {
    const v = s.values[i];
    numbers.push(v === null ? '?' : formatNumber(v));
    const span = spans[k][i];
    if (v === null || !span) return void (total = null);
    if (total !== null) total += v;
    if (s.labels?.[i]) notes.push(oneLine(s.labels[i]));
    const [a, b] = span.map(cell).sort((x, y) => x - y);
    for (let c = a; c <= b; c++) if (c !== zero && (cells[c] === ' ' || c > a)) cells[c] = mark;
    const at = fraction(span[1], value);
    if (at > 1 + 1e-9 || at < -1e-9) cut = true;
  });
  if (numbers.every((n) => n === '?')) return '';
  cells[zero] = '│';
  const sum = total === null ? '' : ` = ${formatNumber(total)}`;
  return `${cells.join('').trimEnd()}${cut ? '…' : ''} ${[numbers.join(' + ') + sum, ...notes].join(' ')}`;
}

function textBar(kind: 'bar' | 'line', mark: string, zero: number, at: number, label: string): string {
  const end = Math.round(Math.max(0, Math.min(1, at)) * BAR_CELLS);
  const [from, to] = [Math.min(zero, end), Math.max(zero, end)];
  // One extra cell holds the axis, between the left and the right side.
  const cells: string[] = Array.from({ length: BAR_CELLS + 1 }, () => ' ');
  for (let c = from; c <= to; c++) cells[c] = kind === 'bar' ? mark : '─';
  if (kind === 'line') cells[end] = mark;
  if (kind === 'bar' || end !== zero) cells[zero] = '│';
  // A cut-off value runs up to an arrow.
  if (at > 1 + 1e-9) cells[BAR_CELLS] = '▶';
  if (at < -1e-9) cells[0] = '◀';
  return `${cells.join('').trimEnd()} ${label}`;
}
