// XY chart (bar and line) parser.
//
//   xychart-beta [horizontal] [stacked]
//     title "Sales"
//     x-axis "Month" [jan, "feb 2"]      or   x-axis Year 2000 --> 2020
//     y-axis "Revenue" 0 --> 100
//     bar "Actual" [10, 20]
//     line "Plan" [15 "low", null]
//     marker "feb 2" "Release 1.2"
//
// `stacked`, `marker` and `null` for a value that was not measured are ours;
// mermaid has none of them.

import { decodeEntities, noWarn, quoteSource, warnUnknown, type Warn } from './parserShared';
import type { XYChartAxis, XYChartIR, XYChartMarker, XYChartSeries } from './types';

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** Largest magnitude that can be drawn without overflowing the scale. */
export const MAX_VALUE = 1e300;

export function toNumber(text: string): number | null {
  if (!NUMBER.test(text)) return null;
  const n = Number(text);
  return Math.abs(n) <= MAX_VALUE ? n : null;
}

/** First index of `ch` outside double quotes, or -1. */
export function indexOutside(text: string, ch: string): number {
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text.startsWith(ch, i)) return i;
  }
  return -1;
}

function splitList(text: string): string[] {
  const items: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (i === text.length || (text[i] === ',' && !quoted)) {
      items.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  // A trailing comma is not a value.
  if (items[items.length - 1] === '') items.pop();
  return items;
}

export function cleanText(text: string): string {
  let t = text.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1).trim();
  // "`...`" is mermaid's markdown string.
  if (t.length >= 2 && t.startsWith('`') && t.endsWith('`')) t = t.slice(1, -1);
  return decodeEntities(t).trim();
}

/** Split `name [a, b] rest`. Null without a closed bracket. */
export function takeList(text: string): { name: string; items: string[]; rest: string } | null {
  const open = indexOutside(text, '[');
  if (open === -1) return null;
  const length = indexOutside(text.slice(open + 1), ']');
  if (length === -1) return null;
  const close = open + 1 + length;
  return { name: cleanText(text.slice(0, open)), items: splitList(text.slice(open + 1, close)), rest: text.slice(close + 1) };
}

/** Read `title`, `title min --> max` or `min --> max`. */
function readRange(text: string): XYChartAxis | null {
  const arrow = indexOutside(text, '-->');
  if (arrow === -1) return { title: cleanText(text) || undefined };
  const before = text.slice(0, arrow).trimEnd();
  const split = Math.max(before.lastIndexOf(' '), before.lastIndexOf('\t'), before.lastIndexOf('"')) + 1;
  const min = toNumber(before.slice(split));
  const max = toNumber(text.slice(arrow + 3).trim());
  if (min === null || max === null) return null;
  return { title: cleanText(before.slice(0, split)) || undefined, range: { min, max } };
}

export function parseXYChart(source: string, warn: Warn = noWarn): XYChartIR {
  const lines = source.split('\n');
  const ir: XYChartIR = { type: 'xychart', xAxis: {}, yAxis: {}, series: [] };
  const seriesLines: number[] = [];
  const markerLines: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const comment = indexOutside(lines[i], '%%');
    let text = comment === -1 ? lines[i] : lines[i].slice(0, comment);

    // Several statements may share a line.
    while ((text = text.replace(/^[\s;]+/, ''))) {
      const m = text.match(/^(xychart(?:-beta)?|title|x-axis|y-axis|bar|line|marker|accTitle|accDescr)(?![\w-])/i);
      if (!m) {
        warnUnknown(warn, i, text);
        break;
      }
      const word = m[1].toLowerCase();
      const body = text.slice(m[0].length);

      if (word.startsWith('xychart')) {
        text = body;
        for (let option; (option = text.match(/^\s*(vertical|horizontal|stacked)\b/i)); text = text.slice(option[0].length)) {
          const name = option[1].toLowerCase();
          if (name === 'stacked') ir.stacked = true;
          else ir.horizontal = name === 'horizontal';
        }
      } else if (word === 'title') {
        ir.title = cleanText(body.replace(/;\s*$/, '')) || undefined;
        break;
      } else if (word === 'acctitle' || word === 'accdescr') {
        if (/^\s*\{/.test(body)) while (i < lines.length - 1 && !lines[i].includes('}')) i++;
        break;
      } else if (word === 'marker') {
        const marker = readMarker(trimStatement(body));
        if (!marker) {
          warn(i, `A marker needs a place on the x-axis and a label, such as: marker "Feb" "Release 1.2". Skipped: ${quoteSource(text)}`);
          break;
        }
        (ir.markers ??= []).push(marker);
        markerLines.push(i);
        break;
      } else if (word === 'bar' || word === 'line') {
        const list = takeList(body);
        if (!list) {
          warnUnknown(warn, i, text);
          break;
        }
        ir.series.push(readSeries(word, list.name, list.items, (message) => warn(i, message)));
        seriesLines.push(i);
        text = list.rest;
      } else {
        const list = word === 'x-axis' ? takeList(body) : null;
        const axis = list ? { title: list.name || undefined, categories: list.items.map(cleanText) } : readRange(body.replace(/;\s*$/, ''));
        if (!axis || (!list && indexOutside(body, '[') !== -1)) {
          warnUnknown(warn, i, text);
          break;
        }
        // A later line may add a title or data to an earlier one.
        const target: XYChartAxis = word === 'x-axis' ? ir.xAxis : ir.yAxis;
        if (axis.title) target.title = axis.title;
        if (axis.range || axis.categories) {
          target.range = axis.range;
          target.categories = axis.categories;
        }
        if (!list) break;
        text = list.rest;
      }
    }
  }

  ir.series.forEach((s, k) => checkSeries(ir, s, (message) => warn(seriesLines[k], message)));
  if (ir.stacked) checkStacks(ir, (message) => warn(seriesLines[ir.series.findIndex((s) => s.kind === 'bar')], message));
  ir.markers?.forEach((m, k) => {
    if (markerPlace(ir, m) === null) warn(markerLines[k], `Marker "${m.label}" is not drawn: there is no "${m.at}" on the x-axis`);
  });
  return ir;
}

