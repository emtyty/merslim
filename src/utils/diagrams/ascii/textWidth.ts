// How many terminal columns text takes up. Chinese, Japanese and Korean
// characters and most emoji take two; combining marks take none.

const WIDE =
  /^[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|^\p{Emoji_Presentation}|\ufe0f/u;
const ZERO = /^[\p{Mn}\p{Me}\p{Cf}]+$/u;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Split into what a reader sees as single characters, with their widths. */
export function* glyphs(text: string): Generator<{ glyph: string; width: 0 | 1 | 2 }> {
  for (const { segment } of segmenter.segment(text)) {
    yield { glyph: segment, width: ZERO.test(segment) ? 0 : WIDE.test(segment) ? 2 : 1 };
  }
}

export function displayWidth(text: string): number {
  if (/^[\x20-\x7e]*$/.test(text)) return text.length;
  let total = 0;
  for (const { width } of glyphs(text)) total += width;
  return total;
}

/** Cut text to at most `max` columns, ending in `…` when something is lost. */
export function truncate(text: string, max: number): string {
  if (displayWidth(text) <= max) return text;
  if (max < 1) return '';
  let out = '';
  let used = 0;
  for (const { glyph, width } of glyphs(text)) {
    if (used + width > max - 1) break;
    out += glyph;
    used += width;
  }
  return `${out}…`;
}

/** Widest text put on one line inside a box. */
export const MAX_TEXT_WIDTH = 200;

export function padRight(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}
