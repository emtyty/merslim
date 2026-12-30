import { describe, expect, it } from 'vitest';
import { highlightLabels, renderDiagram } from '../src/utils/diagrams/convenience';
import { layoutFlowchart } from '../src/utils/diagrams/layout/dagreLayout';
import { flowchartNodeSize } from '../src/utils/diagrams/layout/flowchartGeometry';
import { parseFlowchart, parseToIR } from '../src/utils/diagrams/parser';
import { DIAGRAM_LOOKS, contrast, parseColor } from '../src/utils/diagrams/look';
import { NOVA_SERIES, novaRoles } from '../src/utils/diagrams/nova';
import { DEFAULT_ACCENT, brandFor, sliceFills } from '../src/utils/diagrams/presentation';
import type { DiagramLook } from '../src/utils/diagrams/types';
import { COMPAT_CORPUS } from './compatCorpus';

async function draw(source: string, look?: DiagramLook, dark = false): Promise<string> {
  const r = await renderDiagram(source, { look, dark });
  if (!r.ok) throw new Error(r.error);
  return r.output;
}

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');
const texts = (svg: string) => [...parse(svg).querySelectorAll('text')].map((t) => t.textContent);

describe.each(['modern', 'nova', 'sketch', 'technical', 'presentation'] as const)('%s look', (look) => {
  it.each(COMPAT_CORPUS.map((e) => [e.name, e.source]))('draws the same content: %s', async (_name, source) => {
    for (const dark of [false, true]) {
      const svg = await draw(source, look, dark);
      expect(parse(svg).querySelector('parsererror')).toBeNull();
      expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      const plain = await draw(source, 'default', dark);
      // Presentation charts may add value labels, but never drop a text.
      if (look === 'presentation') expect(texts(svg)).toEqual(expect.arrayContaining(texts(plain)));
      else expect(texts(svg)).toEqual(texts(plain));
      const arrows = (s: string) => s.match(/marker-end/g)?.length;
      expect(arrows(svg)).toBe(arrows(plain));
    }
  });
});

