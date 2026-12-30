// The mermaid people and LLMs actually write: exact results, not just "parses".

import { describe, expect, it } from 'vitest';
import { renderDiagram } from '../src/utils/diagrams/convenience';
import { parseToIR } from '../src/utils/diagrams/parser';
import type { ClassDiagramIR, DiagramIR, ERDiagramIR, FlowchartIR, GanttDiagramIR, SequenceIR, StateDiagramIR } from '../src/utils/diagrams/types';

async function parse<T extends DiagramIR>(source: string, warnings = 0): Promise<T> {
  const r = await parseToIR(source);
  if (!r.ok) throw new Error(r.error);
  expect(r.warnings).toHaveLength(warnings);
  return r.ir as T;
}

/** `A>B:label` per edge. */
async function edges(body: string): Promise<string[]> {
  const ir = await parse<FlowchartIR>(`flowchart LR\n${body}`);
  return ir.edges.map((e) => `${e.source}>${e.target}${e.label ? `:${e.label}` : ''}`);
}

describe('flowchart edges', () => {
  it.each([
    ['A --> B --> C --> D', ['A>B', 'B>C', 'C>D']],
    ['A[Start] --> B --> C[End]', ['A>B', 'B>C']],
    ['A -->|x| B -->|y| C', ['A>B:x', 'B>C:y']],
    ['A -- one --> B -- two --> C', ['A>B:one', 'B>C:two']],
    ['A --> B & C --> D', ['A>B', 'A>C', 'B>D', 'C>D']],
    ['A --> B;\nB --> C;', ['A>B', 'B>C']],
    ['A --> B; B --> C', ['A>B', 'B>C']],
    ['A-->B', ['A>B']],
    ['A -- re-order now --> B', ['A>B:re-order now']],
    ['A -->|"a | b; c"| B', ['A>B:a | b; c']],
    ['A == hot ==> B -. cold .-> C', ['A>B:hot', 'B>C:cold']],
    ['A["a --> b; [x]"] --> B', ['A>B']],
    ['A e1@--> B', ['A>B']],
    ['A --> B %% comment', ['A>B']],
    ['A---oB', ['A>oB']],
  ])('%s', async (body, expected) => {
    expect(await edges(body)).toEqual(expected);
  });

  it('reads arrow heads on both ends', async () => {
    const ir = await parse<FlowchartIR>('flowchart LR\nA <--> B\nA --o B\nA --x B\nA --- B\nA -.- B\nA o--o B');
    expect(ir.edges.map((e) => [e.arrow?.source, e.arrow?.target])).toEqual([
      ['arrow', 'arrow'],
      [undefined, 'circle'],
      [undefined, 'cross'],
      [undefined, 'none'],
      [undefined, 'none'],
      ['circle', 'circle'],
    ]);
  });
});

describe('flowchart nodes', () => {
  it.each([
    ['A("Call (v2)")', 'Call (v2)', 'service', undefined],
    ['A[Get user(id)]', 'Get user(id)', 'process', undefined],
    ['A["arr[0]"]', 'arr[0]', 'process', undefined],
    ['A[Read & Write]', 'Read & Write', 'process', undefined],
    ['A([Start])', 'Start', 'service', 'stadium'],
    ['A{{Prep}}', 'Prep', 'process', 'hexagon'],
    ['A[/In/]', 'In', 'process', 'parallelogram'],
    ['A[/api/users]', '/api/users', 'process', undefined],
    ['A[(v2) API]', '(v2) API', 'process', undefined],
    ['A(((Stop)))', 'Stop', 'user', 'double-circle'],
    ['A@{ shape: cyl, label: "DB" }', 'DB', 'database', undefined],
    ['A["say #quot;hi#quot;"]', 'say "hi"', 'process', undefined],
    ['A["two\nlines"]', 'two<br/>lines', 'process', undefined],
  ])('%s', async (decl, label, kind, shape) => {
    const ir = await parse<FlowchartIR>(`flowchart LR\n${decl} --> B`);
    expect(ir.nodes[0]).toEqual({ id: 'A', label, kind, ...(shape && { shape }) });
    expect(ir.edges).toHaveLength(1);
  });

  it('applies classDef, class, ::: and style', async () => {
    const ir = await parse<FlowchartIR>(`flowchart LR
      A:::hot --> B --> C
      classDef hot fill:#f00,stroke:#900
      class B hot
      style C fill:rgb(1, 2, 3),color:url(#x)`);
    expect(ir.nodes.map((n) => n.style)).toEqual([
      { fill: '#f00', stroke: '#900' },
      { fill: '#f00', stroke: '#900' },
      { fill: 'rgb(1, 2, 3)' }, // url() is not let through
    ]);
  });
});

