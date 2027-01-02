// Pointing at one wrong step: messages to highlight, error notes, note width.

import { describe, expect, it } from 'vitest';
import { highlightLabels, renderDiagram } from '../src/utils/diagrams/convenience';
import { DIAGRAM_LOOKS, contrast, parseColor } from '../src/utils/diagrams/look';
import { parseToIR } from '../src/utils/diagrams/parser';
import type { SvgOptions } from '../src/utils/diagrams/convenience';

const BODY = `sequenceDiagram
  participant C as Caller
  participant L as Lookup
  participant S as Store
  C->>L: Find(190)
  L->>S: Match(49) (190)
  S-->>L: row
  L->>S: Match(50) (190)
  S-->>L: row
  Note over L: busy
  Note over S: error: lookup.ts:42 compares the index`;

async function draw(source: string, options: SvgOptions = {}) {
  const r = await renderDiagram(source, options);
  if (!r.ok) throw new Error(r.error);
  return r;
}
const config = (...lines: string[]) => `---\nconfig:\n${lines.map((l) => `  ${l}\n`).join('')}---\n${BODY}`;
const textOf = (svg: string) => [...svg.matchAll(/<text[^>]*>(.*?)<\/text>/g)].map((m) => m[1].replace(/<\/tspan>(?=<)/g, ' ').replace(/<[^>]+>/g, ''));
/** Texts whose color is not that of the same diagram without a highlight. */
async function fadedTexts(highlight: string | string[]) {
  const colors = (svg: string) => [...svg.matchAll(/<text[^>]*\bfill="([^"]+)"/g)].map((m) => m[1]);
  const [plain, r] = [await draw(BODY), await draw(BODY, { highlight })];
  const [before, after] = [colors(plain.output), colors(r.output)];
  return textOf(r.output).filter((_, i) => before[i] !== after[i]);
}
const arrows = (svg: string) => [...svg.matchAll(/marker-end="url\(#(.*?)\)"/g)].map((m) => m[1].replace(/^arr-?/, ''));

describe('highlighting a message', () => {
  it('keeps the message and its two ends, and fades the other messages', async () => {
    const r = await draw(BODY, { highlight: 'Match(49) (190)' });
    expect(r.warnings).toEqual([]);
    expect(arrows(r.output)).toEqual(['faded', 'strong', 'faded', 'faded', 'faded']);
    const faded = await fadedTexts('Match(49) (190)');
    expect(faded).toEqual(expect.arrayContaining(['Caller', 'Find(190)', 'Match(50) (190)', 'busy']));
    for (const t of ['Match(49) (190)', 'Lookup', 'Store']) expect(faded).not.toContain(t);
  });

  it('takes every message with that text, or one by its number', async () => {
    expect(arrows((await draw(BODY, { highlight: 'row' })).output)).toEqual(['faded', 'faded', 'strong', 'faded', 'strong']);
    expect(arrows((await draw(BODY, { highlight: '#5' })).output)).toEqual(['faded', 'faded', 'faded', 'faded', 'strong']);
  });

  it('does not let a participant named with it keep its other messages', async () => {
    const r = await draw(BODY, { highlight: ['#2', 'Caller'] });
    expect(arrows(r.output)).toEqual(['faded', 'strong', 'faded', 'faded', 'faded']);
    expect(await fadedTexts(['#2', 'Caller'])).not.toContain('Caller');
  });

  it('still keeps all messages of a participant named alone', async () => {
    expect(arrows((await draw(BODY, { highlight: 'Caller' })).output)).toEqual(['strong', 'faded', 'faded', 'faded', 'faded']);
  });

  it('prefers a participant to a message of the same name', async () => {
    const r = await draw('sequenceDiagram\nA->>B: C\nB->>C: go', { highlight: 'C' });
    expect(arrows(r.output)).toEqual(['faded', 'strong']);
  });

  it.each([
    ['a quoted number', 'highlight: "#2"'],
    ['an unquoted number', 'highlight: #2'],
    ['a number before a comment', 'highlight: #2 # the wrong one'],
    ['a list', 'highlight: ["Match(49) (190)"]'],
    ['a list of lines', 'highlight:\n    - #2'],
  ])('reads %s from the source', async (_name, line) => {
    const r = await draw(config(line));
    expect(r.warnings).toEqual([]);
    expect(arrows(r.output)).toEqual(['faded', 'strong', 'faded', 'faded', 'faded']);
  });

  it('reports what matches nothing', async () => {
    for (const highlight of ['Match(51)', '#6', '#0', '']) {
      expect((await draw(BODY, { highlight })).warnings).toHaveLength(1);
    }
    expect((await draw('sequenceDiagram\nA->>B:\nB->>A: x', { highlight: '#1' })).warnings).toEqual([]);
  });

  it('lists messages after the participants', async () => {
    const parsed = await parseToIR(BODY);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(highlightLabels(parsed.ir)).toEqual(['Caller', 'Lookup', 'Store', 'Find(190)', 'Match(49) (190)', 'row', 'Match(50) (190)']);
  });
});

