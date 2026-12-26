import { describe, expect, it } from 'vitest';
import { buildFlowchartAscii } from '../src/utils/diagrams/asciiBuilders';
import { AsciiCanvas } from '../src/utils/diagrams/ascii/canvas';
import { displayWidth, padRight, truncate } from '../src/utils/diagrams/ascii/textWidth';
import { sourceToAscii } from '../src/utils/diagrams/asciiSource';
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
                           │ Start ◀─────┐
                           └───────┘     │
                               │         │
                               │         │
                      ┌────────┘         │
                      │                  │
                  ┌───▼─┐                │
                  │ OK? │                │
                  └─────┘                │
                     │                   │
               yes   │         no        │
            ┌────────┴──────────────────┐│
            │                           ││
       ┌────▼─┐                       ┌─▼───┐
       │ Ship │                       │ Fix │
       └──────┘                       └─────┘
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
