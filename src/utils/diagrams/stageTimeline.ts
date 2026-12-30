// Stage timeline: how long each row took to reach each stage. Ours; mermaid
// has no such diagram.
//
//   stageTimeline
//     title "Time from first alert to each stage"
//     unit minutes
//     stages [Triage, "Human response", Ticket, Merge]
//     row channel-a [2, 25, 60, 480]
//     row channel-b [3, 90 "holiday", 270, null]
//
// Values count from the start, not from the stage before. The first stages
// often take minutes and the last ones days, so the scale is logarithmic.

import { displayWidth, padRight, truncate } from './ascii/textWidth';
import { focusOn, sectionKey } from './highlight';
import { estimateTextWidth, splitOnBr, wrapText } from './layout/flowchartGeometry';
import { applyLook } from './look';
import { noWarn, warnUnknown, type Warn } from './parserShared';
import { escXml, palette, svgOpen, tspans, type BuildOptions } from './svgBuilders';
import type { StageTimelineIR, StageTimelineRow } from './types';
import { formatNumber, oneLine, seriesColors, unmeasuredNote } from './xyChart';
import { cleanText, indexOutside, readValues, takeList, trimStatement } from './xyChartParser';

// ── Parser ───────────────────────────────────────────────────────────────

export function parseStageTimeline(source: string, warn: Warn = noWarn): StageTimelineIR {
  const ir: StageTimelineIR = { type: 'stagetimeline', stages: [], rows: [] };
  const rowLines: number[] = [];
  let stagesLine: number | undefined;

  source.split('\n').forEach((raw, i) => {
    const comment = indexOutside(raw, '%%');
    const text = trimStatement(comment === -1 ? raw : raw.slice(0, comment)).trimStart();
    if (!text || /^stage-?timeline$/i.test(text)) return;
    const [, word, body] = text.match(/^(title|unit|stages|row)(?![\w-])(.*)$/i) ?? [];
    const key = word?.toLowerCase();
    if (key === 'title' || key === 'unit') {
      ir[key] = cleanText(body) || undefined;
      return;
    }
    const list = key ? takeList(body) : null;
    if (!list || list.rest.trim() || (key === 'row' && !list.name) || (key === 'stages' && list.name)) return warnUnknown(warn, i, text);
    if (key === 'stages') {
      ir.stages = list.items.map(cleanText);
      stagesLine = i;
      return;
    }
    const row: StageTimelineRow = { name: list.name, ...readValues(list.items, (message) => warn(i, message)) };
    if (row.values.some((v) => v !== null && v < 0)) {
      warn(i, 'Left a gap for a time below zero: values count from the start');
      row.values = row.values.map((v) => (v !== null && v < 0 ? null : v));
    }
    ir.rows.push(row);
    rowLines.push(i);
  });

  if (stagesLine === undefined && ir.rows.length > 0) {
    warn(rowLines[0], 'There is no list of stages, so they are numbered. Name them with: stages [First, Second]');
    ir.stages = Array.from({ length: Math.max(...ir.rows.map((r) => r.values.length)) }, (_, i) => `Stage ${i + 1}`);
  }
  ir.rows.forEach(({ name, values }, k) => {
    const [has, needs] = [values.length, ir.stages.length];
    if (has !== needs) warn(rowLines[k], `"${name}" has ${has} ${has === 1 ? 'value' : 'values'} but ${needs === 1 ? 'there is 1 stage' : `there are ${needs} stages`}: ${has > needs ? 'the extra values are not drawn' : 'the last stages are left out'}`);
  });
  return ir;
}

// ── Scale ────────────────────────────────────────────────────────────────

interface Scale {
  /** Position from 0 to 1. */
  at: (v: number) => number;
  ticks: number[];
}

/** Smallest exponent used. Anything below counts as zero. */
const TINY = -290;
/** Zero has no place on a log scale, so it gets a strip of its own. */
const ZERO_STRIP = 0.06;