describe('error notes', () => {
  const note = (svg: string, text: string) => {
    const m = svg.match(new RegExp(`<rect([^>]*)/>(?:<path[^>]*/>)*<text([^>]*)>${text}`));
    if (!m) throw new Error(`No note "${text}"`);
    const attr = (attrs: string, name: string) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    return { fill: attr(m[1], 'fill')!, stroke: attr(m[1], 'stroke'), width: attr(m[1], 'stroke-width'), text: attr(m[2], 'fill')! };
  };

  it('are red, and other notes are not', async () => {
    const { output } = await draw(BODY);
    expect(note(output, 'error:').stroke).toBe('#dc2626');
    expect(note(output, 'busy').stroke).toBe('#fcd34d');
    expect((await draw('sequenceDiagram\nA->>B: x\nNote over A: no error: fine')).output).not.toContain('#dc2626');
  });

  it('never fade', async () => {
    const plain = note((await draw(BODY)).output, 'error:');
    for (const highlight of ['Caller', '#1']) expect(note((await draw(BODY, { highlight })).output, 'error:')).toEqual(plain);
  });

  it.each(DIAGRAM_LOOKS.filter((l) => l !== 'sketch').flatMap((look) => [[look, false], [look, true]] as const))('stand out and are readable in %s, dark: %s', async (look, dark) => {
    const { output } = await draw(BODY, { look, dark });
    const [error, other] = [note(output, 'error:'), note(output, 'busy')];
    expect(error).not.toEqual(other);
    expect(contrast(parseColor(error.fill)!, parseColor(error.text)!)).toBeGreaterThan(4);
  });
});

describe('note width', () => {
  const lines = (svg: string, start: string) => {
    const body = svg.match(new RegExp(`<text[^>]*>((?:<tspan[^>]*>)?${start}.*?)</text>`))![1];
    return Math.max(1, (body.match(/<tspan/g) ?? []).length);
  };
  const long = (words: number) => Array.from({ length: words }, () => 'word').join(' '); // 5 characters each
  const seq = (text: string, over = 'A', settings = '') => `${settings}sequenceDiagram\nparticipant A\nparticipant B\nparticipant C\nparticipant D\nparticipant E\nA->>B: x\nNote over ${over}: ${text}`;

  it('fits up to 60 characters on a line', async () => {
    expect(lines((await draw(seq(long(12)))).output, 'word')).toBe(1);
    expect(lines((await draw(seq(long(13)))).output, 'word')).toBe(2);
  });

  it('uses all the room between the participants it covers', async () => {
    expect(lines((await draw(seq(long(16), 'A,E'))).output, 'word')).toBe(1);
  });

  it.each([
    ['frontmatter', '---\nconfig:\n  noteWidth: 20\n---\n'],
    ['an init block', '%%{init: {"noteWidth": 20}}%%\n'],
  ])('can be set in %s', async (_name, settings) => {
    for (const over of ['A', 'A,E']) {
      const r = await draw(seq(long(12), over, settings));
      expect(r.warnings).toEqual([]);
      expect(lines(r.output, 'word')).toBe(3);
    }
  });

  it('warns about widths it cannot use', async () => {
    for (const value of ['wide', '5', '-20', '1e9']) {
      const r = await draw(config(`noteWidth: ${value}`));
      expect(r.warnings).toEqual([{ line: 3, message: expect.stringContaining(`"${value}"`) }]);
    }
    const r = await draw('---\nconfig:\n  noteWidth: 40\n---\nflowchart LR\nA --> B');
    expect(r.warnings).toEqual([{ line: 3, message: expect.stringContaining('sequence') }]);
  });
});
