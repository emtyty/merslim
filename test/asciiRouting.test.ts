import { describe, expect, it } from 'vitest';
import { buildFlowchartAscii } from '../src/utils/diagrams/asciiBuilders';
import { AsciiCanvas } from '../src/utils/diagrams/ascii/canvas';
import { routeEdges } from '../src/utils/diagrams/ascii/router';
import { displayWidth, padRight, truncate } from '../src/utils/diagrams/ascii/textWidth';
import { sourceToAscii } from '../src/utils/diagrams/asciiSource';
import { layoutFlowchartAscii } from '../src/utils/diagrams/ascii/gridLayout';
import { parseToIR } from '../src/utils/diagrams/parser';
import type { FlowDirection, FlowchartIR } from '../src/utils/diagrams/types';

const draw = async (source: string) => `\n${await sourceToAscii(source)}\n`;

describe('text width', () => {
  it('counts terminal columns', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('日本')).toBe(4);
    expect(displayWidth('한글')).toBe(4);
    expect(displayWidth('Xin chào')).toBe(8);
    expect(displayWidth('Xin chào'.normalize('NFD'))).toBe(8);
    expect(displayWidth('🚀')).toBe(2);
    expect(displayWidth('👨‍👩‍👧')).toBe(2);
    expect(displayWidth('─●★')).toBe(3);
  });

  it('pads and cuts by columns, not characters', () => {
    expect(padRight('日本', 6)).toBe('日本  ');
    expect(truncate('日本語', 6)).toBe('日本語');
    expect(truncate('日本語', 5)).toBe('日本…');
    expect(truncate('日本語', 4)).toBe('日…');
  });

  it('blanks the other half when a wide character is partly overwritten', () => {
    for (const [col, expected] of [[0, 'x 本'], [1, ' x本'], [2, '日x']] as const) {
      const canvas = new AsciiCanvas();
      canvas.drawText(0, 0, '日本');
      canvas.put(col, 0, 'x');
      expect(canvas.toString()).toBe(expected);
    }
  });

  it('keeps boxes closed around wide labels', async () => {
    for (const source of [
      'flowchart LR\nA[日本語のラベル] --> B[Xin chào 🚀]',
      'classDiagram\nclass 注文 {\n+合計() int\n}',
      'erDiagram\n顧客 {\nint 番号\n}',
      'sequenceDiagram\nparticipant A as 日本\nA->>B: こんにちは',
    ]) {
      const lines = (await sourceToAscii(source))!.split('\n');
      const top = lines.find((l) => l.includes('┐'))!;
      const bottom = lines.find((l) => l.includes('┘'))!;
      const label = lines.find((l) => /[\u3040-\u9fff]/.test(l))!;
      expect(displayWidth(bottom)).toBe(displayWidth(top));
      expect(displayWidth(label)).toBe(displayWidth(top));
    }
  });
});

