import { describe, expect, it } from 'vitest';
import { renderDiagram } from '../src/utils/diagrams/convenience';
import { layoutFlowchart } from '../src/utils/diagrams/layout/dagreLayout';
import { flowchartNodeSize, type BBox } from '../src/utils/diagrams/layout/flowchartGeometry';
import { parseFlowchart } from '../src/utils/diagrams/parser';
import { COMPAT_CORPUS } from './compatCorpus';

/** Sample every cubic segment of a path. */
function sample(d: string): { x: number; y: number }[] {
  const nums = d.match(/-?[\d.]+/g)!.map(Number);
  let [x0, y0] = nums;
  const out = [{ x: x0, y: y0 }];
  for (let i = 2; i < nums.length; i += 6) {
    const [x1, y1, x2, y2, x3, y3] = nums.slice(i, i + 6);
    for (let t = 0.05; t <= 1.001; t += 0.05) {
      const u = 1 - t;
      out.push({
        x: u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
        y: u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3,
      });
    }
    [x0, y0] = [x3, y3];
  }
  return out;
}

const inside = (b: BBox, p: { x: number; y: number }) =>
  p.x > b.x + 1 && p.x < b.x + b.width - 1 && p.y > b.y + 1 && p.y < b.y + b.height - 1;

describe('edge routing', () => {
  it.each(['LR', 'TB', 'RL', 'BT'])('keeps edges out of unrelated nodes (%s)', (dir) => {
    const ir = parseFlowchart(`flowchart ${dir}
      A[Draft] --> B{Review ok?}
      B -->|changes requested| A
      B -->|approved| C[Merge] --> D{Tests pass?}
      D -->|no| A
      D -->|yes| E[Deploy]
      A --> E
      B --> E`);
    const { nodePositions, edgeRoutes } = layoutFlowchart(ir);
    ir.edges.forEach((e, i) => {
      const route = edgeRoutes[i]!;
      expect(route.d).toMatch(/^M [^Q]*$/); // smooth, never doubling back
      for (const node of ir.nodes) {
        if (node.id === e.source || node.id === e.target) continue;
        const box = { ...nodePositions.get(node.id)!, ...flowchartNodeSize(node) };
        expect(sample(route.d).some((p) => inside(box, p)), `${e.source}>${e.target} crosses ${node.id}`).toBe(false);
      }
    });
  });

  it('separates the two directions between a pair of nodes', () => {
    const { edgeRoutes } = layoutFlowchart(parseFlowchart('flowchart LR\nA -->|there| B\nB -->|back| A'));
    const [a, b] = edgeRoutes.map((r) => r!);
    expect(Math.abs(a.label.y - b.label.y)).toBeGreaterThan(16);
    expect(a.points[0].y).not.toBe(b.points[b.points.length - 1].y);
  });

  it('draws self-loops', () => {
    const { edgeRoutes } = layoutFlowchart(parseFlowchart('flowchart TB\nA -->|again| A'));
    expect(edgeRoutes[0]!.points[1].x).toBeGreaterThan(edgeRoutes[0]!.points[0].x + 20);
  });

  it('does not draw invisible links', async () => {
    const r = await renderDiagram('flowchart LR\nA ~~~ B');
    expect(r.ok && r.output).not.toContain('marker-end');
  });
});

describe('renderDiagram', () => {
  it.each(COMPAT_CORPUS.map((e) => [e.name, e] as const))('%s', async (_name, entry) => {
    for (const format of ['svg', 'ascii'] as const) {
      const r = await renderDiagram(entry.source, { format });
      expect(r.ok, r.ok ? '' : r.error).toBe(true);
      if (!r.ok) continue;
      expect(r.output).not.toMatch(/NaN|undefined|Infinity/);
      if (format === 'svg') {
        const doc = new DOMParser().parseFromString(r.output, 'image/svg+xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(doc.documentElement.tagName).toBe('svg');
      }
    }
  });

  it('shows the frontmatter title and escapes it', async () => {
    const r = await renderDiagram('---\ntitle: A <b> $& c\n---\nflowchart LR\nA --> B');
    expect(r.ok && r.output).toContain('>A &lt;b&gt; $&amp; c</text>');
  });

  it('escapes author styles and labels in every graph type', async () => {
    const evil = '<script>alert(1)</script>';
    for (const source of [
      `flowchart LR\nA["${evil}"] -->|"${evil}"| B\nstyle A fill:"/><script>`,
      `sequenceDiagram\nparticipant A as ${evil}\nloop ${evil}\nA->>B: ${evil}\nend\nNote over A: ${evil}`,
      `stateDiagram-v2\nstate "${evil}" as s\ns --> t : ${evil}`,
      `classDiagram\nclass A["${evil}"]\nA "${evil}" --> B : ${evil}`,
      `erDiagram\nA ||--o{ B : "${evil}"`,
      `mindmap\n  root["${evil}"]`,
    ]) {
      const r = await renderDiagram(source);
      expect(r.ok && r.output).toContain('&lt;script&gt;');
      expect(r.ok && r.output).not.toContain('<script');
    }
  });
});
