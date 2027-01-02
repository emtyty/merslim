// Notes from the config, next to a node, a value or a commit.

import { describe, expect, it } from 'vitest';
import { renderDiagram, type SvgOptions } from '../src/utils/diagrams/convenience';
import { DIAGRAM_LOOKS } from '../src/utils/diagrams/look';
import { parseToIR } from '../src/utils/diagrams/parser';

const FLOW = 'flowchart LR\nA[Read] --> B{Match}\nsubgraph G[Work]\nB --> C[Store]\nend\nC --> D[Ship]';
const CHART = 'xychart-beta\nx-axis [Jan, Feb, Mar]\nbar "Shops" [5, 6, null]\nbar "Online" [3, 9, null]\nline "Target" [4, 5, 20]';
const GIT = 'gitGraph\ncommit id: "init"\nbranch dev\ncommit id: "fix" tag: "bad"\ncheckout main\nmerge dev tag: "v1"\ncommit id: "end"';

const withNotes = (body: string, notes: string[], ...more: string[]) =>
  `---\nconfig:\n${more.map((l) => `  ${l}\n`).join('')}  notes:\n${notes.map((n) => `    - ${JSON.stringify(n)}\n`).join('')}---\n${body}`;

async function draw(source: string, options: SvgOptions & { format?: 'ascii' } = {}) {
  const r = await renderDiagram(source, options);
  if (!r.ok) throw new Error(r.error);
  return r;
}

interface Box { x: number; y: number; width: number; height: number }
const number = (attrs: string, name: string) => Number(attrs.match(new RegExp(`\\b${name}="(-?[\\d.]+)"`))![1]);
/** The rectangle right before this text. */
function box(svg: string, text: string): Box & { attrs: string } {
  const before = svg.slice(0, svg.indexOf(`>${text}<`));
  const attrs = before.slice(before.lastIndexOf('<rect'));
  return { attrs, x: number(attrs, 'x'), y: number(attrs, 'y'), width: number(attrs, 'width'), height: number(attrs, 'height') };
}
const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
function canvas(svg: string): Box {
  const [x, y, width, height] = svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number);
  return { x, y, width, height };
}
const inside = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;

describe('notes in a flowchart', () => {
  it.each(['LR', 'RL', 'TB', 'BT'])('sit next to their node, clear of the others: %s', async (dir) => {
    const source = withNotes(FLOW.replace('LR', dir), ['Read: one', 'Store: two', 'Store: three', 'D: four']);
    const r = await draw(source);
    expect(r.warnings).toEqual([]);
    const notes = ['one', 'two', 'three', 'four'].map((t) => box(r.output, t));
    const nodes = ['Read', 'Store', 'Ship'].map((t) => box(r.output, t));
    const all = [...notes, ...nodes];
    for (const [i, a] of all.entries()) {
      expect(inside(a, canvas(r.output))).toBe(true);
      for (const b of all.slice(i + 1)) expect(apart(a, b)).toBe(true);
    }
    const [note, node] = [notes[0], nodes[0]];
    if (dir === 'LR' || dir === 'RL') expect(note.y - node.y - node.height).toBe(8);
    else expect(note.x - node.x - node.width).toBe(8);
  });

  it('are inside the frame of their node', async () => {
    const { output } = await draw(withNotes(FLOW, ['Store: a note that is a good deal wider than the node']));
    const frame = output.match(/<rect class="subgraph"[^>]*>/)![0];
    const around = { x: number(frame, 'x'), y: number(frame, 'y'), width: number(frame, 'width'), height: number(frame, 'height') };
    expect(inside(box(output, 'a note that is a good deal'), around)).toBe(true);
  });

  it('changes nothing without notes', async () => {
    expect((await draw(`---\nconfig:\n  noteWidth: 20\n---\n${FLOW}`)).output).toBe((await draw(FLOW)).output);
  });
});

describe('notes in an XY chart', () => {
  it.each(['xychart-beta', 'xychart-beta horizontal'])('keep clear of the bars and of each other: %s', async (head) => {
    const r = await draw(withNotes(CHART.replace('xychart-beta', head), ['Jan: one', 'Shops, Feb: two', 'Online, Feb: three', 'Mar: four']));
    expect(r.warnings).toEqual([]);
    const notes = ['one', 'two', 'three', 'four'].map((t) => box(r.output, t));
    for (const [i, a] of notes.entries()) {
      expect(inside(a, canvas(r.output))).toBe(true);
      for (const b of notes.slice(i + 1)) expect(apart(a, b)).toBe(true);
    }
  });

  it('points at the value of the named series, or at the highest', async () => {
    const line = async (note: string) => (await draw(withNotes(CHART, [note]))).output.match(/<line (?=[^>]*stroke-width="1.5"\/>)[^>]*>/)![0];
    const at = async (note: string) => number(await line(note), 'y1');
    expect(await at('Feb: x')).toBe(await at('Online, Feb: x'));
    expect(await at('Shops, Feb: x')).toBeGreaterThan(await at('Online, Feb: x'));
    expect(await at('Target, Feb: x')).toBeGreaterThan(await at('Shops, Feb: x'));
  });

  it('takes values that were not measured, stacks and numeric axes', async () => {
    for (const [body, name] of [
      [CHART, 'Shops, Mar'],
      [CHART.replace('xychart-beta', 'xychart-beta stacked'), 'Online, Feb'],
      ['xychart-beta\nx-axis 0 --> 10\nline [1, 2, 3]', '5'],
    ]) {
      const r = await draw(withNotes(body, [`${name}: here`]));
      expect(r.warnings).toEqual([]);
      expect(r.output).toContain('>here<');
      expect(r.output).not.toContain('NaN');
    }
  });
});

