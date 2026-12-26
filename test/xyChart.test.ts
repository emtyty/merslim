import { describe, expect, it } from 'vitest';
import { renderDiagram, svgFromIR } from '../src/utils/diagrams/convenience';
import { parseToIR } from '../src/utils/diagrams/parser';
import type { ParseWarning, XYChartIR } from '../src/utils/diagrams/types';
import { buildXYChartAscii } from '../src/utils/diagrams/xyChart';

async function parse(body: string, header = 'xychart-beta'): Promise<{ ir: XYChartIR; warnings: ParseWarning[] }> {
  const r = await parseToIR(`${header}\n${body}`);
  if (!r.ok || r.ir.type !== 'xychart') throw new Error('not an xychart');
  return { ir: r.ir, warnings: r.warnings };
}
async function draw(body: string, header?: string): Promise<Document> {
  const doc = new DOMParser().parseFromString(svgFromIR((await parse(body, header)).ir), 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return doc;
}
const box = (el: Element) => {
  const n = [...el.getAttribute('d')!.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const [xs, ys] = [n.map((p) => p[0]), n.map((p) => p[1])];
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const barsOf = (doc: Document) => [...doc.querySelectorAll('g > path')].map(box);
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.05);

describe('xychart parsing', () => {
  it('reads titles, categories, ranges and series', async () => {
    const { ir, warnings } = await parse(`title "A, [b]"
      x-axis "Month, year" [jan, "feb, [2]", mar 3]
      y-axis Total Sales -5 --> 10.5
      bar "In [EUR]" [1, +2.5, -.5]
      line plan [1 "low, start", 2, 3]`);
    expect(warnings).toEqual([]);
    expect(ir).toEqual({
      type: 'xychart',
      title: 'A, [b]',
      xAxis: { title: 'Month, year', categories: ['jan', 'feb, [2]', 'mar 3'], range: undefined },
      yAxis: { title: 'Total Sales', range: { min: -5, max: 10.5 }, categories: undefined },
      series: [
        { kind: 'bar', name: 'In [EUR]', values: [1, 2.5, -0.5] },
        { kind: 'line', name: 'plan', values: [1, 2, 3], labels: ['low, start', undefined, undefined] },
      ],
    });
  });

  it.each([['xychart', undefined], ['xychart-beta horizontal', true], ['XYCHART vertical', false]])('reads the header %s', async (header, horizontal) => {
    expect((await parse('bar [1]', header)).ir.horizontal).toBe(horizontal);
  });

  it('reads several statements on a line, comments and accessibility text', async () => {
    const { ir, warnings } = await parse('accTitle: x\naccDescr {\nline [9]\n}\nbar [1, 2] line [3]; line "50%%" [4] %% bar [5]');
    expect(warnings).toEqual([]);
    expect(ir.series.map((s) => [s.kind, s.name, s.values])).toEqual([['bar', undefined, [1, 2]], ['line', undefined, [3]], ['line', '50%%', [4]]]);
  });

  it.each([
    ['foo [1]', 2, /not recognized/],
    ['bar [1, 2', 2, /not recognized/],
    ['y-axis [a, b]\nbar [1]', 2, /not recognized/],
    ['x-axis a --> b\nbar [1]', 2, /not recognized/],
    ['bar [1, n/a, 3]', 2, /gap for a value .*"n\/a"/],
    ['x-axis [a, b]\nbar [1, 2, 3]', 3, /3 values but 2 x-axis categories/],
    ['bar [1, 20]\ny-axis 0 --> 10', 2, /Value 20 is outside the y-axis range 0 --> 10/],
  ])('warns about %s', async (body, line, message) => {
    const { warnings } = await parse(body);
    expect(warnings).toContainEqual({ line, message: expect.stringMatching(message) });
  });

  it('keeps values after an unreadable one in place', async () => {
    expect((await parse('bar [1, n/a, 3]')).ir.series[0].values).toEqual([1, null, 3]);
  });

  it('calls a chart without values empty', async () => {
    expect((await parse('x-axis [a, b]')).warnings[0].message).toMatch(/empty/);
  });
});

describe('xychart drawing', () => {
  it('gives bars a length in proportion to their value, from zero', async () => {
    const [a, b, c] = barsOf(await draw('bar [10, 20, -10]'));
    near((b.y1 - b.y0) / (a.y1 - a.y0), 2);
    near(c.y0, a.y1);
    near(c.y1 - c.y0, a.y1 - a.y0);
  });

  it('runs bars sideways in a horizontal chart', async () => {
    const [a, b] = barsOf(await draw('bar [10, 20]', 'xychart horizontal'));
    near((b.x1 - b.x0) / (a.x1 - a.x0), 2);
    expect(b.y0).toBeGreaterThan(a.y1);
  });

  it('puts several bar series side by side', async () => {
    const bars = barsOf(await draw('bar [1, 2]\nbar [3, 4]\nbar [5, 6]')).sort((a, b) => a.x0 - b.x0);
    for (let i = 1; i < bars.length; i++) expect(bars[i].x0).toBeGreaterThan(bars[i - 1].x1);
  });

  it('puts a line point on top of the bar with the same value', async () => {
    const doc = await draw('x-axis [a, b, c]\nbar [3, 9, 6]\nline [3, 9, 6]');
    const points = [...doc.querySelectorAll('circle')];
    barsOf(doc).forEach((b, i) => {
      near(Number(points[i].getAttribute('cx')), (b.x0 + b.x1) / 2);
      near(Number(points[i].getAttribute('cy')), b.y0);
    });
  });

  it('cuts lines and bars off at the edge of a given range', async () => {
    const doc = await draw('y-axis 0 --> 10\nbar [10, 50, -50]\nline [0, 20, 10, -10]');
    const [full, over, under] = barsOf(doc);
    near(over.y0, full.y0);
    near(under.y1, full.y1);
    const line = box(doc.querySelector('path[fill="none"]')!);
    near(line.y0, full.y0);
    near(line.y1, full.y1);
    expect(doc.querySelectorAll('circle')).toHaveLength(2);
  });

  it('breaks a line at a gap and still shows a point on its own', async () => {
    const doc = await draw('line [1, 2, x, 4]');
    expect(doc.querySelector('path[fill="none"]')!.getAttribute('d')!.match(/M/g)).toHaveLength(1);
    expect(doc.querySelectorAll('circle')).toHaveLength(3);
  });

  it('spreads each series over a numeric axis', async () => {
    const xs = [...(await draw('x-axis 0 --> 10\nline [1, 2, 3]\nline [4, 5]')).querySelectorAll('circle')].map((c) => Number(c.getAttribute('cx')));
    near(xs[3], xs[0]);
    near(xs[4], xs[2]);
    near(xs[1], (xs[0] + xs[2]) / 2);
  });

  it('reverses an axis whose range runs down', async () => {
    const ys = [...(await draw('y-axis 10 --> 0\nline [1, 9]')).querySelectorAll('circle')].map((c) => Number(c.getAttribute('cy')));
    expect(ys[1]).toBeGreaterThan(ys[0]);
  });

  it('lists named series only, and escapes text', async () => {
    const doc = await draw('x-axis "<b>" ["<i>", b]\nbar "<script>" [1, 2]\nline [2, 1 "</svg>"]');
    const texts = [...doc.querySelectorAll('text')].map((t) => t.textContent);
    for (const t of ['<b>', '<i>', '<script>', '</svg>']) expect(texts).toContain(t);
    expect(doc.querySelector('script')).toBeNull();
  });

  it('keeps all text inside the canvas', async () => {
    const names = Array.from({ length: 20 }, (_, i) => `"A rather long category ${i}"`).join(', ');
    const doc = await draw(`title "T"\nx-axis "x" [${names}]\ny-axis "y"\nbar [${Array(20).fill(5).join(', ')}]`);
    const [x, y, w, h] = doc.documentElement.getAttribute('viewBox')!.split(' ').map(Number);
    for (const t of doc.querySelectorAll('text')) {
      const turned = t.getAttribute('transform')?.startsWith('rotate(-45') ? 0.7 : 0;
      const reach = t.textContent!.length * 6 * turned;
      expect(Number(t.getAttribute('x')) - reach).toBeGreaterThan(x);
      expect(Number(t.getAttribute('y')) + reach).toBeLessThan(y + h);
      expect(Number(t.getAttribute('x'))).toBeLessThan(x + w);
      expect(Number(t.getAttribute('y'))).toBeGreaterThan(y);
    }
  });

  it.each([
    'bar [0, 0]', 'line [5]', 'line [7, 7, 7]', 'line [1e300, -1e300]', 'bar [1e-300, 2e-300]', 'line [1e16, 10000000000000002]',
    'x-axis 0 --> 0\nline [0, 1, 2]', 'x-axis 5 --> 1\nbar [1, 2, 3]', 'y-axis 5 --> 5\nbar [5, 6]', 'y-axis -20 --> -10\nbar [-18, -12]',
    'x-axis -1e300 --> 1e300\ny-axis -1e300 --> 1e300\nline [1, 2, 3]', 'x-axis []\nbar [1]', 'x-axis 1 --> 2', '',
  ])('copes with %j', async (body) => {
    for (const header of ['xychart', 'xychart horizontal']) {
      for (const format of ['svg', 'ascii'] as const) {
        const r = await renderDiagram(`${header}\n${body}`, { format });
        expect(r.ok && r.output).not.toMatch(/NaN|Infinity|undefined/);
        expect(r.ok).toBe(true);
      }
    }
  });

  it('handles huge input in reasonable time', async () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => i).join(',');
    for (const body of [`x-axis [${list(20000)}]\nbar [${list(20000)}]`, 'bar [1] '.repeat(10000), 'bar "'.repeat(20000), 'bar ['.repeat(20000)]) {
      const started = performance.now();
      for (const format of ['svg', 'ascii'] as const) expect((await renderDiagram(`xychart\n${body}`, { format })).ok).toBe(true);
      expect(performance.now() - started).toBeLessThan(3000);
    }
  }, 20000);
});

describe('xychart as text', () => {
  const text = async (body: string) => buildXYChartAscii((await parse(body)).ir).split('\n');

  it('draws one row per value with the number next to it', async () => {
    expect(await text('title "Sales"\nx-axis [a, モバ]\nbar [10, 5 "low"]')).toEqual([
      'Sales', '═════', '',
      `a     │${'█'.repeat(40)} 10`,
      `モバ  │${'█'.repeat(20)} 5 low`,
    ]);
  });

  it('marks values that are cut off, and bars that do not start at zero', async () => {
    const rows = await text('y-axis Users 10 --> 20\nbar [15, 30, 5]');
    expect(rows[0]).toBe('y: Users, from 10');
    expect(rows[3]).toMatch(/▶ 30$/);
    expect(rows[4]).toMatch(/◀ 5$/);
  });

  it('draws negative bars to the left of the axis', async () => {
    const [up, down] = await text('bar [10, -10]');
    expect(up.indexOf('│')).toBe(down.indexOf('│'));
    expect(down.indexOf('█')).toBeLessThan(down.indexOf('│'));
    expect(up.indexOf('█')).toBeGreaterThan(up.indexOf('│'));
  });
});