function readMarker(text: string): XYChartMarker | null {
  // Split by hand: a pattern for this gets very slow on long runs of spaces.
  const all = text.trim();
  let split: number;
  if (all.length > 1 && all.endsWith('"')) split = all.lastIndexOf('"', all.length - 2);
  else split = all.startsWith('"') ? all.indexOf('"', 1) + 1 : all.search(/\s/);
  if (split < 1 || !/\s/.test(all[split - 1] + (all[split] ?? ''))) return null;
  const [at, label] = [cleanText(all.slice(0, split)), cleanText(all.slice(split))];
  return at && label && !`${at}${label}`.includes('"') ? { at, label } : null;
}

/** Without spaces and semicolons at the end. */
export function trimStatement(text: string): string {
  let end = text.length;
  while (end > 0 && /[\s;]/.test(text[end - 1])) end--;
  return text.slice(0, end);
}

/** Where a marker goes: the index of its category, or its number on an axis
 *  with a range. Null when the axis has no such place. */
export function markerPlace(ir: XYChartIR, { at }: XYChartMarker): number | null {
  const { categories, range } = ir.xAxis;
  if (categories) {
    const i = categories.findIndex((c) => c.trim().toLowerCase() === at.trim().toLowerCase());
    return i === -1 ? null : i;
  }
  const n = toNumber(at);
  if (n === null) return null;
  if (range) return n >= Math.min(range.min, range.max) && n <= Math.max(range.min, range.max) ? n : null;
  // Without an x-axis, values are counted from 1.
  return Number.isInteger(n) && n >= 1 && ir.series.some((s) => s.values.length >= n) ? n - 1 : null;
}

function readSeries(kind: 'bar' | 'line', name: string, items: string[], warn: (message: string) => void): XYChartSeries {
  return { kind, ...(name && { name }), ...readValues(items, warn) };
}

/** Numbers with an optional label each: `5, 7 "low", null`. */
export function readValues(items: string[], warn: (message: string) => void): Pick<XYChartSeries, 'values' | 'labels' | 'unmeasured'> {
  const series: Pick<XYChartSeries, 'values' | 'labels' | 'unmeasured'> = { values: [] };
  const unmeasured: number[] = [];
  const labels: (string | undefined)[] = [];
  const bad: string[] = [];
  for (const item of items) {
    const quote = item.indexOf('"');
    const text = (quote === -1 ? item : item.slice(0, quote)).trim();
    const value = toNumber(text);
    const known = value !== null || text.toLowerCase() === 'null';
    if (!known) bad.push(item);
    else if (value === null) unmeasured.push(series.values.length);
    // An unreadable value leaves a gap, so the ones after it stay in place.
    series.values.push(value);
    labels.push(!known || quote === -1 ? undefined : cleanText(item.slice(quote)) || undefined);
  }
  if (labels.some(Boolean)) series.labels = labels;
  if (unmeasured.length > 0) series.unmeasured = unmeasured;
  if (bad.length > 0) warn(`Left a gap for ${bad.length === 1 ? 'a value' : `${bad.length} values`} that can't be drawn as a number: ${quoteSource(bad[0])}`);
  return series;
}

/** Report values that the axes leave no room for. */
function checkSeries(ir: XYChartIR, series: XYChartSeries, warn: (message: string) => void): void {
  const slots = ir.xAxis.categories?.length;
  if (slots !== undefined && series.values.length > slots) {
    warn(`There are ${series.values.length} values but ${slots} x-axis categories: the extra values are not drawn`);
  }
  const range = ir.yAxis.range;
  if (!range || (ir.stacked && series.kind === 'bar')) return;
  const [lo, hi] = [Math.min(range.min, range.max), Math.max(range.min, range.max)];
  const outside = series.values.slice(0, slots).filter((v) => v !== null && (v < lo || v > hi));
  if (outside.length > 0) {
    warn(`${outside.length === 1 ? `Value ${outside[0]} is` : `${outside.length} values are`} outside the y-axis range ${range.min} --> ${range.max} and cut off`);
  }
}

/** Where each bar starts and ends when stacked. Values below zero pile up on
 *  the other side of it. */
export function stackSpans(bars: XYChartSeries[]): ([from: number, to: number] | null)[][] {
  const [above, below]: number[][] = [[], []];
  return bars.map((s) =>
    s.values.map((v, i) => {
      if (v === null) return null;
      const side = v < 0 ? below : above;
      const from = side[i] ?? 0;
      return [from, (side[i] = from + v)];
    }),
  );
}

/** Report stacks that are taller than the y-axis. */
function checkStacks(ir: XYChartIR, warn: (message: string) => void): void {
  const range = ir.yAxis.range;
  if (!range) return;
  const [lo, hi] = [Math.min(range.min, range.max), Math.max(range.min, range.max)];
  const slots = ir.xAxis.categories?.length;
  const cut = new Set<number>();
  for (const spans of stackSpans(ir.series.filter((s) => s.kind === 'bar'))) {
    spans.slice(0, slots).forEach((span, i) => span && (span[1] < lo || span[1] > hi) && cut.add(i));
  }
  if (cut.size > 0) warn(`${cut.size === 1 ? 'A stack is' : `${cut.size} stacks are`} outside the y-axis range ${range.min} --> ${range.max} and cut off`);
}
