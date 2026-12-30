// Stacked bars, markers, values that were not measured, and stage timelines.

import { describe, expect, it } from 'vitest';
import { highlightLabels, renderDiagram, svgFromIR } from '../src/utils/diagrams/convenience';
import { DIAGRAM_LOOKS } from '../src/utils/diagrams/look';
import { parseToIR } from '../src/utils/diagrams/parser';
import type { StageTimelineIR, XYChartIR } from '../src/utils/diagrams/types';

async function draw(source: string, options = {}) {
  const r = await renderDiagram(source, options);
  if (!r.ok) throw new Error(r.error);
  const doc = new DOMParser().parseFromString(r.output, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  expect(r.output).not.toMatch(/NaN|Infinity|undefined/);
  return { doc, messages: r.warnings.map((w) => `${w.line}: ${w.message}`), texts: [...doc.querySelectorAll('text')].map((t) => t.textContent) };
}
async function ascii(source: string): Promise<string> {
  const r = await renderDiagram(source, { format: 'ascii' });
  if (!r.ok) throw new Error(r.error);
  return r.output;
}
const ys = (path: Element) => [...path.getAttribute('d')!.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
const spanOf = (path: Element) => ({ top: Math.min(...ys(path)), bottom: Math.max(...ys(path)) });
const barsOf = (doc: Document) => [...doc.querySelectorAll('g > path')].map(spanOf);

describe('stacked bars', () => {
  it('starts each part where the one below ends', async () => {
    const { doc, messages } = await draw('xychart-beta stacked\nx-axis [a, b]\nbar "P" [10, 20]\nbar "Q" [30, 20]');
    expect(messages).toEqual([]);
    const [p1, p2, q1, q2] = barsOf(doc);
    // The axis ends at 40, the tallest stack, which is 340 high.
    expect([p1.top, p1.bottom, p2.top]).toEqual([255, 340, 170]);
    expect(q1.top).toBe(0);
    expect(p1.top - q1.bottom).toBeCloseTo(1.5);
    expect(q2.top).toBe(0);
  });

  it('piles up values below zero on the other side', async () => {
    const { doc } = await draw('xychart-beta stacked\nx-axis [a]\ny-axis -10 --> 10\nbar [5]\nbar [-4]\nbar [3]\nbar [-6]');
    const bars = barsOf(doc);
    expect(bars.map((b) => [b.top < 170, b.bottom > 170])).toEqual([[true, false], [false, true], [true, false], [false, true]]);
    expect([bars[2].top, bars[3].bottom]).toEqual([34, 340]);
  });

  it.each(['stacked horizontal', 'horizontal stacked'])('reads "%s"', async (words) => {
    const r = await parseToIR(`xychart-beta ${words}\nbar [1]\nbar [2]`);
    expect(r.ok && r.ir).toMatchObject({ stacked: true, horizontal: true });
  });

  it('warns about stacks above the y-axis, not about parts that fit', async () => {
    const { messages } = await draw('xychart-beta stacked\nx-axis [a, b]\ny-axis 0 --> 10\nbar [6, 6]\nbar [6, 2]');
    expect(messages).toEqual(['4: A stack is outside the y-axis range 0 --> 10 and cut off']);
  });

  it('shows totals on slides, but none that lacks a part', async () => {
    const { texts } = await draw('xychart-beta stacked\nx-axis [a, b]\nbar "P" [1, 2]\nbar "Q" [30, null]', { look: 'presentation' });
    expect(texts).toContain('31');
    expect(texts).not.toContain('2');
  });

  it('adds up in text', async () => {
    const text = await ascii('xychart-beta stacked\nx-axis [a, b]\nbar "P" [1, 2]\nbar "Q" [3, null]\nline "L" [2, 2]');
    expect(text).toContain('█▒');
    expect(text).toMatch(/1 \+ 3 = 4\n/);
    expect(text).toMatch(/2 \+ \?\n/);
  });
});

describe('markers', () => {
  const at = (doc: Document) => [...doc.querySelectorAll('line[stroke-dasharray="5 4"]')].map((l) => Number(l.getAttribute('x1')));

  it('stand at their category, number or position', async () => {
    const { doc, texts, messages } = await draw('xychart-beta\nx-axis [a, "b c"]\nline [1, 2]\nmarker "b c" "Release 1"\nmarker A First');
    expect(messages).toEqual([]);
    expect(at(doc).sort((a, b) => a - b)).toEqual([150, 450]);
    expect(texts).toEqual(expect.arrayContaining(['Release 1', 'First']));
    expect(at((await draw('xychart-beta\nx-axis 2000 --> 2010\nline [1, 2]\nmarker 2005 "Half"')).doc)).toEqual([300]);
    expect(at((await draw('xychart-beta\nline [1, 2]\nmarker 2 "Last"')).doc)).toEqual([450]);
  });

  it('are reported when they have no place or no label', async () => {
    const { doc, messages } = await draw('xychart-beta\nx-axis [a]\nline [1]\nmarker z "Gone"\nmarker a');
    expect(at(doc)).toEqual([]);
    expect(messages[0]).toBe('4: Marker "Gone" is not drawn: there is no "z" on the x-axis');
    expect(messages[1]).toMatch(/^5: A marker needs a place/);
  });

  it.each([
    ['"b c" "R 1"', 'b c', 'R 1'],
    ['b c "R 1";', 'b c', 'R 1'],
    ['b R 1', 'b', 'R 1'],
    ['"b c" R 1', 'b c', 'R 1'],
  ])('reads %j', async (text, at, label) => {
    const r = await parseToIR(`xychart-beta\nline [1]\nmarker ${text}`);
    expect(r.ok && (r.ir as XYChartIR).markers).toEqual([{ at, label }]);
  });

  it.each(['"a"', 'a', '"a""b"', 'a "b" "c"', 'a b"c', '"', '"a'])('skips %j', async (text) => {
    const r = await parseToIR(`xychart-beta\nline [1]\nmarker ${text}`);
    expect(r.ok && (r.ir as XYChartIR).markers).toBeUndefined();
  });

  it('are read quickly, whatever the spaces', async () => {
    const gap = ' '.repeat(50_000);
    const started = performance.now();
    await parseToIR(`xychart-beta\nline [1]\nmarker a${gap}b"\nmarker a${gap}"b\nmarker ${gap}x${gap};x`);
    await parseToIR(`stageTimeline\nstages [A]\nrow a${gap}b [1]${gap}x`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keep crowded labels apart', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    const { doc } = await draw(`xychart-beta\nx-axis [${names}]\nline [${names.map((_, i) => i)}]\n${names.map((n) => `marker ${n} "Release with a long name"`).join('\n')}`);
    const flags = [...doc.querySelectorAll('text')].filter((t) => t.textContent!.startsWith('Release')).map((t) => [Number(t.getAttribute('x')), Number(t.getAttribute('y'))]);
    expect(flags).toHaveLength(10);
    for (const [x, y] of flags) for (const [x2, y2] of flags) if (y === y2 && x !== x2) expect(Math.abs(x - x2)).toBeGreaterThan(120);
  });

  it('are listed in text', async () => {
    expect(await ascii('xychart-beta\nx-axis [a]\nbar [1]\nmarker a "Release"')).toContain('Markers: a: Release');
  });
});

describe('values not measured', () => {
  const source = 'xychart-beta\nx-axis [a, b, c]\nbar "P" [1, null "sensor down", null]\nbar "Q" [1, 2, null]';

  it('are named below the chart, without a warning', async () => {
    const { texts, messages } = await draw(source);
    expect(messages).toEqual([]);
    expect(texts).toContain('Not measured: b (P: sensor down), c');
    expect(await ascii(source)).toContain('Not measured: b (P: sensor down), c');
  });

  it('are not mixed up with values that cannot be read', async () => {
    const { texts, messages } = await draw('xychart-beta\nx-axis [a, b]\nbar [1, 1O]');
    expect(messages).toHaveLength(1);
    expect(texts.join()).not.toContain('Not measured');
  });
});

describe('stage timeline', () => {
  const source = 'stageTimeline\ntitle "T"\nunit minutes\nstages [Triage, "Human response", Merge]\nrow a [1, 10, 100]\nrow "b c" [0, 10 "late", null]';

  it('is parsed', async () => {
    const r = await parseToIR(source);
    expect(r).toMatchObject({ ok: true, type: 'stagetimeline', warnings: [] });
    expect((r as { ir: StageTimelineIR }).ir).toEqual({
      type: 'stagetimeline',
      title: 'T',
      unit: 'minutes',
      stages: ['Triage', 'Human response', 'Merge'],
      rows: [
        { name: 'a', values: [1, 10, 100] },
        { name: 'b c', values: [0, 10, null], labels: [undefined, 'late', undefined], unmeasured: [2] },
      ],
    });
  });

  it('spaces powers of ten evenly, with zero at the start', async () => {
    const { doc, texts } = await draw(source);
    const x = (title: string) => {
      const mark = [...doc.querySelectorAll('g > title')].find((t) => t.textContent === title)!.nextElementSibling!;
      return Number(mark.getAttribute('cx') ?? mark.getAttribute('points')!.split(',')[0]);
    };
    expect(x('b c, Triage: 0 minutes')).toBe(0);
    const [one, ten] = [x('a, Triage: 1 minutes'), x('a, Human response: 10 minutes')];
    expect(one).toBeCloseTo(38.4);
    expect(ten).toBeCloseTo(38.4 + 601.6 / 2);
    expect(texts).toEqual(expect.arrayContaining(['Minutes from the start (log scale)', 'Not measured: b c (Merge)', '10 (late)']));
  });

  it.each([
    ['stages [A, B]\nrow a [1]', '3: "a" has 1 value but there are 2 stages: the last stages are left out'],
    ['stages [A]\nrow a [1, 2]', '3: "a" has 2 values but there is 1 stage: the extra values are not drawn'],
    ['stages [A]\nrow a [-1]\nrow b [1]', '3: Left a gap for a time below zero: values count from the start'],
    ['row a [1, 2]', '2: There is no list of stages, so they are numbered. Name them with: stages [First, Second]'],
  ])('warns about %j', async (body, message) => {
    expect((await draw(`stageTimeline\n${body}`)).messages).toEqual([message]);
  });

  it.each(['row [1]', 'nonsense', 'row a 1, 2', 'stages A, B'])('reports the line %j', async (line) => {
    expect((await draw(`stageTimeline\nstages [A]\nrow a [1]\n${line}`)).messages[0]).toMatch(/^4: /);
  });

  it('keeps every number when stages fall together', async () => {
    const { doc, texts } = await draw('stageTimeline\nstages [A, B, C, D]\nrow a [10, 10, 10, 1000]\nrow b [12, 13, 14, 15]');
    expect(texts.filter((t) => t === '10').length).toBeGreaterThanOrEqual(3);
    const spots = [...doc.querySelectorAll('g > text')].map((t) => `${t.getAttribute('x')} ${t.getAttribute('y')}`);
    expect(new Set(spots).size).toBe(spots.length);
  });

  it('survives extreme and missing values', async () => {
    for (const row of ['0, 0', '1e-300, 1e300', '5e-324, 1', '7, 7', 'null, null']) await draw(`stageTimeline\nstages [A, B]\nrow a [${row}]`);
    svgFromIR({ type: 'stagetimeline', stages: [], rows: [] });
  });

  it('can highlight rows and stages', async () => {
    const r = await parseToIR(source);
    expect(r.ok && highlightLabels(r.ir)).toEqual(['a', 'b c', 'Triage', 'Human response', 'Merge']);
    expect((await draw(source, { highlight: ['Merge'] })).messages).toEqual([]);
    expect((await draw(source, { highlight: ['Nope'] })).messages).toHaveLength(1);
  });

  it('shows all numbers in text', async () => {
    const text = await ascii(source);
    expect(text).toContain('● 1  ◆ 10  ■ 100');
    expect(text).toContain('● 0  ◆ 10 (late)  ■ ?');
    expect(text).toContain('Not measured: b c (Merge)');
  });

  it('escapes names', async () => {
    const { texts } = await draw('stageTimeline\nunit "<u>"\nstages ["<b>&"]\nrow "a<i>" [1]');
    expect(texts).toEqual(expect.arrayContaining(['<b>&', 'a<i>']));
  });
});

it.each(DIAGRAM_LOOKS)('all are drawn in the %s look, light and dark', async (look) => {
  for (const dark of [false, true]) {
    await draw('xychart-beta stacked\nx-axis [a, b]\nbar "P" [1, 2 "x"]\nbar "Q" [3, null]\nmarker a "M"', { look, dark });
    await draw('stageTimeline\nstages [A, B, C, D, E, F, G]\nrow a [1, 2, 3, 4, 5, 60, 700]\nrow b [1, 1, 1]', { look, dark, highlight: 'a' });
  }
});

it('leaves charts without the new syntax as they were', async () => {
  const r = await parseToIR('xychart-beta\nx-axis [a]\nbar [1]\nbar [2]');
  expect(Object.keys((r as { ir: XYChartIR }).ir)).toEqual(['type', 'xAxis', 'yAxis', 'series']);
});
