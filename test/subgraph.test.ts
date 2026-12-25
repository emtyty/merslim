import { describe, expect, it } from 'vitest';
import { flowchartToSvg } from '../src/utils/diagrams/convenience';
import { layoutFlowchart } from '../src/utils/diagrams/layout/dagreLayout';
import {
  computeSubgraphBoxes,
  estimateTextWidth,
  flattenSubgraphs,
  flowchartNodeSize,
  subgraphTitleWidth,
  wrapText,
  type BBox,
} from '../src/utils/diagrams/layout/flowchartGeometry';
import { parseFlowchart } from '../src/utils/diagrams/parser';
import type { FlowchartIR, NodeIR, NodeKind, SubgraphIR } from '../src/utils/diagrams/types';

const FAN_LABEL = 'DOMAIN - SỬA 4 file: hàm đổi ngày, TenantSetting, interface, mã lỗi';

function geometry(ir: FlowchartIR) {
  const { nodePositions, width, height } = layoutFlowchart(ir);
  const nodes = new Map<string, BBox>(
    ir.nodes.map((n) => [n.id, { ...nodePositions.get(n.id)!, ...flowchartNodeSize(n) }]),
  );
  return { nodes, frames: computeSubgraphBoxes(ir, nodes), width, height };
}

function overlaps(a: BBox, b: BBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function contains(outer: BBox, inner: BBox): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

const frameCount = (svg: string) => (svg.match(/class="subgraph"/g) ?? []).length;
const edgeCount = (svg: string) => (svg.match(/marker-end=/g) ?? []).length;
const header = (line: string) => parseFlowchart(`flowchart LR\n${line}\nA[x]\nend`);

describe('subgraph parsing', () => {
  it.each([
    ['subgraph app [Application layer]', 'app', 'Application layer'],
    ['subgraph dom["Domain layer"]', 'dom', 'Domain layer'],
    ['subgraph "Tầng ứng dụng"', 'Tầng ứng dụng', 'Tầng ứng dụng'],
    ['subgraph Tầng ứng dụng', 'Tầng ứng dụng', 'Tầng ứng dụng'],
    ['subgraph tầng["Ứng dụng [v2]"]', 'tầng', 'Ứng dụng [v2]'],
    ['subgraph solo', 'solo', 'solo'],
  ])('%s', (line, id, label) => {
    const ir = header(line);
    expect(ir.subgraphs).toEqual([{ id, label }]);
    expect(ir.nodes).toHaveLength(1);
    expect(ir.nodes[0].subgraph).toBe(id);
  });

  it('keeps nested subgraphs under their parent', () => {
    const ir = parseFlowchart(`flowchart LR
      subgraph outer [Outer]
        subgraph inner [Inner]
          A[x]
        end
        B[y]
      end`);
    expect(ir.subgraphs).toEqual([
      { id: 'outer', label: 'Outer', subgraphs: [{ id: 'inner', label: 'Inner' }] },
    ]);
    expect(ir.nodes.map((n) => n.subgraph)).toEqual(['inner', 'outer']);
  });

  it('assigns nodes that were first mentioned outside the subgraph', () => {
    const ir = parseFlowchart(`flowchart LR
      A --> B
      subgraph one
        A
      end
      subgraph two
        B --> A
      end`);
    expect(ir.nodes.map((n) => [n.id, n.subgraph])).toEqual([['A', 'one'], ['B', 'two']]);
  });

  it('does not close the subgraph on a node called End', () => {
    const ir = parseFlowchart(`flowchart LR
      subgraph g
        End[Finish]
        A[x]
      end
      B[y]`);
    expect(ir.nodes.map((n) => n.subgraph)).toEqual(['g', 'g', undefined]);
  });

  it('keeps two subgraphs with the same title apart', () => {
    const ir = parseFlowchart(`flowchart LR
      subgraph "Layer"
        A[x]
      end
      subgraph "Layer"
        B[y]
      end`);
    expect(ir.subgraphs?.map((sg) => sg.label)).toEqual(['Layer', 'Layer']);
    expect(ir.nodes[0].subgraph).not.toBe(ir.nodes[1].subgraph);
  });

  it('keeps a labelled node that shares its name with the subgraph', () => {
    const ir = parseFlowchart(`flowchart LR
      subgraph API
        API[Gateway] --> B
      end`);
    expect(ir.nodes.map((n) => n.label)).toEqual(['Gateway', 'B']);
    expect(frameCount(flowchartToSvg(ir))).toBe(1);
  });
});

describe('hostile subgraph input', () => {
  it('parses long whitespace runs in linear time', () => {
    const start = performance.now();
    parseFlowchart(`flowchart LR\nsubgraph${' '.repeat(50_000)}\u2028x\nend`);
    parseFlowchart(`flowchart LR\nsubgraph a${' '.repeat(50_000)}x\nend`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('renames a subgraph without clashing with an existing id', () => {
    const ir = parseFlowchart(`flowchart LR
      subgraph API
        subgraph API#group
          API[Gateway]
        end
      end`);
    const ids = flattenSubgraphs(ir.subgraphs).map((sg) => sg.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(frameCount(flowchartToSvg(ir))).toBe(2);
  });

  it('survives a hand-built IR where a subgraph contains itself', () => {
    const sg: SubgraphIR = { id: 'a', label: 'A' };
    sg.subgraphs = [sg];
    const ir: FlowchartIR = {
      type: 'flowchart',
      direction: 'LR',
      nodes: [{ id: 'n', label: 'N', kind: 'plain', subgraph: 'a' }],
      edges: [],
      subgraphs: [sg],
    };
    expect(frameCount(flowchartToSvg(ir))).toBe(1);
  });
});

describe('subgraph rendering', () => {
  const ir = parseFlowchart(`flowchart LR
    subgraph app ["Tầng ứng dụng"]
      A[${FAN_LABEL}]
      B[Short]
    end
    subgraph dom [Domain layer]
      subgraph inner [Inner]
        C[Third]
      end
    end
    A --> C
    B --> dom`);

  it.each([false, true])('draws every frame and title behind the nodes (dark=%s)', (dark) => {
    const svg = flowchartToSvg(ir, { dark });
    expect(frameCount(svg)).toBe(3);
    for (const title of ['Tầng ứng dụng', 'Domain layer', 'Inner']) expect(svg).toContain(`>${title}</text>`);
    expect(svg.lastIndexOf('class="subgraph"')).toBeLessThan(svg.indexOf('marker-end='));
    expect(svg.lastIndexOf('class="subgraph"')).toBeLessThan(svg.indexOf('>Short<'));
    expect(svg.indexOf('>Domain layer<')).toBeLessThan(svg.indexOf('>Inner<'));
  });

  it('draws edges that point at a subgraph, including one with only nested nodes', () => {
    expect(edgeCount(flowchartToSvg(ir))).toBe(ir.edges.length);
  });

  it('accepts a link between a node and its own subgraph', () => {
    const own = parseFlowchart('flowchart LR\nsubgraph g\nA[x]\nend\nA --> g');
    expect(() => flowchartToSvg(own)).not.toThrow();
  });

  it('escapes titles', () => {
    const svg = flowchartToSvg(parseFlowchart('flowchart LR\nsubgraph g [<script>&]\nA[x]\nend'));
    expect(svg).toContain('&lt;script&gt;&amp;');
    expect(svg).not.toContain('<script>');
  });

  it('includes frames in the canvas', () => {
    const svg = flowchartToSvg(ir, { padding: 0 });
    const [x, y, w, h] = svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number);
    for (const frame of geometry(ir).frames.values()) {
      expect(contains({ x: x - 1, y: y - 1, width: w + 2, height: h + 2 }, frame)).toBe(true);
    }
  });

  it('draws no frames without subgraphs', () => {
    expect(frameCount(flowchartToSvg(parseFlowchart('flowchart LR\nA --> B')))).toBe(0);
  });

  it.each(['LR', 'TB', 'RL', 'BT'])('makes room for titles wider than their content (%s)', (dir) => {
    const wide = parseFlowchart(`flowchart ${dir}
      subgraph a [A fairly long title for a very small subgraph]
        A[x]
      end
      subgraph b [Another fairly long title for a small subgraph]
        subgraph c [c]
          B[y]
        end
      end
      A --> C[z]
      B --> D[w]`);
    const { nodes, frames } = geometry(wide);
    for (const sg of flattenSubgraphs(wide.subgraphs)) {
      expect(frames.get(sg.id)!.width).toBeGreaterThanOrEqual(subgraphTitleWidth(sg.label));
    }
    expect(overlaps(frames.get('a')!, frames.get('b')!)).toBe(false);
    for (const id of ['C', 'D']) {
      for (const f of frames.values()) expect(overlaps(f, nodes.get(id)!)).toBe(false);
    }
  });

  it.each(['LR', 'TB'])('separates layered frames from each other and from outside nodes (%s)', (dir) => {
    const layered = parseFlowchart(`flowchart ${dir}
      subgraph worker [Worker]
        W1 & W2 --> A1
      end
      subgraph application [Application]
        A1[${FAN_LABEL}] --> A2
        A3
      end
      subgraph infra [Infrastructure]
        I1 & I2
      end
      W2 --> A3
      A2 --> I1
      A3 --> I2 --> DB[(Workflow DB)]`);
    const { nodes, frames } = geometry(layered);
    const list = [...frames];
    for (const [id, frame] of list) {
      for (const [other, otherFrame] of list) if (id !== other) expect(overlaps(frame, otherFrame)).toBe(false);
      for (const n of layered.nodes) {
        const box = nodes.get(n.id)!;
        expect(n.subgraph === id ? contains(frame, box) : !overlaps(frame, box)).toBe(true);
      }
    }
  });
});

describe('flowchartNodeSize', () => {
  const size = (label: string, kind: NodeKind = 'process') =>
    flowchartNodeSize({ id: 'n', label, kind } as NodeIR);

  it('fits the wrapped lines instead of the whole label', () => {
    const { width } = size(FAN_LABEL);
    const widest = Math.max(...wrapText(FAN_LABEL, 24).map((l) => estimateTextWidth(l, 13)));
    expect(width).toBeGreaterThan(widest);
    expect(width).toBeLessThanOrEqual(230); // was 320
  });

  it('keeps short nodes small', () => {
    expect(size('Short').width).toBe(96); // was 160
  });

  it('grows with a long word that cannot wrap', () => {
    const word = 'WorkspaceTimezoneServiceImplementationFactoryProvider';
    expect(size(word).width).toBeGreaterThan(estimateTextWidth(word, 13));
  });

  it('grows with the number of lines', () => {
    expect(size('a<br/>b<br/>c').height).toBeGreaterThan(size('a').height);
    expect(size('a<br/>b<br/>c<br/>d', 'queue').height).toBeGreaterThan(size('a', 'queue').height);
  });

  it('measures accented letters like their base letter', () => {
    expect(estimateTextWidth('đổi ngày SỬA', 13)).toBeCloseTo(estimateTextWidth('đoi ngay SUA', 13));
  });

  it('is what the builder draws and the layout reserves', () => {
    const ir = parseFlowchart(`flowchart TB\nA[${FAN_LABEL}]\nB[${FAN_LABEL}]`);
    const { width, height } = flowchartNodeSize(ir.nodes[0]);
    expect(flowchartToSvg(ir)).toContain(`width="${width}" height="${height}" rx="10"`);
    const { nodes } = geometry(ir);
    expect(overlaps(nodes.get('A')!, nodes.get('B')!)).toBe(false);
  });
});
