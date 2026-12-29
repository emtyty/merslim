import { describe, expect, it } from 'vitest';
import { cycleToSvg, renderDiagram } from '../src/utils/diagrams/convenience';
import { layoutCycle, parseCycle } from '../src/utils/diagrams/cycle';
import type { CycleIR } from '../src/utils/diagrams/types';

const BREAKER = `circuitBreaker
  HalfOpen[Half-open] -->|Success| Closed
  Closed -->|Too many failures| Open
  Open -->|Timeout elapsed| HalfOpen
  HalfOpen -.->|Failure| Open`;

describe('cycle parser', () => {
  it('gives the states of a breaker their meaning', () => {
    const ir = parseCycle(BREAKER);
    expect(Object.fromEntries(ir.nodes.map((n) => [n.id, n.tone]))).toEqual({ HalfOpen: 'warn', Closed: 'good', Open: 'bad' });
    expect(ir.edges.map((e) => e.tone)).toEqual([undefined, undefined, undefined, 'bad']);
    expect(parseCycle(BREAKER.replace('circuitBreaker', 'cycle')).nodes.every((n) => !n.tone)).toBe(true);
  });

  it('draws the standard breaker when nothing follows the header', async () => {
    expect(parseCycle('circuitBreaker')).toEqual(parseCycle(BREAKER));
    expect(await renderDiagram('circuitBreaker')).toMatchObject({ ok: true, type: 'cycle', warnings: [] });
    expect((await renderDiagram('cycle') as { warnings: unknown[] }).warnings).toHaveLength(1);
  });

  it('reports what it does not draw, on the right line', async () => {
    const r = await renderDiagram('---\ntitle: Loop\n---\ncycle LR\nA --> B\nnot valid here');
    expect(r).toMatchObject({ ok: true, warnings: [{ line: 4 }, { line: 6 }] });
    expect(r.ok && r.output).toContain('Loop');
  });
});

describe('cycle layout', () => {
  const center = (ir: CycleIR, id: string) => {
    const b = layoutCycle(ir).boxes.get(id)!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  it('runs clockwise from the top, in the order of the edges', () => {
    const ir = parseCycle('cycle\nA\nC\nB\nD\nA --> B --> C --> D --> A');
    expect(center(ir, 'A').y).toBeLessThan(center(ir, 'B').y);
    expect(center(ir, 'B').x).toBeGreaterThan(center(ir, 'D').x);
    expect(center(ir, 'C').y).toBeGreaterThan(center(ir, 'B').y);
  });

  it.each([1, 2, 3, 5, 9, 16])('keeps %i states apart, with every edge and label clear of them', (n) => {
    const names = Array.from({ length: n }, (_, i) => `S${i}["State number ${i}"]`);
    const lines = names.map((s, i) => `${s} -->|step number ${i}| S${(i + 1) % n}`);
    const ir = parseCycle(['cycle', ...lines, 'S0 -->|again| S0', ...(n > 2 ? ['S1 -->|go back| S0'] : [])].join('\n'));
    const { boxes, routes } = layoutCycle(ir);
    const all = [...boxes.values()];
    all.forEach((a, i) =>
      all.slice(i + 1).forEach((b) => expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true)),
    );
    for (const r of routes) {
      expect(r).toBeDefined();
      expect(r!.d).not.toMatch(/NaN|Infinity/);
      const { x, y } = r!.label;
      expect(all.some((b) => x > b.x && x < b.x + b.width && y > b.y && y < b.y + b.height)).toBe(false);
    }
  });

  it('keeps the failed probe apart from the way back', () => {
    const { routes } = layoutCycle(parseCycle(BREAKER));
    const [timeout, failure] = [routes[2]!, routes[3]!];
    expect(Math.hypot(...Object.values(failure.points[6]).map(Number) as [number, number])).toBeGreaterThan(
      Math.hypot(...Object.values(timeout.points[6]).map(Number) as [number, number]) + 40,
    );
  });

  it('survives an empty one', () => {
    expect(cycleToSvg({ type: 'cycle', nodes: [], edges: [] })).toMatch(/^<svg.*<\/svg>$/);
  });
});

describe('modern look', () => {
  it('uses strong outlines, and keeps colors the author chose', async () => {
    const r = await renderDiagram('flowchart LR\nA[One] --> B[Two]\nstyle B fill:#fff,stroke:#334', { look: 'modern' });
    if (!r.ok) throw new Error(r.error);
    expect(r.output).toContain('fill="#edebfc" stroke="#605b98" stroke-width="2"');
    expect(r.output).toContain('fill="#fff" stroke="#334" stroke-width="2"');
  });
});