describe('nova look', () => {
  const PURPLE = /#7440d5|#956cf8/;
  const nova = async (source: string, highlight?: string, dark = false) => {
    const r = await renderDiagram(source, { look: 'nova', highlight, dark });
    if (!r.ok) throw new Error(r.error);
    return r.output;
  };
  const flow = 'flowchart LR\nA[One] --> B{Two}\nB --> C[(Three)]\nB --> D((Four))';

  it('keeps the accent for what is highlighted', async () => {
    for (const dark of [false, true]) {
      expect(await nova(flow, undefined, dark)).not.toMatch(PURPLE);
      expect(await nova(flow, 'One', dark)).toMatch(PURPLE);
      expect(await nova(flow, 'One --> Two', dark)).toMatch(PURPLE);
    }
  });

  it('leaves no color of the other looks behind', async () => {
    const roles = [false, true].flatMap((dark) => Object.values(novaRoles(dark)).flatMap((r) => (typeof r === 'string' ? [r] : [r.fill, r.text])));
    for (const { source } of COMPAT_CORPUS) {
      if (/style|classDef|fill:|:::/.test(source)) continue; // colors of the author
      for (const dark of [false, true]) {
        for (const [, c] of (await nova(source, undefined, dark)).matchAll(/(?:fill|stroke)="(#[^"]*|rgba[^"]*)"/g)) expect([...roles, ...NOVA_SERIES]).toContain(c);
      }
    }
  });

  it('leaves colors of the author alone', async () => {
    // Also those that a builder uses for something else.
    const svg = await nova(`${flow}\nstyle A fill:#dbeafe,stroke:#3b82f6\nstyle C fill:#1e293b`);
    expect(svg).toMatch(/<rect [^>]*fill="#dbeafe" stroke="#3b82f6"/);
    expect(svg).toMatch(/<path [^>]*fill="#1e293b"/);
  });

  it('marks a chosen bar and point with the accent', async () => {
    const bars = async (highlight?: string) => (await nova('xychart-beta\nx-axis [a, b]\nbar [1, 2]', highlight)).split('fill="#7440d5"').length - 1;
    expect([await bars(), await bars('b')]).toEqual([0, 1]);
    const point = 'quadrantChart\nP: [0.2, 0.3]\nQ: [0.7, 0.8]';
    expect((await nova(point, 'Q')).match(/<circle [^>]*fill="#7440d5"/g)).toHaveLength(1);
  });

  it('gives series white text and a clear line on both canvases', () => {
    for (const c of NOVA_SERIES.map((s) => parseColor(s)!)) {
      expect(contrast(c, parseColor('#ffffff')!)).toBeGreaterThan(4.5);
      for (const dark of [false, true]) expect(contrast(c, parseColor(novaRoles(dark).content)!)).toBeGreaterThan(3);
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

describe('presentation look', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05];
    return Math.max(x, y) / Math.min(x, y);
  };
  const flow = 'flowchart LR\nA[One] --> B{Two}\nB --> C[(Three)]\nB --> D((Four))';
  const present = async (source: string, accent?: string, dark = false) => {
    const r = await renderDiagram(source, { look: 'presentation', accent, dark });
    if (!r.ok) throw new Error(r.error);
    return r.output;
  };

  it.each(['#0f4c81', '#7c3aed', 'orange', 'yellow', '#777', 'black', 'white'])('keeps text readable on %s', async (accent) => {
    for (const dark of [false, true]) {
      const { tints, highlight, danger, neutral, soft, softHighlight, series, ink } = brandFor(accent, dark);
      for (const s of [...tints, highlight, danger, neutral, soft, softHighlight]) expect(contrast(s.fill, s.text)).toBeGreaterThan(4.5);
      const canvas = dark ? '#0f172a' : '#ffffff';
      expect(contrast(ink, canvas)).toBeGreaterThan(4.4);
      expect(contrast(tints[0].fill, canvas)).toBeGreaterThan(1.5);
      for (const c of series) expect(contrast(c, canvas)).toBeGreaterThan(2.3);
      expect(new Set(series).size).toBe(series.length);
    }
  });

  it('uses the accent as it is given', async () => {
    expect(await present(flow, '#0F4C81')).toContain('fill="#0f4c81"');
    expect(await present(flow)).toContain(`fill="${DEFAULT_ACCENT}"`);
  });

  it('leaves colors of the author alone', async () => {
    const svg = await present(`${flow}\nstyle A fill:#fde68a,stroke:#dc2626\nstyle D fill:#123456`);
    expect(svg).toMatch(/<rect [^>]*fill="#fde68a" stroke="#dc2626"/);
    expect(svg).toMatch(/<circle [^>]*fill="#123456" stroke="#123456"/);
  });

  it.each([
    ['frontmatter', `---\nconfig:\n  look: presentation\n  accent: "#0b6e4f"\n---\n${flow}`],
    ['frontmatter without quotes', `---\nconfig:\n  look: presentation\n  accent: #0b6e4f\n---\n${flow}`],
    ['an init block', `%%{init: {"look": "presentation", "accent": "#0b6e4f"}}%%\n${flow}`],
  ])('reads the accent from %s', async (_name, source) => {
    const r = await renderDiagram(source);
    expect(r).toMatchObject({ ok: true, warnings: [], output: await present(flow, '#0b6e4f') });
    expect(await present(source, '#7c3aed')).toBe(await present(flow, '#7c3aed')); // an option wins
  });

  it('reports an accent that is not a color', async () => {
    expect(await renderDiagram(`---\nconfig:\n  accent: "url(#x)"\n---\n${flow}`)).toMatchObject({ ok: true, warnings: [{ line: 3 }] });
    expect(await renderDiagram(flow, { accent: '"><script>' })).toMatchObject({ ok: false });
  });

  it('does not touch the other looks', async () => {
    const r = await renderDiagram(flow, { accent: '#7c3aed' });
    expect(r.ok && r.output).toBe(await draw(flow));
  });

  it('labels bars and highlights the largest', async () => {
    const chart = (values: string, more = '') => present(`xychart-beta\nx-axis [a, b, c]\nbar [${values}]${more}`);
    const highlight = brandFor(undefined, false).highlight.fill;
    const bars = (svg: string) => [...svg.matchAll(/<\/title><path [^>]*fill="(#\w+)"/g)].map((m) => m[1] === highlight);
    const svg = await chart('1200, 3100, 700');
    expect(bars(svg)).toEqual([false, true, false]);
    expect(texts(svg)).toEqual(expect.arrayContaining(['1,200', '3,100', '700']));
    expect(bars(await chart('5, 9, 9'))).toEqual([false, false, false]); // no single largest
    expect(bars(await chart('5, 9, 7', '\nline [1, 2, 3]'))).toEqual([false, false, false]);
  });

  describe('choosing the highlight', () => {
    const HIGHLIGHT = brandFor(undefined, false).highlight.fill;
    const funnel = 'xychart-beta\nx-axis [Lead, "Won deals", Lost]\nbar [400, 40, 90]';
    const pie = 'pie\n"Ads": 60\n"Events": 30\n"Tools": 10';
    const render = async (source: string, highlight?: string) => {
      const r = await renderDiagram(source, { look: 'presentation', highlight });
      if (!r.ok) throw new Error(r.error);
      const fills = [...r.output.matchAll(/(?:<\/title>|<\/text>|\/>)<path d="M [^>]*?Z" fill="(#\w+)"/g)].map((m) => m[1]);
      return { fills, marked: fills.map((f) => f === HIGHLIGHT), warnings: r.warnings };
    };

    it('marks the bar or slice of that name', async () => {
      expect(await render(funnel, 'won deals')).toMatchObject({ marked: [false, true, false], warnings: [] });
      expect(await render(pie, 'Tools')).toMatchObject({ marked: [false, false, true], warnings: [] });
      const many = `pie\n${[9, 8, 7, 6, 5, 4, 3, 2].map((v, i) => `"S${i}": ${v}`).join('\n')}`;
      expect((await render(many, 'S6')).marked.map(Number)).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
    });

    it('finds values on a numeric axis', async () => {
      expect(await render('xychart-beta\nx-axis 2021 --> 2023\nbar [5, 9, 7]', '2023')).toMatchObject({ marked: [false, false, true], warnings: [] });
    });

    it('can be turned off, unless that is a label', async () => {
      expect(await render(funnel, 'none')).toMatchObject({ marked: [false, false, false], warnings: [] });
      expect(await render(pie, 'none')).toMatchObject({ marked: [false, false, false], warnings: [] });
      expect(await render('pie\n"None": 1\n"Some": 5\n"All": 3', 'none')).toMatchObject({ marked: [true, false, false] });
    });

    it('fades the other bars when there are several series', async () => {
      const source = 'xychart-beta\nx-axis [a, b]\nbar [5, 9]\nbar [4, 3]\nline [1, 2]';
      const [before, after] = [(await render(source)).fills, (await render(source, 'b')).fills];
      expect(before).toHaveLength(4);
      expect(after.map((f, i) => f === before[i])).toEqual([false, true, false, true]);
      expect((await render(source, 'none')).fills).toEqual(before);
    });

    it.each([
      ['frontmatter', `---\nconfig:\n  look: presentation\n  highlight: Won deals\n---\n${funnel}`],
      ['an init block', `%%{init: {"look": "presentation", "highlight": "Won deals"}}%%\n${funnel}`],
    ])('reads it from %s', async (_name, source) => {
      expect(await render(source)).toMatchObject({ marked: [false, true, false], warnings: [] });
      expect((await render(source, 'Lost')).marked).toEqual([false, false, true]); // an option wins
    });

    it('warns when nothing can be highlighted', async () => {
      expect(await render(funnel, 'Wno')).toMatchObject({ marked: [false, false, false], warnings: [{ line: 1 }] });
      expect((await render(`---\nconfig:\n  highlight: Wno\n---\n${funnel}`)).warnings).toMatchObject([{ line: 3 }]);
      expect((await render(flow, 'Nine')).warnings).toHaveLength(1);
      expect((await render('xychart-beta\nx-axis [a, b]\nline [1, 2]', 'a')).warnings).toHaveLength(1);
    });
  });

  describe('highlighting several things, in every look', () => {
    const order = 'flowchart LR\nO[Order] --> P[Pay] --> S[Ship]\nO --> R[Reserve] --> S\nP --> X[Refund]\nS --> X\nO --> S';
    const show = async (source: string, highlight?: string | string[], look: DiagramLook = 'default', dark = false) => {
      const r = await renderDiagram(source, { look, highlight, dark });
      if (!r.ok) throw new Error(r.error);
      return r;
    };
    /** Number of lines by width: those of a path are thicker. */
    const lines = (svg: string) => {
      const widths = [...svg.matchAll(/<path [^>]*stroke-width="([\d.]+)"[^>]*marker-end/g)].map((m) => Number(m[1]));
      return { onPath: widths.filter((w) => w > 1.5).length, all: widths.length };
    };
    const messages = async (...args: Parameters<typeof show>) => (await show(...args)).warnings.map((w) => w.message);

    it('follows two paths, and only their lines', async () => {
      const { output, warnings } = await show(order, ['Order --> Pay --> Ship', 'Order --> Reserve --> Ship']);
      expect(warnings).toEqual([]);
      expect(lines(output)).toEqual({ onPath: 4, all: 7 });
      expect([...output.matchAll(/marker-end="url\(#(.*?)\)"/g)].map((m) => m[1]).sort()).toEqual(['arr-faded', 'arr-faded', 'arr-faded', ...Array(4).fill('arr-strong')]);
    });

    it('fills in the steps left out, by the shortest way', async () => {
      const chain = 'flowchart LR\nA --> B --> C --> D\nA --> E --> F --> G --> D';
      expect(lines((await show(chain, 'A --> D')).output).onPath).toBe(3);
      expect(lines((await show(chain, 'A --> F --> D')).output).onPath).toBe(4);
      expect(lines((await show(chain, 'D → A')).output).onPath).toBe(3); // against the arrows
    });

    it('follows loops, parallel lines and cycles', async () => {
      expect(lines((await show('flowchart LR\nA --> A\nA --> B', 'A --> A')).output).onPath).toBe(1);
      expect(lines((await show('flowchart LR\nA -- x --> B\nA -- y --> B\nB --> A', 'A --> B')).output).onPath).toBe(2);
      expect(await messages('flowchart LR\nA --> B --> A\nC --> D', 'A --> D')).toEqual(['Highlight "A --> D": nothing connects "A" to "D"']);
    });

    it('says which entry is wrong, and applies the others', async () => {
      expect(await messages(order, ['Order --> Nope', 'Wno', 'Pay'])).toEqual(['Highlight "Order --> Nope": there is no "Nope" here', 'Highlight "Wno" does not name anything that can be highlighted here']);
      expect((await show(order, ['Wno', 'Pay'])).output).toBe((await show(order, 'Pay')).output);
      expect((await show(order, 'Wno')).output).toBe((await show(order)).output);
      expect(await messages('pie\n"a": 1\n"b": 2', 'a --> b')).toEqual(['Highlight "a --> b" is a path, which this diagram type does not support']);
      expect(await messages('xychart-beta\nx-axis [a, b]\nbar [1, 2]', 'a --> b')).toHaveLength(1);
    });

    it('prefers a label that looks like a path', async () => {
      const { output, warnings } = await show('flowchart LR\nA["x -> y"] --> B', 'x -> y');
      expect(warnings).toEqual([]);
      expect(output).toContain('arr-strong');
    });

    it.each([
      ['a list', '---\nconfig:\n  highlight:\n    # both\n    - Order --> Pay --> Ship\n    - "Order --> Reserve --> Ship" # slow\n---\n'],
      ['brackets', '---\nconfig:\n  highlight: [Order --> Pay --> Ship, "Order --> Reserve --> Ship"]\n---\n'],
      ['brackets over lines', '---\nconfig:\n  highlight: [\n    Order --> Pay --> Ship,\n    Order --> Reserve --> Ship\n  ]\n  look: default\n---\n'],
      ['an init block', '%%{init: {"highlight": ["Order --> Pay --> Ship", "Order --> Reserve --> Ship"], "look": "default"}}%%\n'],
    ])('reads several from %s', async (_name, head) => {
      const { output, warnings } = await show(head + order);
      expect(warnings).toEqual([]);
      expect(output).toBe((await show(order, ['Order --> Pay --> Ship', 'Order --> Reserve --> Ship'])).output);
    });

    it('fades other slices, bars and series', async () => {
      const count = async (source: string, highlight: string | string[]) => {
        const colors = (svg: string) => [...svg.matchAll(/<(?:path|rect)[^>]* fill="(#\w+)"/g)].map((m) => m[1]);
        const [a, b] = [colors((await show(source)).output), colors((await show(source, highlight)).output)];
        return b.filter((c, i) => c !== a[i]).length;
      };
      const pie = 'pie\n"a": 1\n"b": 2\n"c": 3';
      expect(await count(pie, 'a')).toBe(4); // slice and legend, twice
      expect(await count(pie, ['a', 'b'])).toBe(2);
      const bars = 'xychart-beta\nx-axis [x, y, z]\nbar [1, 2, 3]';
      expect(await count(bars, 'y')).toBe(2);
      expect(await count(bars, ['y', 'z'])).toBe(1);
    });

    it('makes a light slice dark in the technical look', async () => {
      expect((await show('pie\n"a": 5\n"b": 2', 'b', 'technical')).output.split('fill="#404040"')).toHaveLength(3);
    });

    it('marks several slices in the presentation look', async () => {
      const amber = brandFor(undefined, false).highlight.fill;
      const { output } = await show('pie\n"a": 1\n"b": 2\n"c": 3', ['a', 'b'], 'presentation');
      expect(output.split(`fill="${amber}"`)).toHaveLength(5);
    });

    it.each(DIAGRAM_LOOKS.flatMap((look) => [false, true].map((dark) => [look, dark] as const)))('works on every diagram: %s, dark %s', async (look, dark) => {
      for (const { source } of COMPAT_CORPUS) {
        const parsed = await parseToIR(source);
        if (!parsed.ok) throw new Error(parsed.error);
        const wanted = highlightLabels(parsed.ir).slice(0, 2);
        const [plain, r] = [await show(source, undefined, look, dark), await show(source, wanted, look, dark)];
        expect(r.warnings).toEqual(plain.warnings);
        expect(r.output).not.toMatch(/class="(?:faded|strong|onpath)"|NaN/);
        const doc = parse(r.output);
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(texts(r.output).sort()).toEqual(texts(plain.output).sort());
        for (const [, id] of r.output.matchAll(/url\(#([^)]*)\)/g)) expect(doc.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
        if (look === 'technical') {
          for (const [, c] of r.output.matchAll(/(?:fill|stroke)="#(\w{6})"/g)) expect([c.slice(0, 2), c.slice(2, 4)]).toEqual([c.slice(2, 4), c.slice(4)]);
        }
      }
    }, 60000);
  });

  describe('highlighting in any diagram', () => {
    const show = async (source: string, highlight?: string, dark = false) => {
      const r = await renderDiagram(source, { look: 'presentation', highlight, dark });
      if (!r.ok) throw new Error(r.error);
      return r;
    };
    /** Fill of each text; faded texts all share one color. */
    const strong = (svg: string) => [...parse(svg).querySelectorAll('text')].filter((t) => t.getAttribute('fill') !== '#475569').map((t) => t.textContent);

    it.each(COMPAT_CORPUS.map((e) => [e.name, e.source]))('works for every label: %s', async (_name, source) => {
      const parsed = await parseToIR(source);
      if (!parsed.ok) throw new Error(parsed.error);
      const plain = await show(source);
      for (const label of highlightLabels(parsed.ir).slice(0, 4)) {
        const r = await show(source, label);
        expect(r.warnings).toEqual(plain.warnings);
        expect(texts(r.output).sort()).toEqual(texts(plain.output).sort());
        const doc = parse(r.output);
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(r.output).not.toContain('class="faded"');
        for (const [, id] of r.output.matchAll(/url\(#([^)]*)\)/g)) expect(doc.querySelectorAll(`[id="${id}"]`)).toHaveLength(1);
      }
      expect((await show(source, 'none')).warnings).toEqual(plain.warnings);
    });

    it.each([
      ['flowchart', 'flowchart LR\nA[One] --> B[Two] --> C[Three]\nC --> D[Four]', 'One', ['One'], ['Two', 'Three', 'Four']],
      ['flowchart by id', 'flowchart LR\nA[One] --> B[Two]', 'b', ['Two'], ['One']],
      ['subgraph', 'flowchart LR\nsubgraph S[Sales]\nA[One] --> B[Two]\nend\nB --> C[Three]', 'Sales', ['One', 'Two'], ['Three']],
      ['state', 'stateDiagram-v2\n[*] --> Idle\nIdle --> Busy', 'Busy', ['Busy'], ['Idle']],
      ['class', 'classDiagram\nA <|-- B\nclass A\nclass B', 'A', ['A'], ['B']],
      ['er', 'erDiagram\nCUSTOMER ||--o{ ORDER : places', 'ORDER', ['ORDER'], ['CUSTOMER']],
      ['sequence', 'sequenceDiagram\nA->>B: ask\nB->>C: look\nNote over C: busy', 'A', ['A', 'ask'], ['C', 'look', 'busy']],
      ['mindmap branch', 'mindmap\n  root\n    Left\n      Leaf\n    Right', 'Left', ['Left', 'Leaf'], ['root', 'Right']],
      ['architecture', 'architecture-beta\nservice a(server)[Web]\nservice b(database)[Store]\na:R --> L:b', 'Web', ['Web'], ['Store']],
      ['C4', 'C4Context\nPerson(a, "Client")\nSystem(b, "Bank")\nRel(a, b, "Uses")', 'Bank', ['Bank', 'Uses'], ['Client']],
      ['quadrant', 'quadrantChart\nx-axis Low --> High\ny-axis Low --> High\nP: [0.2, 0.3]\nQ: [0.7, 0.8]', 'Q', ['Q'], ['P']],
      ['timeline period', 'timeline\n2001 : First\n2002 : Second', '2002', ['Second'], ['First']],
      ['git branch', 'gitGraph\ncommit id: "one"\nbranch dev\ncommit id: "two"', 'dev', ['dev', 'two'], ['main', 'one']],
      ['journey section', 'journey\nsection Go\nWalk: 3: Me\nsection Stay\nSit: 5: Me', 'Go', ['Walk'], ['Sit']],
      ['gantt', 'gantt\nAlpha :2026-01-01, 1d\nBeta :2026-01-02, 1d', 'Beta', ['Beta'], ['Alpha']],
    ])('keeps what belongs to it: %s', async (_name, source, label, kept, gone) => {
      const r = await show(source, label);
      expect(r.warnings).toEqual([]);
      const found = strong(r.output);
      expect(found).toEqual(expect.arrayContaining(kept));
      for (const t of gone) expect(found).not.toContain(t);
    });

    it('keeps the edges of the highlighted node', async () => {
      const { output } = await show('flowchart LR\nA --> B --> C --> D', 'B');
      expect([...output.matchAll(/marker-end="url\(#(.*?)\)"/g)].map((m) => m[1]).sort()).toEqual(['arr', 'arr', 'arr-faded']);
    });

    it('highlights a whole series', async () => {
      const source = 'xychart-beta\nx-axis [a, b]\nbar "Online" [5, 9]\nline "Target" [1, 2]';
      const found = strong((await show(source, 'Target')).output);
      expect(found).toContain('Target');
      expect((await show(source, 'Target')).output).not.toBe((await show(source)).output);
      expect((await show(source, 'Target')).warnings).toEqual([]);
    });

    it('keeps faded text readable', async () => {
      const node = async (dark: boolean) => {
        const { output } = await show('flowchart LR\nA[One] --> B[Two]', 'One', dark);
        return output.match(/fill="(#\w+)" stroke="\1"[^>]*\/><text [^>]*fill="(#\w+)"[^>]*><tspan[^>]*>Two/)!;
      };
      for (const dark of [false, true]) {
        const [, fill, text] = await node(dark);
        expect(contrast(fill, text)).toBeGreaterThan(4);
      }
    });
  });

  it('highlights the largest pie slice', () => {
    const brand = brandFor(undefined, false);
    const fills = sliceFills([10, 60, 30], brand, false);
    expect(fills.map((f) => f === brand.highlight.fill)).toEqual([false, true, false]);
    expect(new Set(sliceFills([9, 8, 7, 6, 5, 4], brand, false)).size).toBe(6);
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
