// XY chart (bar and line) parser.
//
//   xychart-beta [horizontal]
//     title "Sales"
//     x-axis "Month" [jan, "feb 2"]      or   x-axis Year 2000 --> 2020
//     y-axis "Revenue" 0 --> 100
//     bar "Actual" [10, 20]
//     line "Plan" [15 "low", 25]

import { decodeEntities, noWarn, quoteSource, warnUnknown, type Warn } from './parserShared';
import type { XYChartAxis, XYChartIR, XYChartSeries } from './types';

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** Largest magnitude that can be drawn without overflowing the scale. */
export const MAX_VALUE = 1e300;

function toNumber(text: string): number | null {
  if (!NUMBER.test(text)) return null;
  const n = Number(text);
  return Math.abs(n) <= MAX_VALUE ? n : null;
}

/** First index of `ch` outside double quotes, or -1. */
function indexOutside(text: string, ch: string): number {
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

function cleanText(text: string): string {
  let t = text.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1).trim();
  // "`...`" is mermaid's markdown string.
  if (t.length >= 2 && t.startsWith('`') && t.endsWith('`')) t = t.slice(1, -1);
  return decodeEntities(t).trim();
}

/** Split `name [a, b] rest`. Null without a closed bracket. */
function takeList(text: string): { name: string; items: string[]; rest: string } | null {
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

  for (let i = 0; i < lines.length; i++) {
    const comment = indexOutside(lines[i], '%%');
    let text = comment === -1 ? lines[i] : lines[i].slice(0, comment);

    // Several statements may share a line.
    while ((text = text.replace(/^[\s;]+/, ''))) {
      const m = text.match(/^(xychart(?:-beta)?|title|x-axis|y-axis|bar|line|accTitle|accDescr)(?![\w-])/i);
      if (!m) {
        warnUnknown(warn, i, text);
        break;
      }
      const word = m[1].toLowerCase();
      const body = text.slice(m[0].length);

      if (word.startsWith('xychart')) {
        const orientation = body.match(/^\s*(vertical|horizontal)\b/i);
        if (orientation) ir.horizontal = orientation[1].toLowerCase() === 'horizontal';
        text = body.slice(orientation?.[0].length ?? 0);
      } else if (word === 'title') {
        ir.title = cleanText(body.replace(/;\s*$/, '')) || undefined;
        break;
      } else if (word === 'acctitle' || word === 'accdescr') {
        if (/^\s*\{/.test(body)) while (i < lines.length - 1 && !lines[i].includes('}')) i++;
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
  return ir;
}

function readSeries(kind: 'bar' | 'line', name: string, items: string[], warn: (message: string) => void): XYChartSeries {
  const series: XYChartSeries = { kind, ...(name && { name }), values: [] };
  const labels: (string | undefined)[] = [];
  const bad: string[] = [];
  for (const item of items) {
    const quote = item.indexOf('"');
    const value = toNumber((quote === -1 ? item : item.slice(0, quote)).trim());
    if (value === null) bad.push(item);
    // An unreadable value leaves a gap, so the ones after it stay in place.
    series.values.push(value);
    labels.push(value === null || quote === -1 ? undefined : cleanText(item.slice(quote)) || undefined);
  }
  if (labels.some(Boolean)) series.labels = labels;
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
  if (!range) return;
  const [lo, hi] = [Math.min(range.min, range.max), Math.max(range.min, range.max)];
  const outside = series.values.slice(0, slots).filter((v) => v !== null && (v < lo || v > hi));
  if (outside.length > 0) {
    warn(`${outside.length === 1 ? `Value ${outside[0]} is` : `${outside.length} values are`} outside the y-axis range ${range.min} --> ${range.max} and cut off`);
  }
}
