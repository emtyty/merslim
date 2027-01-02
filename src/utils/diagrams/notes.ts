// Notes: small boxes of text next to what they are about. Sequence diagrams
// have syntax for them; others take them from `notes:` in the config.

import { emphasize, findLabel, type Focus } from './highlight';
import { estimateTextWidth, wrapText, type BBox } from './layout/flowchartGeometry';
import type { NovaRoles } from './nova';
import type { Brand } from './presentation';
import type { DiagramIR, FlowchartIR, GitGraphIR, NoteIR, XYChartIR } from './types';

export const NOTE_FONT = 11;
export const NOTE_LINE_H = 14;
/** Space left and right of the text, together. */
export const NOTE_PAD = 24;
/** Between a note and what it is about, and between two notes. */
export const NOTE_GAP = 8;

/** Notes that start with `error:` are drawn in red. */
export const isError = (text: string) => /^\s*error\s*:/i.test(text);

export interface NoteColors {
  fill: string;
  border: string;
  text: string;
  width: number;
}

export function noteColors(text: string, dark: boolean, { brand, nova }: { brand?: Brand; nova?: NovaRoles }): NoteColors {
  if (isError(text)) {
    return {
      fill: brand?.danger.fill ?? nova?.danger.fill ?? (dark ? '#450a0a' : '#fee2e2'),
      border: brand?.danger.fill ?? nova?.danger.text ?? (dark ? '#f87171' : '#dc2626'),
      text: brand?.danger.text ?? nova?.danger.text ?? (dark ? '#fecaca' : '#7f1d1d'),
      width: 2.5,
    };
  }
  return {
    fill: brand?.softHighlight.fill ?? nova?.toolbar ?? (dark ? '#451a03' : '#fef3c7'),
    border: brand?.softHighlight.fill ?? nova?.line ?? (dark ? '#92400e' : '#fcd34d'),
    text: brand?.softHighlight.text ?? nova?.fgSecondary ?? (dark ? '#fde68a' : '#78350f'),
    width: 1,
  };
}

/** A note as it will be drawn, from its own top left. */
export interface NoteBox extends BBox {
  text: string;
  lines: string[];
}

/** Notes below each other, and the size they take together. */
export function stackNotes(texts: string[], maxChars: number): { notes: NoteBox[]; width: number; height: number } {
  const notes: NoteBox[] = [];
  let y = 0;
  for (const text of texts) {
    const lines = wrapText(text, maxChars);
    const width = Math.max(60, Math.ceil(Math.max(...lines.map((l) => estimateTextWidth(l, NOTE_FONT)))) + NOTE_PAD);
    const height = lines.length * NOTE_LINE_H + 14;
    notes.push({ text, lines, x: 0, y, width, height });
    y += height + NOTE_GAP;
  }
  return { notes, width: Math.max(0, ...notes.map((n) => n.width)), height: Math.max(0, y - NOTE_GAP) };
}

/** Fades with what it is about, except for errors: those are there to be seen. */
export const showNote = (focus: Focus, markup: string, text: string, ...keys: unknown[]) =>
  emphasize(markup, isError(text) || focus.keeps(...keys) ? undefined : 'faded');

// ── What a note can be about ─────────────────────────────────────────────

/** Diagrams that draw `notes`. */
export type NotedIR = FlowchartIR | XYChartIR | GitGraphIR;
export const takesNotes = (ir: DiagramIR): ir is NotedIR => ir.type === 'flowchart' || ir.type === 'xychart' || ir.type === 'gitgraph';

/** Positions of what `name` means, by label first and else by the other name. */
export function findTarget(items: [label: string, other?: string][], name: string): number[] {
  const byLabel = findLabel(items.map((i) => i[0]), name);
  return byLabel.length > 0 ? byLabel : findLabel(items.map((i) => i[1] ?? ''), name);
}

/** The texts of the notes for each of `items`, by position. */
export function notesByItem(notes: NoteIR[] | undefined, items: [label: string, other?: string][]): Map<number, string[]> {
  const found = new Map<number, string[]>();
  for (const { target, text } of notes ?? []) {
    for (const i of findTarget(items, target)) found.set(i, [...(found.get(i) ?? []), text]);
  }
  return found;
}

// ── Flowchart ────────────────────────────────────────────────────────────

const FLOW_CHARS = 30;

/** The notes of every node, placed where no edge leaves it: below in a chart
 *  that runs sideways, else to the right. Relative to the node. */
export function flowchartNotes(ir: FlowchartIR, sizes: Map<string, { width: number; height: number }>): Map<string, NoteBox[]> {
  const placed = new Map<string, NoteBox[]>();
  const sideways = ir.direction === 'LR' || ir.direction === 'RL';
  for (const [i, texts] of notesByItem(ir.notes, ir.nodes.map((n) => [n.label, n.id]))) {
    const size = sizes.get(ir.nodes[i].id);
    if (!size) continue;
    const { notes, height } = stackNotes(texts, ir.noteWidth ?? FLOW_CHARS);
    placed.set(
      ir.nodes[i].id,
      notes.map((n) =>
        sideways
          ? { ...n, x: (size.width - n.width) / 2, y: size.height + NOTE_GAP + n.y }
          : { ...n, x: size.width + NOTE_GAP, y: (size.height - height) / 2 + n.y },
      ),
    );
  }
  return placed;
}

/** `boxes`, grown to include the notes next to them. */
export function boxesWithNotes(boxes: Map<string, BBox>, notes: Map<string, NoteBox[]>): Map<string, BBox> {
  if (notes.size === 0) return boxes;
  return new Map(
    [...boxes].map(([id, b]) => {
      const own = notes.get(id) ?? [];
      const x = Math.min(b.x, ...own.map((n) => b.x + n.x));
      const y = Math.min(b.y, ...own.map((n) => b.y + n.y));
      const right = Math.max(b.x + b.width, ...own.map((n) => b.x + n.x + n.width));
      const bottom = Math.max(b.y + b.height, ...own.map((n) => b.y + n.y + n.height));
      return [id, { x, y, width: right - x, height: bottom - y }];
    }),
  );
}

// ── Next to a point of a chart ───────────────────────────────────────────

/** Where a box covers the least of what is `taken`, near `at` and within
 *  `room`. */
export function placeNear(at: { x: number; y: number }, size: { width: number; height: number }, taken: BBox[], room: BBox): { x: number; y: number } {
  const overlap = (a: BBox, b: BBox) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const within = (v: number, from: number, to: number) => Math.max(from, Math.min(v, Math.max(from, to)));
  let best = { x: 0, y: 0 };
  let least = Infinity;
  for (let away = 16; away <= 400; away += 12) {
    // Even free spots further out cost more than what was found.
    if (away * 4 >= least) break;
    for (const [dx, dy] of [[0, -1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [1, 1], [-1, 1]]) {
      const x = within(at.x + dx * (away + size.width / 2) - size.width / 2, room.x, room.x + room.width - size.width);
      const y = within(at.y + dy * (away + size.height / 2) - size.height / 2, room.y, room.y + room.height - size.height);
      const box = { x, y, ...size };
      // Never on the point itself.
      if (overlap(box, { x: at.x - 8, y: at.y - 8, width: 16, height: 16 }) > 0) continue;
      const cost = away * 4 + taken.reduce((sum, t) => sum + overlap(box, t), 0);
      if (cost < least) [best, least] = [{ x, y }, cost];
    }
  }
  return best;
}