describe('notes in a git graph', () => {
  it('follow the commit, by id or tag, and push tall ones apart', async () => {
    const r = await draw(withNotes(GIT, ['fix: one<br/>2<br/>3<br/>4<br/>5<br/>6', 'v1: two', 'merge-1: three']));
    expect(r.warnings).toEqual([]);
    const notes = ['one', 'two', 'three'].map((t) => box(r.output, t));
    for (const [i, a] of notes.entries()) {
      expect(inside(a, canvas(r.output))).toBe(true);
      for (const b of notes.slice(i + 1)) expect(apart(a, b)).toBe(true);
    }
  });
});

describe('all notes', () => {
  const CASES = [['flowchart', FLOW, 'Match'], ['xychart', CHART, 'Feb'], ['gitgraph', GIT, 'fix']] as const;

  it.each(CASES.flatMap(([name, body, target]) => DIAGRAM_LOOKS.map((look) => [name, look, body, target] as const)))('are drawn in %s, %s', async (_n, look, body, target) => {
    for (const dark of [false, true]) {
      const { output } = await draw(withNotes(body, [`${target}: error: a < b`, `${target}: plain`]), { look, dark });
      expect(output).toContain('error: a &lt; b');
      expect(output).toContain('plain');
      expect(output).not.toMatch(/NaN|Infinity|class="faded"/);
      const doc = new DOMParser().parseFromString(output, 'image/svg+xml');
      expect(doc.querySelector('parsererror')).toBeNull();
    }
  });

  it.each([['flowchart', FLOW, 'Match', 'Read'], ['xychart', CHART, 'Feb', 'Jan'], ['gitgraph', GIT, 'fix', 'main']])('fade with what they are about, unless they are errors: %s', async (_n, body, target, other) => {
    const source = withNotes(body, [`${target}: error: bad`, `${target}: plain`]);
    const [before, after] = [(await draw(source)).output, (await draw(source, { highlight: other })).output];
    const look = (svg: string, text: string) => box(svg, text).attrs.match(/fill="[^"]*" stroke="[^"]*"/)![0];
    expect(look(after, 'error: bad')).toBe(look(before, 'error: bad'));
    expect(look(after, 'plain')).not.toBe(look(before, 'plain'));
  });

  it.each(CASES)('are listed in text output: %s', async (_n, body, target) => {
    const r = await draw(withNotes(body, [`${target}: one<br/>two`]), { format: 'ascii' });
    expect(r.output).toMatch(new RegExp(`Notes:\n  ${target}: one two$`));
  });

  it('wrap at noteWidth', async () => {
    const lines = async (...more: string[]) => (await draw(withNotes(FLOW, ['Read: aaaa bbbb cccc dddd'], ...more))).output.match(/<text[^>]*>(<tspan[^>]*>aaaa.*?)<\/text>/)![1].split('<tspan').length - 1;
    expect(await lines()).toBe(1);
    expect(await lines('noteWidth: 10')).toBe(2);
  });
});

describe('reading notes', () => {
  const read = async (settings: string, body = FLOW) => {
    const r = await parseToIR(`---\nconfig:\n  ${settings}\n---\n${body}`);
    if (!r.ok) throw new Error(r.error);
    return { notes: (r.ir as { notes?: unknown }).notes, warnings: r.warnings };
  };
  const one = [{ target: 'Read', text: 'see a.ts:4: wrong' }];

  it.each([
    ['one text', 'notes: "Read: see a.ts:4: wrong"'],
    ['a list', 'notes: ["Read: see a.ts:4: wrong"]'],
    ['a list of lines', 'notes:\n    - "Read: see a.ts:4: wrong"'],
    ['unquoted lines', 'notes:\n    - Read: see a.ts:4: wrong # comment'],
    ['lines at the same level', 'notes:\n  - Read: see a.ts:4: wrong\n  look: modern'],
    ['a map', 'notes:\n    Read: "see a.ts:4: wrong"\n  look: modern'],
  ])('from %s', async (_n, settings) => {
    expect(await read(settings)).toEqual({ notes: one, warnings: [] });
  });

  it('from an init block', async () => {
    const r = await parseToIR(`%%{init: {"notes": ["Read: see a.ts:4: wrong"], "look": "modern"}}%%\n${FLOW}`);
    expect(r).toMatchObject({ ok: true, look: 'modern', ir: { notes: one }, warnings: [] });
  });

  it('allows colons in names', async () => {
    expect((await read('notes:\n    - "Step: two: text"', 'flowchart LR\nA["Step: two"]')).notes).toEqual([{ target: 'Step: two', text: 'text' }]);
  });

  it('reports every note it does not draw', async () => {
    const r = await read('notes:\n    - "Nope: x"\n    - "no name"\n    - "Read: fine"');
    expect(r.warnings).toEqual([
      { line: 4, message: expect.stringContaining('"Nope"') },
      { line: 5, message: expect.stringContaining('"no name"') },
    ]);
    expect(r.notes).toEqual([{ target: 'Read', text: 'fine' }]);
    expect((await read('notes:')).warnings).toHaveLength(1);
    expect((await read('notes: ["A: x"]', 'pie\n"A" : 1')).warnings).toEqual([{ line: 3, message: expect.stringContaining('not drawn') }]);
    expect((await read('notes: ["A: x"]', 'sequenceDiagram\nA->>B: hi')).warnings[0].message).toContain('Note over A');
  });
});
