// 2D character grid with junction-aware line drawing.
//
// Used by the ASCII renderers as a paint surface: builders compute integer
// (col,row) coordinates from an IR, then call `drawBox`, `drawHLine`,
// `drawVLine`, `drawText`, etc. When two lines cross, the canvas picks the
// right Unicode box-drawing junction (┼ ├ ┤ ┬ ┴) automatically.
//
// All coordinates are in character cells. The canvas grows on demand —
// writing to (col=20, row=5) on an initially-empty canvas allocates the
// required rows/columns and pads with spaces.

import { glyphs } from './textWidth';

const SPACE = ' ';

// Box-drawing character classification. Each glyph reports which of its four
// edges (left/right/up/down) is occupied; the junction merger ORs the masks
// of two overlapping glyphs and looks up the result.
export const LEFT = 1;
export const RIGHT = 2;
export const UP = 4;
export const DOWN = 8;

const GLYPH_EDGES: Record<string, number> = {
  '─': LEFT | RIGHT,
  '│': UP | DOWN,
  '┌': RIGHT | DOWN,
  '┐': LEFT | DOWN,
  '└': RIGHT | UP,
  '┘': LEFT | UP,
  '├': RIGHT | UP | DOWN,
  '┤': LEFT | UP | DOWN,
  '┬': LEFT | RIGHT | DOWN,
  '┴': LEFT | RIGHT | UP,
  '┼': LEFT | RIGHT | UP | DOWN,
};

// Reverse lookup: edge mask → glyph.
const EDGES_TO_GLYPH: Record<number, string> = {};
for (const [glyph, mask] of Object.entries(GLYPH_EDGES)) {
  EDGES_TO_GLYPH[mask] = glyph;
}
// Dashed lines join like solid ones, but are never the result of a join.
GLYPH_EDGES['╌'] = LEFT | RIGHT;
GLYPH_EDGES['╎'] = UP | DOWN;

/** The glyph that connects the given edges. */
export function glyphFor(mask: number, dashed = false): string {
  if (dashed && mask === (LEFT | RIGHT)) return '╌';
  if (dashed && mask === (UP | DOWN)) return '╎';
  return EDGES_TO_GLYPH[mask] ?? SPACE;
}

/** Merge a glyph into an existing cell, picking the right junction char.
 *  Returns the new glyph; falls back to the incoming glyph if either side
 *  isn't a known box-drawing char. */
function mergeGlyph(existing: string, incoming: string): string {
  const a = GLYPH_EDGES[existing];
  const b = GLYPH_EDGES[incoming];
  if (a === undefined || b === undefined) return incoming;
  const merged = a | b;
  if (merged === b) return incoming;
  if (merged === a) return existing;
  return EDGES_TO_GLYPH[merged] ?? incoming;
}

export class AsciiCanvas {
  private rows: string[][] = [];

  /** Current width (max cols across all rows). */
  get width(): number {
    let max = 0;
    for (const r of this.rows) if (r.length > max) max = r.length;
    return max;
  }

  /** Current height (number of rows). */
  get height(): number {
    return this.rows.length;
  }

  /** The character at (col,row); empty for the second half of a wide one. */
  at(col: number, row: number): string {
    return this.rows[row]?.[col] ?? SPACE;
  }

  /** Replace a cell. Overwriting half of a wide character blanks the rest. */
  private set(col: number, row: number, glyph: string): void {
    this.ensure(col, row);
    const r = this.rows[row];
    if (r[col] === '' && col > 0) r[col - 1] = SPACE;
    if (r[col + 1] === '') r[col + 1] = SPACE;
    r[col] = glyph;
  }

  private ensure(col: number, row: number): void {
    while (this.rows.length <= row) this.rows.push([]);
    const r = this.rows[row];
    while (r.length <= col) r.push(SPACE);
  }

  /** Write a single character at (col,row). Negative coords are clamped to 0.
   *  When `merge` is true and both glyphs are known box-drawing chars, the
   *  junction char that connects them is chosen automatically. */
  put(col: number, row: number, ch: string, merge = false): void {
    if (ch.length === 0) return;
    const c = Math.max(0, Math.round(col));
    const r = Math.max(0, Math.round(row));
    this.ensure(c, r);
    const cur = this.rows[r][c];
    this.set(c, r, merge ? mergeGlyph(cur, ch) : ch);
  }

  /** Write a string starting at (col,row). Does not wrap. */
  drawText(col: number, row: number, text: string): void {
    const c0 = Math.max(0, Math.round(col));
    const r = Math.max(0, Math.round(row));
    let c = c0;
    for (const { glyph, width } of glyphs(text)) {
      if (width === 0) {
        if (c > c0) this.rows[r][this.rows[r][c - 1] === '' ? c - 2 : c - 1] += glyph;
        continue;
      }
      this.set(c, r, glyph);
      if (width === 2) {
        this.set(c + 1, r, SPACE);
        this.rows[r][c + 1] = '';
      }
      c += width;
    }
  }

  /** Draw a horizontal line from (col1,row) to (col2,row), inclusive. */
  drawHLine(col1: number, col2: number, row: number, ch = '─'): void {
    const [a, b] = col1 <= col2 ? [col1, col2] : [col2, col1];
    for (let c = a; c <= b; c++) this.put(c, row, ch, true);
  }

  /** Draw a vertical line from (col,row1) to (col,row2), inclusive. */
  drawVLine(col: number, row1: number, row2: number, ch = '│'): void {
    const [a, b] = row1 <= row2 ? [row1, row2] : [row2, row1];
    for (let r = a; r <= b; r++) this.put(col, r, ch, true);
  }

  /** Draw a rectangle outline. Interior is NOT cleared — pass `clear: true`
   *  to fill the inside with spaces (useful when boxes might overlap with
   *  earlier-drawn content). */
  drawBox(
    col: number,
    row: number,
    width: number,
    height: number,
    options: { clear?: boolean } = {}
  ): void {
    if (width < 2 || height < 2) return;
    const x2 = col + width - 1;
    const y2 = row + height - 1;
    if (options.clear) {
      for (let r = row + 1; r < y2; r++) {
        for (let c = col + 1; c < x2; c++) this.put(c, r, SPACE);
      }
    }
    this.put(col, row, '┌');
    this.put(x2, row, '┐');
    this.put(col, y2, '└');
    this.put(x2, y2, '┘');
    if (width > 2) {
      this.drawHLine(col + 1, x2 - 1, row, '─');
      this.drawHLine(col + 1, x2 - 1, y2, '─');
    }
    if (height > 2) {
      this.drawVLine(col, row + 1, y2 - 1, '│');
      this.drawVLine(x2, row + 1, y2 - 1, '│');
    }
  }

  /** Draw a horizontal separator inside an existing box at the given row.
   *  Uses `├` and `┤` for the endpoints so the box outline stays connected. */
  drawBoxSeparator(col: number, row: number, width: number): void {
    if (width < 2) return;
    const x2 = col + width - 1;
    this.drawHLine(col + 1, x2 - 1, row, '─');
    this.put(col, row, '├', true);
    this.put(x2, row, '┤', true);
  }

  /** Serialize the canvas to a single string, right-trimming each row to
   *  avoid trailing whitespace. */
  toString(): string {
    const w = this.width;
    return this.rows
      .map((row) => {
        // pad short rows to width so layout is rectangular when consumers
        // care about column alignment, but trim trailing spaces to keep
        // output clean for diffs / clipboards.
        const padded = row.length < w ? row.concat(Array(w - row.length).fill(SPACE)) : row;
        return padded.join('').replace(/\s+$/, '');
      })
      .join('\n');
  }
}