describe('edge routing', () => {
  it('forks to branches and brings a loop back beside the boxes', async () => {
    expect(await draw('flowchart TD\nA[Start]-->B{OK?}\nB-->|yes|C[Ship]\nB-->|no|D[Fix]\nD-->A')).toMatchInlineSnapshot(`
      "

           ┌───────┐
           │ Start ◀┐
           └───────┘│
              │     │
              │     │
              │     │
              │     │
         ┌────▼┐    │
         │ OK? │    │
         └─────┘    │
            │       │
            │   no  │
            ├──────┐│
            │ yes  ││
       ┌────▼─┐  ┌─▼───┐
       │ Ship │  │ Fix │
       └──────┘  └─────┘
      "
    `);
  });

  it('separates the two directions between a pair', async () => {
    expect(await draw('stateDiagram-v2\nIdle-->Run: start\nRun-->Idle: stop')).toMatchInlineSnapshot(`
      "

       ┌──────┐ start  ┌─────┐
       │ Idle │────────▶ Run │
       └────▲─┘        └─────┘
            │     stop    │
            └─────────────┘
      "
    `);
  });

  it('draws a self-loop', async () => {
    expect(await draw('flowchart LR\nA[Retry]-->A')).toMatchInlineSnapshot(`
      "

       ┌───────┐
       │ Retry │┐
       └────▲──┘│
            │   │
            └───┘
      "
    `);
  });

  it('keeps dashed edges dashed', async () => {
    expect(await sourceToAscii('flowchart LR\nA -.-> B')).toContain('╌╌╌▶');
  });

  it('connects edges to the frame of a subgraph', async () => {
    expect(await draw('flowchart LR\nsubgraph G[Backend]\nA\nend\nG -->|calls| B')).toMatchInlineSnapshot(`
      "

       ┌─ Backend ─┐
       │           │
       │  ┌─────┐  │  calls   ┌─────┐
       │  │  A  │  │──────────▶  B  │
       │  └─────┘  │          └─────┘
       │           │
       └───────────┘
      "
    `);
  });

  it('keeps labels off the frames they run between', async () => {
    const text = await draw('flowchart TD\nsubgraph L\nA\nend\nsubgraph R [Storage]\nB\nend\nL -->|writes to| R');
    expect(text).toContain(' writes to');
    expect(text).toContain('┌─ Storage ');
  });

  it('reports subgraphs that have nothing to point at', async () => {
    const r = await parseToIR('flowchart TD\nsubgraph O\nsubgraph G\nend\nA\nend\nA --> G');
    expect(r).toMatchObject({ ok: true, warnings: [{ line: 3 }] });
  });

  it('keeps frames apart and points an arrow at every target', () => {
    let seed = 11;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 80; round++) {
      // G0 holds G1; G2 stands alone. Nodes go anywhere, or in no group.
      const groups = ['G0', 'G1', 'G2'];
      const nodes = Array.from({ length: 4 + random(6) }, (_, i) => ({
        id: `n${i}`, label: `n${i}`, kind: 'process' as const, ...(i < 3 ? { subgraph: groups[i] } : random(2) ? { subgraph: groups[random(3)] } : {}),
      }));
      const ids = [...nodes.map((n) => n.id), ...groups];
      const ir: FlowchartIR = {
        type: 'flowchart',
        direction: (['TB', 'BT', 'LR', 'RL'] as FlowDirection[])[round % 4],
        nodes,
        subgraphs: [{ id: 'G0', label: 'Outer', subgraphs: [{ id: 'G1', label: 'Inner' }] }, { id: 'G2', label: 'A longer title' }],
        edges: Array.from({ length: nodes.length }, () => ({ source: ids[random(ids.length)], target: ids[random(ids.length)] })),
      };
      const text = buildFlowchartAscii(ir);
      const { positions, frames } = layoutFlowchartAscii(ir, new Map(nodes.map((n) => [n.id, { width: 7, height: 3 }])));
      const all = new Map([...positions, ...frames]);
      const problems: string[] = [];
      const parent = (id: string) => (id === 'G1' ? 'G0' : nodes.find((n) => n.id === id)?.subgraph);
      const within = (id: string | undefined, group: string): boolean => id !== undefined && (id === group || within(parent(id), group));
      for (const [a, p] of all) {
        for (const [b, q] of all) {
          if (a >= b || within(a, b) || within(b, a)) continue;
          const apart = Math.max(q.col - p.col - p.width, p.col - q.col - q.width, q.row - p.row - p.height, p.row - q.row - q.height);
          if (apart < 1) problems.push(`${a} touches ${b}`);
        }
      }
      const lines = text.split('\n');
      for (const title of [' Outer ', ' Inner ', ' A longer title ']) expect(text).toContain(title);
      for (const { target } of ir.edges) {
        const { col, row, width, height } = all.get(target)!;
        const border = [lines[row].slice(col, col + width), lines[row + height - 1].slice(col, col + width)];
        for (let r = row; r < row + height; r++) border.push(lines[r][col], lines[r][col + width - 1]);
        if (!/[▶◀▲▼]/.test(border.join(''))) problems.push(`no arrow to ${target}`);
      }
      expect(problems, text).toEqual([]);
    }
  }, 20_000);

  it.each([
    ['many edges', 60, 20],
    ['a huge canvas', 120, 40],
  ])('limits its work on %s', (_, stepCol, stepRow) => {
    const canvas = new AsciiCanvas();
    const boxes = Array.from({ length: 300 }, (_, i) => ({ col: 1 + (i % 20) * stepCol, row: 1 + Math.floor(i / 20) * stepRow, width: 9, height: 3 }));
    for (const b of boxes) canvas.drawBox(b.col, b.row, b.width, b.height);
    const edges = Array.from({ length: 900 }, (_, i) => ({ from: boxes[(i * 7) % 300], to: boxes[(i * 131 + 5) % 300] }));
    const start = performance.now();
    routeEdges(canvas, boxes, edges, 'TB');
    expect(performance.now() - start).toBeLessThan(15_000);
    const lines = canvas.toString().split('\n');
    for (const { to } of edges) {
      const border = [to.row, to.row + 1, to.row + 2].map((r) => lines[r].slice(to.col, to.col + to.width)).join('');
      expect(border).toMatch(/[▶◀▲▼]/);
    }
  }, 20_000);

  it('keeps nested frames on whole cells', () => {
    for (let extra = 0; extra < 6; extra++) {
      const nodes = [
        { id: 'a', label: 'a', kind: 'process' as const, subgraph: 'I' },
        { id: 'b', label: 'b', kind: 'process' as const, subgraph: 'O' },
      ];
      const ir: FlowchartIR = {
        type: 'flowchart',
        direction: 'TB',
        nodes,
        subgraphs: [{ id: 'O', label: 'O', subgraphs: [{ id: 'I', label: 'a wide title'.padEnd(12 + extra, '!') }] }],
        edges: [{ source: 'O', target: 'O' }], // side by side: O spans from I to b
      };
      const { frames } = layoutFlowchartAscii(ir, new Map(nodes.map((n) => [n.id, { width: 7, height: 3 }])));
      for (const { col, row, width, height } of frames.values()) {
        expect([col, row, width, height].every(Number.isInteger), JSON.stringify([col, row, width, height])).toBe(true);
      }
    }
  });

  it('cuts very long labels', () => {
    const text = buildFlowchartAscii({ type: 'flowchart', direction: 'TB', nodes: [{ id: 'a', label: 'x'.repeat(5000), kind: 'process' }], edges: [] });
    expect(text.split('\n')[1].length).toBeLessThan(220);
    expect(text).toMatch(/x… ?│/);
  });

  it('never draws through a box, whatever the graph', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round++) {
      const count = 3 + random(8);
      const ir: FlowchartIR = {
        type: 'flowchart',
        direction: (['TB', 'BT', 'LR', 'RL'] as FlowDirection[])[round % 4],
        nodes: Array.from({ length: count }, (_, i) => ({ id: `n${i}`, label: `node${i}`, kind: 'process' })),
        edges: Array.from({ length: count + random(count) }, () => ({ source: `n${random(count)}`, target: `n${random(count)}`, ...(random(3) ? {} : { label: 'go' }) })),
      };
      const text = buildFlowchartAscii(ir);
      const lines = text.split('\n');
      for (const { label } of ir.nodes) {
        const row = lines.findIndex((l) => l.includes(` ${label} `));
        expect(row, `${label} missing in\n${text}`).toBeGreaterThan(0);
        const left = lines[row].indexOf(label) - 2;
        const width = label.length + 4;
        const part = (r: number) => lines[r].slice(left, left + width);
        expect(part(row - 1), text).toMatch(/^┌[─▼]+┐$/);
        expect(part(row), text).toMatch(/^[│▶] \w+ [│◀]$/);
        expect(part(row + 1), text).toMatch(/^└[─▲]+┘$/);
      }
      const drawn = (text.match(/ go(?![a-z])|go /g) ?? []).length;
      expect(drawn > 0, text).toBe(ir.edges.some((e) => e.label));
    }
  });
});