describe('preamble', () => {
  it('accepts frontmatter and returns its title', async () => {
    const r = await parseToIR('---\ntitle: Hello\nconfig:\n  look: classic\n---\nflowchart LR\nA --> B');
    expect(r).toMatchObject({ ok: true, title: 'Hello', warnings: [] });
  });

  const warningsOf = async (source: string) => {
    const r = await parseToIR(source);
    if (!r.ok) throw new Error(r.error);
    return r.warnings.map((w) => `${w.line}: ${w.message.match(/"(.*?)"/)?.[1]}`);
  };

  it('reports frontmatter settings that have no effect', async () => {
    const source = '---\ntitle: T\ndisplayMode: compact\nconfig:\n  theme: base\n  look: sketch\n  themeVariables:\n    primaryColor: "#f00"\n---\nflowchart LR\nA --> B';
    expect(await warningsOf(source)).toEqual(['3: displayMode', '5: theme', '7: themeVariables']);
  });

  it('reports init settings that have no effect', async () => {
    expect(await warningsOf(`%%{init: {"theme": "base", 'look': 'sketch', "themeVariables": {"primaryColor": "#f00"}}}%%\nflowchart LR\nA --> B`)).toEqual([
      '1: theme',
      '1: themeVariables',
    ]);
    expect(await warningsOf('%%{init: {\n  "theme": "base",\n  "flowchart": {"curve": "basis"}\n}}%%\nflowchart LR\nA --> B')).toEqual(['2: theme', '3: flowchart']);
    expect(await warningsOf('%%{wrap}%%\nsequenceDiagram\nA->>B: hi')).toEqual(['1: wrap']);
  });

  it('reads many directives, closed or not, in reasonable time', async () => {
    const start = performance.now();
    await parseToIR(`${'%%{wrap}%%\n'.repeat(20_000)}flowchart LR\nA --> B`);
    await parseToIR(`flowchart LR\nA --> B\n${'%%{'.repeat(50_000)}`);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('reports a look that does not exist', async () => {
    expect(await warningsOf('---\nconfig:\n  look: neo\n---\nflowchart LR\nA --> B')).toEqual(['3: neo']);
  });

  it('reports edge settings instead of drawing them as a node', async () => {
    const r = await parseToIR('flowchart LR\nA e1@--> B\ne1@{ animate: true }');
    expect(r).toMatchObject({ ok: true, ir: { nodes: [{ id: 'A' }, { id: 'B' }] }, warnings: [{ line: 3 }] });
  });

  it('puts the title in the IR when the type has one', async () => {
    expect(await parse('---\ntitle: Pets\n---\npie\n"a" : 1')).toMatchObject({ title: 'Pets' });
  });
});

describe('warnings', () => {
  it.each([
    ['flowchart LR\nA --> B\nthis is not valid', 3],
    ['---\ntitle: x\n---\nflowchart LR\nA --> B\nA ==', 6],
    ['flowchart LR\nA --> B --> [oops', 2],
    ['flowchart LR\nsubgraph x\nA', 2],
    ['sequenceDiagram\nA->>B: hi\nwhat is this', 3],
    ['classDiagram\nclass A\n??', 3],
    ['stateDiagram-v2\nA --> B\nA => B', 3],
    ['erDiagram\nA ||--o{ B : x\nA has many B', 3],
    ['pie\n"a" : 1\nb 2', 3],
    ['mindmap\n  root\n  other', 3],
    ['gantt\ndateFormat YYYY-MM-DD\nA :a, 2026-01-01, 1d\nB :after zzz, 2d', 4],
    ['gitGraph\ncommit\npush', 3],
    ['C4Context\nPerson(a, "A")\nnonsense', 3],
    ['architecture-beta\nservice a(server)[A]\na:R --> L:ghost', 3],
  ])('%j points at line %i', async (source, line) => {
    const r = await parseToIR(source);
    if (!r.ok) throw new Error(r.error);
    expect(r.warnings.map((w) => w.line)).toEqual([line]);
  });

  it('reports a diagram with nothing in it', async () => {
    const r = await parseToIR('flowchart LR');
    expect(r.ok && r.warnings[0].message).toMatch(/empty/);
  });
});

describe('other diagram types', () => {
  it('sequence: blocks, activations, numbering', async () => {
    const ir = await parse<SequenceIR>(`sequenceDiagram
      autonumber
      A->>+B: ask
      alt yes
        B-->>-A: ok
      else no
        B--xA:
      end
      A<<->>B: both`);
    expect(ir.autonumber).toBe(true);
    expect(ir.steps.map((s) => s.kind)).toEqual(['message', 'block-start', 'message', 'block-branch', 'message', 'block-end', 'message']);
    expect(ir.activations).toEqual([{ participant: 'B', from: 0, to: 2 }]);
    expect(ir.steps[4]).toMatchObject({ from: 'B', to: 'A', arrow: 'cross', label: '' });
    expect(ir.participants.map((p) => p.id)).toEqual(['A', 'B']);
  });

  it('class: arrows, cardinalities, generics', async () => {
    const ir = await parse<ClassDiagramIR>(`classDiagram
      direction LR
      class Box~T~ {
        +Map~String, int~ items
        +get(int i) T
      }
      A --> B : uses
      A "1" --> "0..*" C
      D --* E
      A-->Box`);
    expect(ir.direction).toBe('LR');
    expect(ir.classes[0].label).toBe('Box<T>');
    expect(ir.classes[0].members).toMatchObject([
      { name: 'items', returnType: 'Map<String, int>' },
      { name: 'get', parameters: 'int i', returnType: 'T' },
    ]);
    expect(ir.relations).toMatchObject([
      { source: 'A', target: 'B', kind: 'association', directed: true, label: 'uses' },
      { sourceCardinality: '1', targetCardinality: '0..*' },
      { source: 'E', target: 'D', kind: 'composition' },
      { source: 'A', target: 'Box' },
    ]);
  });

  it('state: choice, aliases, nested composites', async () => {
    const ir = await parse<StateDiagramIR>(`stateDiagram-v2
      state "Waiting for input" as W
      state c <<choice>>
      state Outer {
        state Inner {
          X --> Y
        }
      }
      W --> c`);
    const byId = Object.fromEntries(ir.states.map((s) => [s.id, s]));
    expect(byId.W.label).toBe('Waiting for input');
    expect(byId.c.kind).toBe('choice');
    expect(byId.X.parent).toBe('Inner');
    expect(byId.Inner).toMatchObject({ kind: 'composite', parent: 'Outer' });
  });

  it('er: lowercase names, aliases, comments, cardinality', async () => {
    const ir = await parse<ERDiagramIR>(`erDiagram
      user ||--o{ o : places
      o["Order"] {
        varchar(255) name PK, FK "the FK comment"
      }`);
    expect(ir.schema.tables.map((t) => t.name)).toEqual(['user', 'Order']);
    expect(ir.schema.tables[1].columns[0]).toMatchObject({ type: 'varchar(255)', isPK: true, isFK: true });
    expect(ir.schema.relations[0]).toMatchObject({ toTable: 'Order', cardinality: { from: 'one', to: 'zero-or-many' } });
  });

  it('gantt: tasks with only a duration follow the previous one', async () => {
    const ir = await parse<GanttDiagramIR>('gantt\nA :a, 2026-01-01, 2d\nB :3d\nC :c, 90m');
    expect(ir.tasks.map((t) => t.end)).toEqual(['2026-01-03T00:00:00.000Z', '2026-01-06T00:00:00.000Z', '2026-01-06T01:30:00.000Z']);
  });

  it('pie, timeline and C4 one-liners', async () => {
    expect(await parse('pie title Pets\n"Dog" : 3')).toMatchObject({ title: 'Pets' });
    expect(await parse('timeline\n2004 : Facebook\n     : Gmail')).toMatchObject({
      events: [{ period: '2004', text: 'Facebook' }, { period: '2004', text: 'Gmail' }],
    });
    expect(await parse('C4Context\nPerson(u, "User", "End user")')).toMatchObject({
      elements: [{ description: 'End user', technology: undefined }],
    });
  });
});

describe('hostile input', () => {
  const pad = ' '.repeat(20_000);
  const nest = (n: number, open: string, inner: string) => `${`${open} {\n`.repeat(n)}${inner}\n${'}\n'.repeat(n)}`;
  it.each([
    ['dashes', `flowchart LR\nA ${'-'.repeat(50_000)}`],
    ['quotes', `flowchart LR\n${'"\n'.repeat(20_000)}`],
    ['brackets', `flowchart LR\nA${'['.repeat(20_000)}`],
    ['directives', `flowchart LR\n${'%%{'.repeat(5_000)}`],
    ['spaces in a class', `classDiagram\nclass A${pad}!`],
    ['spaces in a method', `classDiagram\nclass A {\nfoo()${pad}(\n}`],
    ['spaces in a relation', `classDiagram\nA --> B${pad}!`],
    ['spaces in a state', `stateDiagram-v2\nstate A${pad}!`],
    ['spaces in an entity', `erDiagram\nA${pad}!`],
    ['spaces in a relation of entities', `erDiagram\nA ||--o{ B${pad}!`],
    ['spaces in a task', `gantt\nA${pad}!`],
    ['spaces in a call', `C4Context\nPerson(a)${pad}!`],
    ['boundaries sharing an id', `C4Context\n${nest(40, 'Boundary(b, "B")', 'Person(p, "P")')}`],
    ['sibling boundaries sharing an id', `C4Context\n${'Boundary(b, "B") {\nBoundary(c, "C") {\n}\n}\n'.repeat(40)}`],
    ['groups inside themselves', `architecture-beta\n${'group g(cloud)[G] in g\n'.repeat(40)}service s(server)[S] in g`],
  ])('stays fast on many %s', async (_name, source) => {
    const start = performance.now();
    await renderDiagram(source);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('a source that uses the word %s', (w) => {
  it.each([
    ['node', `flowchart LR\n${w} --> B`],
    ['subgraph', `flowchart LR\nsubgraph ${w}\nA\nend\nB --> ${w}`],
    ['node shape', `flowchart LR\nA@{ shape: ${w} } --> B`],
    ['color', `flowchart LR\nA --> B\nstyle A fill:${w},stroke:${w},${w}:1`],
    ['class name', `flowchart LR\nA:::${w} --> B`],
    ['entity code', `flowchart LR\nA["#${w};"] --> B`],
    ['class', `classDiagram\nclass ${w}\n${w} --> B`],
    ['state', `stateDiagram-v2\n${w} --> B\nstate x <<${w}>>`],
    ['table', `erDiagram\n${w} ||--o{ B : x`],
    ['service', `architecture-beta\nservice ${w}(${w})[A]\nservice b(server)[B]\n${w}:R --> L:b`],
    ['C4 call', `C4Context\nPerson(${w}, "A")\n${w}(b, "B")`],
    ['task tag', `gantt\nA :${w}, 2026-01-01, 1d`],
    ['branch', `gitGraph\ncommit\nbranch ${w}\ncommit type: ${w}`],
    ['participant', `sequenceDiagram\n${w}->>B: x`],
  ])('as a %s is drawn', async (_name, source) => {
    for (const look of ['default', 'modern', 'nova', 'sketch', 'technical', 'presentation'] as const) {
      for (const format of ['svg', 'ascii'] as const) {
        const r = await renderDiagram(source, { look, format });
        expect(r.ok, r.ok ? '' : r.error).toBe(true);
        expect(r.ok && r.output).not.toMatch(/native code|\[object|NaN|undefined/);
      }
    }
  });
});