function logScale(rows: StageTimelineRow[]): Scale {
  let [min, max] = [Infinity, 0];
  for (const v of rows.flatMap((r) => r.values)) {
    if (v === null || v < 10 ** TINY) continue;
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (max === 0) [min, max] = [1, 10];
  const first = Math.floor(Math.log10(min) + 1e-9);
  // Up to the next 1, 2 or 5.
  const top = Math.floor(Math.log10(max) + 1e-9);
  const lead = max / 10 ** top;
  const last = top + Math.log10([1, 2, 5, 10].find((n) => lead <= n * (1 + 1e-9)) ?? 10);
  const end = last - first < 0.3 ? first + 1 : last;

  const decades = end - first;
  const every = Math.ceil(decades / 8);
  const ticks = [0];
  for (let e = first; e <= end + 1e-9; e += every) {
    for (const n of decades < 2 ? [1, 2, 5] : [1]) {
      if (e + Math.log10(n) <= end + 1e-9) ticks.push(Number((n * 10 ** e).toPrecision(12)));
    }
  }
  return {
    at: (v) => (v < 10 ** TINY ? 0 : ZERO_STRIP + (1 - ZERO_STRIP) * Math.max(0, Math.min(1, (Math.log10(v) - first) / decades))),
    ticks,
  };
}

const axisTitle = (ir: StageTimelineIR) => `${ir.unit ? `${oneLine(ir.unit)} ` : ''}from the start (log scale)`.replace(/^./, (c) => c.toUpperCase());

const isTime = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Rows with one entry per stage, whatever the IR has. */
const trimmed = (ir: StageTimelineIR) =>
  ir.rows.map((row) => ({ row, name: oneLine(row.name), values: ir.stages.map((_, i) => (isTime(row.values[i]) ? row.values[i] : null)) }));

function missingStages(ir: StageTimelineIR): string | undefined {
  return unmeasuredNote(
    ir.rows.flatMap((row) => {
      const missing = (row.unmeasured ?? []).filter((i) => i < ir.stages.length);
      const all = missing.length === ir.stages.length;
      return missing.map((i) => ({ name: oneLine(row.name), part: all ? undefined : oneLine(ir.stages[i]), note: row.labels?.[i] && oneLine(row.labels[i]) }));
    }),
  );
}

const valueText = (row: StageTimelineRow, i: number, v: number) => formatNumber(v) + (row.labels?.[i] ? ` (${oneLine(row.labels[i])})` : '');

// ── SVG ──────────────────────────────────────────────────────────────────

const PLOT_W = 640;
const LINE_H = 15;
const R = 6;

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A different shape for each stage, so that color is not needed. */
function shape(index: number, x: number, y: number, attrs: string): string {
  const polygon = (points: [number, number][]) => `<polygon points="${points.map(([a, b]) => `${r2(x + a * R)},${r2(y + b * R)}`).join(' ')}" ${attrs}/>`;
  switch (index % 6) {
    case 0:
      return `<circle cx="${r2(x)}" cy="${r2(y)}" r="${R}" ${attrs}/>`;
    case 1:
      return polygon([[0, -1.25], [1.25, 0], [0, 1.25], [-1.25, 0]]);
    case 2:
      return polygon([[-0.95, -0.95], [0.95, -0.95], [0.95, 0.95], [-0.95, 0.95]]);
    case 3:
      return polygon([[0, -1.2], [1.2, 0.95], [-1.2, 0.95]]);
    case 4:
      return polygon([[-1.2, -0.95], [1.2, -0.95], [0, 1.2]]);
    default:
      return polygon([[-0.6, -1.05], [0.6, -1.05], [1.2, 0], [0.6, 1.05], [-0.6, 1.05], [-1.2, 0]]);
  }
}

export function buildStageTimelineSvg(ir: StageTimelineIR, options: BuildOptions = {}): string {
  const { common, brand } = palette(options);
  const padding = options.padding ?? 24;
  const colors = seriesColors(options);
  const scale = logScale(ir.rows);
  const focus = focusOn(ir, options);
  const X = (v: number) => scale.at(v) * PLOT_W;

  const box = { x0: 0, y0: 0, x1: PLOT_W, y1: 0 };
  const cover = (x0: number, y0: number, x1: number, y1: number) => {
    box.x0 = Math.min(box.x0, x0);
    box.y0 = Math.min(box.y0, y0);
    box.x1 = Math.max(box.x1, x1);
    box.y1 = Math.max(box.y1, y1);
  };
  const muted = `fill="${common.subtle}"`;
  const ink = `font-weight="500" fill="${common.text}"`;
  const text = (lines: string[], x: number, y: number, anchor: 'start' | 'middle' | 'end', size: number, attrs: string) => {
    const w = lines.reduce((max, l) => Math.max(max, estimateTextWidth(l, size)), 0);
    const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
    cover(left, y - size, left + w, y + (lines.length - 1) * LINE_H + 4);
    return `<text x="${r2(x)}" y="${r2(y)}" text-anchor="${anchor}" font-size="${size}" ${attrs}>${lines.length === 1 ? escXml(lines[0]) : tspans(lines, r2(x), LINE_H)}</text>`;
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, width = 1) =>
    `<line x1="${r2(x1)}" y1="${r2(y1)}" x2="${r2(x2)}" y2="${r2(y2)}" stroke="${color}" stroke-width="${width}"/>`;
  const mark = (stage: number, x: number, y: number) => {
    const color = colors[stage % colors.length];
    const outline = options.look === 'technical' ? common.subtle : options.look === 'sketch' ? color : common.canvasBg;
    return shape(stage, x, y, `fill="${color}" stroke="${outline}" stroke-width="1.5"`);
  };

  // ── Rows, from the top down
  const rows: string[] = [];
  const backs: string[] = [];
  let y = 0;
  for (const { row, name, values } of trimmed(ir)) {
    const points = values
      .flatMap((v, stage) => (v === null ? [] : [{ v, stage, x: X(v), label: valueText(row, stage, v), drop: 0, tier: 0 }]))
      .sort((a, b) => a.v - b.v || a.stage - b.stage);
    // Marks too close to the one before hang below the track, each with its
    // label beside it.
    const used: number[] = [];
    for (const p of points) {
      while (p.x - R < (used[p.drop] ?? -Infinity)) p.drop++;
      used[p.drop] = p.x + R / 2 + (p.drop > 0 ? R + estimateTextWidth(p.label, 11) + 4 : 0);
    }
    // Other labels go to the closest free line: above, below, one further up, ...
    const taken: [number, number][][] = [];
    for (const p of points) {
      if (p.drop > 0) continue;
      const half = estimateTextWidth(p.label, 11) / 2 + 3;
      while (taken[p.tier]?.some(([a, b]) => p.x - half < b && p.x + half > a)) p.tier++;
      (taken[p.tier] ??= []).push([p.x - half, p.x + half]);
    }
    const nameLines = wrapText(name, 28);
    const hang = Math.max(0, ...points.map((p) => p.drop)) * (R * 2 + 1);
    const [above, below] = [Math.ceil(taken.length / 2), Math.floor(taken.length / 2)];
    const half = (nameLines.length * LINE_H) / 2;
    const track = y + Math.max(half, R + 4 + above * LINE_H) + 8;
    y = track + Math.max(half, R + 4 + hang + below * LINE_H) + 8;

    const end = Math.max(0, ...points.map((p) => p.x));
    rows.push(
      focus.show(
        text(nameLines, -12, track + 4 - ((nameLines.length - 1) * LINE_H) / 2, 'end', 12, ink) +
          (points.length > 0 ? line(0, track, end, track, brand?.border ?? common.border, 3) : ''),
        row,
      ),
    );
    // Later stages first, so that earlier ones stay on top.
    for (const p of [...points].reverse()) {
      const tier = Math.floor(p.tier / 2);
      const hung = p.drop * (R * 2 + 1);
      const at = hung > 0 ? track + hung + 4 : p.tier % 2 === 0 ? track - R - 5 - tier * LINE_H : track + R + 14 + hang + tier * LINE_H;
      const label = hung > 0 ? text([p.label], p.x + R + 5, at, 'start', 11, ink) : text([p.label], p.x, at, 'middle', 11, ink);
      const w = estimateTextWidth(p.label, 11) + 4;
      // Keeps grid lines from running through the number.
      const back = `<rect x="${r2(hung > 0 ? p.x + R + 3 : p.x - w / 2)}" y="${r2(at - 10)}" width="${r2(w)}" height="13" fill="${common.canvasBg}"/>`;
      const tip = `<title>${escXml(`${name}, ${oneLine(ir.stages[p.stage])}: ${p.label}${ir.unit ? ` ${oneLine(ir.unit)}` : ''}`)}</title>`;
      backs.push(back);
      rows.push(focus.show(`<g>${tip}${mark(p.stage, p.x, track + hung)}</g>${label}`, row, sectionKey(ir.stages[p.stage])));
    }
  }
  const height = Math.max(y, 40);
  cover(0, -6, PLOT_W, height);

  // ── Axis, behind the rows
  const parts: string[] = [];
  let free = -Infinity;
  for (const t of scale.ticks) {
    const x = X(t);
    parts.push(line(x, 0, x, height, t === 0 ? common.subtle : (brand?.grid ?? common.border)));
    const label = formatNumber(t);
    const half = estimateTextWidth(label, 12) / 2;
    if (x - half < free) continue;
    free = x + half + 6;
    parts.push(text([label], x, height + 20, 'middle', 12, muted));
  }
  parts.push(...backs, ...rows, text([axisTitle(ir)], PLOT_W / 2, height + 42, 'middle', 13, ink));
  const missing = missingStages(ir);
  if (missing) parts.push(text(wrapText(missing, Math.floor(PLOT_W / 6.5)), 0, box.y1 + 20, 'start', 11, muted));

  // ── Legend and title
  const anyStage = ir.stages.some((s) => focus.keeps(sectionKey(s)));
  const legend: { x: number; stage: number }[][] = [];
  let used = Infinity;
  ir.stages.forEach((s, stage) => {
    const w = 20 + estimateTextWidth(oneLine(s), 12) + 18;
    if (used + w > PLOT_W) {
      legend.push([]);
      used = 0;
    }
    legend[legend.length - 1].push({ x: used, stage });
    used += w;
  });
  const top = box.y0 - 16;
  legend.reverse().forEach((entries, k) => {
    for (const { x, stage } of entries) {
      const entry = mark(stage, x + 8, top - k * 20 - 4) + text([oneLine(ir.stages[stage])], x + 20, top - k * 20, 'start', 12, muted);
      parts.push(anyStage ? focus.show(entry, sectionKey(ir.stages[stage])) : entry);
    }
  });
  if (ir.title) {
    const lines = splitOnBr(ir.title);
    parts.push(text(lines, PLOT_W / 2, box.y0 - 14 - (lines.length - 1) * LINE_H, 'middle', 16, `font-weight="600" fill="${common.text}"`));
  }

  const x0 = Math.floor(box.x0 - padding);
  const y0 = Math.floor(box.y0 - padding);
  const open = svgOpen(x0, y0, Math.ceil(box.x1 + padding) - x0, Math.ceil(box.y1 + padding) - y0, common.canvasBg, ir.title ? oneLine(ir.title) : 'Stage timeline');
  return applyLook(`${open}${parts.join('')}</svg>`, options.look);
}

// ── Text ─────────────────────────────────────────────────────────────────

const CELLS = 40;
const MARKS = ['●', '◆', '■', '▲', '▼', '○', '◇', '□', '△', '▽'];

export function buildStageTimelineAscii(ir: StageTimelineIR): string {
  const out: string[] = [];
  if (ir.title) out.push(oneLine(ir.title), '═'.repeat(Math.max(4, displayWidth(oneLine(ir.title)))), '');
  const markOf = (stage: number) => MARKS[stage % MARKS.length];
  out.push(ir.stages.map((s, i) => `${markOf(i)} ${oneLine(s)}`).join('   '), axisTitle(ir), '');

  const scale = logScale(ir.rows);
  const rows = trimmed(ir);
  const nameW = rows.reduce((w, r) => Math.max(w, displayWidth(truncate(r.name, 30))), 0);
  for (const { row, name, values } of rows) {
    const cells: string[] = Array.from({ length: CELLS + 1 }, () => ' ');
    const at = values.map((v) => (v === null ? -1 : Math.max(1, Math.round(scale.at(v) * CELLS))));
    for (let c = 0; c <= Math.max(...at, 0); c++) cells[c] = '─';
    cells[0] = '├';
    // Where marks share a cell, the earlier stage shows; the numbers tell all.
    for (let i = at.length - 1; i >= 0; i--) if (at[i] !== -1) cells[at[i]] = markOf(i);
    const numbers = values.map((v, i) => `${markOf(i)} ${v === null ? '?' : valueText(row, i, v)}`).join('  ');
    out.push(`${padRight(truncate(name, 30), nameW)}  ${cells.join('')}  ${numbers}`);
  }
  const missing = missingStages(ir);
  if (missing) out.push('', missing);
  return out.join('\n');
}
