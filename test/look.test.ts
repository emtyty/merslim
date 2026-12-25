import { describe, expect, it } from 'vitest';
import { renderDiagram } from '../src/utils/diagrams/convenience';
import { layoutFlowchart } from '../src/utils/diagrams/layout/dagreLayout';
import { flowchartNodeSize } from '../src/utils/diagrams/layout/flowchartGeometry';
import { parseFlowchart } from '../src/utils/diagrams/parser';
import type { DiagramLook } from '../src/utils/diagrams/types';
import { COMPAT_CORPUS } from './compatCorpus';

async function draw(source: string, look?: DiagramLook, dark = false): Promise<string> {
  const r = await renderDiagram(source, { look, dark });
  if (!r.ok) throw new Error(r.error);
  return r.output;
}

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');
const texts = (svg: string) => [...parse(svg).querySelectorAll('text')].map((t) => t.textContent);

describe.each(['sketch', 'technical'] as const)('%s look', (look) => {
  it.each(COMPAT_CORPUS.map((e) => [e.name, e.source]))('draws the same content: %s', async (_name, source) => {
    for (const dark of [false, true]) {
      const svg = await draw(source, look, dark);
      expect(parse(svg).querySelector('parsererror')).toBeNull();
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      const plain = await draw(source, 'default', dark);
      expect(texts(svg)).toEqual(texts(plain));
      const arrows = (s: string) => s.match(/marker-end/g)?.length;
      expect(arrows(svg)).toBe(arrows(plain));
    }
  });
});

describe('technical look', () => {
  it.each(COMPAT_CORPUS.map((e) => [e.name, e.source]))('uses grays only: %s', async (_name, source) => {
    for (const dark of [false, true]) {
      const svg = await draw(source, 'technical', dark);
      for (const [, r, g, b] of svg.matchAll(/(?:fill|stroke)="#(..)(..)(..)"/g)) expect([g, b]).toEqual([r, r]);
      expect(svg).not.toMatch(/(?:fill|stroke)="(?!#|none|rgba\((\d+),\1,\1,|url\()/);
    }
  });

  it('keeps critical gantt tasks apart from the others', async () => {
    const svg = await draw('gantt\nA :crit, 2026-01-01, 1d\nB :2026-01-02, 1d\nC :done, 2026-01-03, 1d', 'technical');
    const bars = [...svg.matchAll(/<rect [^>]*fill="(#\w+)" stroke=/g)].map((m) => m[1]);
    expect(new Set(bars).size).toBe(3);
  });

  it.each(['LR', 'TB', 'RL', 'BT'])('runs edges at right angles, clear of nodes and each other (%s)', (dir) => {
    const ir = parseFlowchart(`flowchart ${dir}
      A[Draft] --> B{Review ok?}
      B -->|changes requested| A
      B -->|approved| C[Merge] --> D{Tests pass?}
      D -->|no| A
      D -->|yes| E[A much wider deploy step]
      A --> E
      B --> E
      A --> A
      X --> Y`);
    const { nodePositions, edgeRoutes } = layoutFlowchart(ir, { rightAngles: true });
    const runs: { edge: number; vertical: boolean; at: number; lo: number; hi: number }[] = [];
    ir.edges.forEach((e, i) => {
      const { points } = edgeRoutes[i]!;
      for (let k = 1; k < points.length; k++) {
        const [p, q] = [points[k - 1], points[k]];
        const [dx, dy] = [Math.abs(p.x - q.x), Math.abs(p.y - q.y)];
        expect(Math.min(dx, dy)).toBeLessThan(1);
        const vertical = dy > dx;
        const ends = vertical ? [p.y, q.y] : [p.x, q.x];
        runs.push({ edge: i, vertical, at: vertical ? p.x : p.y, lo: Math.min(...ends), hi: Math.max(...ends) });
        for (const node of ir.nodes) {
          if (node.id === e.source || node.id === e.target) continue;
          const box = { ...nodePositions.get(node.id)!, ...flowchartNodeSize(node) };
          const apart =
            Math.max(p.x, q.x) <= box.x || Math.min(p.x, q.x) >= box.x + box.width ||
            Math.max(p.y, q.y) <= box.y || Math.min(p.y, q.y) >= box.y + box.height;
          expect(apart, `${e.source}>${e.target} crosses ${node.id}`).toBe(true);
        }
      }
    });
    for (const a of runs) {
      for (const b of runs) {
        if (a.edge >= b.edge || a.vertical !== b.vertical || Math.abs(a.at - b.at) > 1) continue;
        expect(Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo), `edges ${a.edge} and ${b.edge} overlap`).toBeLessThan(2);
      }
    }
  });
});

describe('choosing a look', () => {
  const body = 'flowchart LR\nA --> B';
  it('draws the same sketch every time', async () => {
    expect(await draw(body, 'sketch')).toBe(await draw(body, 'sketch'));
    expect(await draw(body, 'sketch')).not.toBe(await draw(body));
  });

  it.each([
    ['frontmatter', `---\nconfig:\n  look: sketch\n---\n${body}`],
    ['the mermaid name', `---\nconfig:\n  look: handDrawn\n---\n${body}`],
    ['an init block', `%%{init: {"look": "handDrawn"}}%%\n${body}`],
  ])('reads it from %s', async (_name, source) => {
    expect(await draw(source)).toBe(await draw(body, 'sketch'));
    expect(await draw(source, 'default')).toBe(await draw(body)); // an option wins
  });

  it('ignores looks it does not know', async () => {
    expect(await draw(`---\nconfig:\n  look: neon\n---\n${body}`)).toBe(await draw(body));
  });
});
