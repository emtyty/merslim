# merslim

A **slimmer mermaid** — SVG-first diagram renderer for mermaid-style syntax. 17 native diagram types, zero mermaid runtime dependency. Use it from React, Node, the [command line](#command-line) or [Claude Code](#use-it-from-claude-code).

![merslim playground — live editing, the diagram types, dark mode, and one-click SVG / PNG / ASCII export](https://raw.githubusercontent.com/emtyty/merslim/main/docs/demo.gif)

<sub>Live editing, the diagram-type gallery, dark mode, and the export toolbar — recorded from [`examples/playground/`](./examples/playground/).</sub>

| | |
|---|---|
| Bundle | ~195 KB minified ESM, without `dagre` (vs. mermaid's ~3 MB lazy-loaded / ~7 MB full) |
| Runtime deps | `dagre`; optionally `@resvg/resvg-js`, for PNG in Node (never in your browser bundle) |
| Peer deps | `react ^18 \|\| ^19`, `react-dom ^18 \|\| ^19` (optional; not needed for `merslim/headless` or the command line) |
| Mermaid | **none** — parsers and renderers are native |
| Outputs | Standalone SVG, PNG (in the browser and in Node), and plain-text ASCII (Unicode box-drawing) |
| License | MIT |

## Why

Mermaid is great, but it's heavy, opaque, and not easy to extend. `merslim` re-implements the popular subset of mermaid syntax with:

- A small, typed intermediate representation (IR) you can build programmatically — no need to round-trip through text if you have structured data.
- A pluggable renderer registry. Diagrams are React components; lazy-loaded by type so you only pay for what you use.
- A serializer that walks the live DOM, inlines `getComputedStyle()` values onto a clone, and emits a self-contained SVG that opens identically in browsers, Inkscape, and Office.
- Warnings with line numbers for anything the parser skips, so generated diagrams can be checked and corrected automatically.
- Six [looks](#looks) (default, modern, nova, hand-drawn sketch, technical, presentation) for every diagram type, with your own [brand color](#brand-color) for slides.
- [Highlighting](#highlight) of single items or whole paths, such as the critical ones in a flowchart, while the rest fades.
- Builders that are plain functions returning SVG strings, easy to fork.

## Supported diagram types

`flowchart` · `sequenceDiagram` · `erDiagram` · `classDiagram` · `stateDiagram-v2` · `gantt` · `timeline` · `pie` · `quadrantChart` · `xychart-beta` (bar, [stacked bar](#stacked-bars-markers-and-missing-values) and line) · [`stageTimeline`](#stage-timeline) · `journey` · `mindmap` · `architecture-beta` · `C4Context` (Container / Component / Deployment) · `gitGraph` · `circuitBreaker` and `cycle` ([merslim's own](#circuit-breaker-and-cycle))

### Circuit breaker and cycle

Mermaid has no such diagrams. States sit on a ring, clockwise from the top, and
the syntax is that of a flowchart:

```
circuitBreaker
  HalfOpen[Half-open] -->|Success| Closed
  Closed -->|Too many failures| Open
  Open -->|Timeout elapsed| HalfOpen
  HalfOpen -.->|Failure| Open
```

![A circuit breaker in the modern look: three states on a ring](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/circuit-breaker.svg)

`circuitBreaker` colors Closed, Open and Half-open by what they mean, and draws
the diagram above when nothing follows it. `cycle` is the same without those
colors, for any other loop. Shapes, `style`, `classDef` and highlighting work as
in flowcharts; subgraphs are not drawn.

### Stacked bars, markers and missing values

Three additions to mermaid's `xychart-beta`, made for monitoring and reports:

```
xychart-beta stacked
  title "Alerts: real vs noise"
  x-axis ["28 Dec", "29 Dec", "30 Dec"]
  y-axis "errors"
  bar "Real" [25, 120, 60]
  bar "Noise" [220, 180, null "log export failed"]
  marker "29 Dec" "Release 2.4"
```

- `stacked` puts the bars of all series on top of each other. It goes with
  `horizontal` too.
- `marker <place on the x-axis> <label>` draws a dashed line there.
- `null` is a value that was not measured. It is listed under the chart, with
  its label if it has one, and never drawn as zero.

### Stage timeline

How long each row took to reach each stage. Every value counts from the start,
not from the stage before, and the scale is logarithmic, so minutes and days
fit in one chart:

```
stageTimeline
  title "Time from first alert to each stage"
  unit minutes
  stages [Triage, "Human response", Ticket, Merge]
  row channel-a [2, 25, 60, 480]
  row channel-b [3, 90, 270, null]
```

## Install

```bash
npm install https://github.com/emtyty/merslim/releases/download/v0.7.0/merslim-0.7.0.tgz
```

Releases are published on [GitHub](https://github.com/emtyty/merslim/releases), not on npm:
the `merslim` package there stops at 0.2.3. You still import it as `merslim`.
npm 12 and newer also need `--allow-remote=root`.

## Quick start

```tsx
import { DiagramRenderer, bootstrapDiagramRenderers } from 'merslim';

bootstrapDiagramRenderers(); // call once at app startup

const source = `
flowchart LR
  A[Edit] --> B{Render}
  B --> C[Export]
`;

export function App() {
  return <DiagramRenderer source={source} />;
}
```

## With the export toolbar

```tsx
import { useRef } from 'react';
import {
  DiagramRenderer,
  DiagramExportToolbar,
  type RendererHandle,
} from 'merslim';

export function MyDiagram({ source }: { source: string }) {
  const handleRef = useRef<RendererHandle | null>(null);

  return (
    <div className="group relative">
      <DiagramRenderer source={source} handleRef={handleRef} />
      <DiagramExportToolbar
        source={() => handleRef.current?.getSvgElement() ?? null}
        className="absolute top-2 right-2 opacity-0 group-hover:opacity-100"
      />
    </div>
  );
}
```

The toolbar gives you four buttons — copy SVG, copy PNG, download SVG, download PNG — all routed through the same standalone-SVG serializer. Pass an optional `asciiSource` to add two more (copy ASCII, download `.txt`); see [ASCII output](#ascii-output) below.

## Headless / SSR

If you only need an SVG string (e.g. to generate diagrams at build time for an MDX blog), import from `merslim/headless`. It needs neither React nor a DOM:

```ts
import { renderDiagram } from 'merslim/headless';

const result = await renderDiagram(source, { dark: false });
if (result.ok) {
  for (const w of result.warnings) console.warn(`line ${w.line}: ${w.message}`);
  // result.output is a standalone SVG: write to disk, embed, ship to a CDN...
}
```

`warnings` lists every line that was skipped or only partly drawn. Pass
`{ format: 'ascii' }` for text. `sourceToSvg(source)` returns just the string,
or `null` if parsing fails, and `svgFromIR(ir)` starts from an IR.

> **Two builder flavors.** Graph-shaped diagrams have a one-call builder
> (`flowchartToSvg`, `classToSvg`, `erToSvg`, `stateToSvg`, `mindmapToSvg`)
> that runs layout internally, and a power-user builder
> (`buildFlowchartSvg(ir, positions, opts)`) that takes your own positions.
> See [`examples/headless/generate.ts`](./examples/headless/generate.ts) for
> the full pattern.

### PNG in Node

`merslim/png` turns the SVG into PNG bytes, without a browser:

```ts
import { writeFileSync } from 'node:fs';
import { sourceToSvg } from 'merslim/headless';
import { svgToPng } from 'merslim/png';

const svg = await sourceToSvg('flowchart LR\nA --> B'); // null if it cannot be parsed
if (svg) writeFileSync('diagram.png', await svgToPng(svg, { scale: 2 }));
```

It uses `@resvg/resvg-js`, an optional dependency that npm installs by default,
and the fonts of the system. Slim containers often have none; then it throws
rather than draw a diagram without text. Install a font there
(`apt-get install fonts-dejavu-core`) or pass `fonts: ['path/to/font.ttf']`.

## Command line

Install it once:

```bash
npm install -g --allow-remote=root https://github.com/emtyty/merslim/releases/download/v0.7.0/merslim-0.7.0.tgz
```

```bash
merslim render diagram.mmd -o diagram.svg   # or .png, or .txt for text
merslim check diagram.mmd                   # report problems, draw nothing
cat diagram.mmd | merslim render - --dark > diagram.svg

# For a slide: brand color, and two critical paths
merslim render diagram.mmd -o slide.svg --look presentation --accent "#0b6e4f" \
  --highlight "Order --> Pay --> Ship" --highlight "Order --> Reserve stock --> Ship"
```

Problems go to stderr as `diagram.mmd:7: warning: ...`. `--strict` writes
nothing if there are any. Run `merslim --help` for all options and exit codes.

## Use it from Claude Code

This repo is also a Claude Code plugin. Its [skill](./skills/merslim/SKILL.md)
teaches Claude to draw with the command above, read the warnings and correct its
own source. Run these in Claude Code:

```
/plugin marketplace add emtyty/merslim
/plugin install merslim@merslim
```

Then ask for a diagram. Nothing else to install: the skill runs merslim from its
GitHub release, which needs Node.js 20 or newer.

## ASCII output

Every one of the 17 diagram types also renders to plain text using Unicode
box-drawing characters — useful for terminals, CI logs, code review
comments, plain-text emails, and LLM tool outputs.

```ts
import { sourceToAscii } from 'merslim';

const text = await sourceToAscii(`
flowchart LR
  A[Start] --> B --> C[End]
`);
console.log(text);
//  ┌───────┐    ┌─────┐    ┌─────┐
//  │ Start │────▶  B  │────▶ End │
//  └───────┘    └─────┘    └─────┘
```

If you already have an IR (e.g. from `parseToIR` or hand-built), use the
synchronous `asciiFromIR(ir)` instead:

```ts
import { asciiFromIR, parseToIR } from 'merslim';

const result = await parseToIR(source);
if (result.ok) {
  const text = asciiFromIR(result.ir);
}
```

Per-type builders are also exported when you only need one:
`buildFlowchartAscii`, `buildSequenceAscii`, `buildErAscii`,
`buildClassAscii`, `buildStateAscii`, `buildMindmapAscii`,
`buildGanttAscii`, `buildJourneyAscii`, `buildPieAscii`,
`buildTimelineAscii`, `buildQuadrantAscii`, `buildXYChartAscii`, `buildStageTimelineAscii`, `buildGitGraphAscii`,
`buildArchitectureAscii`, `buildC4Ascii`.

### In the toolbar

Pass an `asciiSource` function to `<DiagramExportToolbar/>` to surface two
extra buttons ("ASCII" copy / ".TXT" download):

```tsx
import {
  DiagramRenderer,
  DiagramExportToolbar,
  asciiFromIR,
  parseToIR,
  type DiagramIR,
  type RendererHandle,
} from 'merslim';

export function MyDiagram({ source }: { source: string }) {
  const handleRef = useRef<RendererHandle | null>(null);
  const [ir, setIr] = useState<DiagramIR | null>(null);

  useEffect(() => {
    parseToIR(source).then((r) => setIr(r.ok ? r.ir : null));
  }, [source]);

  return (
    <div className="group relative">
      <DiagramRenderer source={source} handleRef={handleRef} />
      <DiagramExportToolbar
        source={() => handleRef.current?.getSvgElement() ?? null}
        asciiSource={() => (ir ? asciiFromIR(ir) : null)}
      />
    </div>
  );
}
```

## Build your own IR

The parser is one way to produce an IR; you can produce one any way you like. If you have structured data (a list of orders, a service topology, a customer journey) you can skip mermaid syntax entirely:

```ts
import { flowchartToSvg, type FlowchartIR } from 'merslim';

const ir: FlowchartIR = {
  type: 'flowchart',
  direction: 'LR',
  nodes: [
    { id: 'a', label: 'Order received', kind: 'start' },
    { id: 'b', label: 'Validate payment', kind: 'decision' },
    { id: 'c', label: 'Ship', kind: 'end' },
  ],
  edges: [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'c', label: 'paid' },
  ],
};

const svg = flowchartToSvg(ir, { dark: false });
```

## Selective renderer registration

`bootstrapDiagramRenderers()` is a convenience that registers all 17 native
renderers (lazy-loaded, so unused ones stay out of your initial bundle).
If you only need a subset and want to skip even the lazy chunks, call
`register()` directly:

```ts
import { register, DiagramRenderer } from 'merslim';

register({
  type: 'flowchart',
  loader: () =>
    import('merslim').then((m) => ({ default: m.FlowchartRenderer })),
});
// Now <DiagramRenderer/> only knows about flowcharts. Any other diagram type
// surfaces a "no renderer registered" error.
```

If you already have an IR and want to skip the source-string parser entirely,
the 16 renderers are also exported directly and can be mounted as standalone
components — `<FlowchartRenderer ir={ir} dark={dark}/>`, `<PieRenderer/>`,
`<SequenceRenderer/>`, etc.

## Looks

Every diagram type can be drawn in six ways. All of them work with `dark`.

**`default`**

![The same flowchart in the default look: soft colors and curved edges](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/default.svg)

**`modern`**

![The same flowchart in the modern look: pastel fills and strong outlines](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/modern.svg)

**`nova`**

![The same flowchart in the nova look: gray layers, with the paid path highlighted in purple](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/nova.svg)

**`sketch`**

![The same flowchart in the sketch look: hand-drawn lines and lettering](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/sketch.svg)

**`technical`**

![The same flowchart in the technical look: grayscale with right-angled edges](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/technical.svg)

**`presentation`**

![The same flowchart in the presentation look: solid shapes in one brand color](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/presentation.svg)

| `look` | Style | Good for |
|---|---|---|
| `default` | Soft colors, rounded corners, curved edges | Docs, READMEs, slides |
| `modern` | Pastel fills, strong outlines in the same hue, bold labels; inspired by [D2](https://d2lang.com/examples/overview/) | Blog posts, product docs |
| `nova` | Gray layers, thin lines, right-angled edges; purple only for what you [highlight](#highlight), after the Nova style guide | App docs, dark pages, one point to make |
| `sketch` | Hand-drawn lines and lettering | Drafts, brainstorming |
| `technical` | Grayscale, square corners, right-angled edges | Specs, papers, black-and-white print |
| `presentation` | Solid shapes in tints of one brand color, one highlight color | Slides for sales, marketing, finance |

```tsx
<DiagramRenderer source={source} look="sketch" />
```

```ts
await renderDiagram(source, { look: 'technical' });
```

On the command line it is `--look sketch`. The source can also choose, with
`config: look:` in its frontmatter or `%%{init: {"look": "sketch"}}%%`; an
explicit option wins. Mermaid's `handDrawn` and `classic` are accepted as
`sketch` and `default`.

`sketch` uses a handwriting font if the viewer has one (Comic Neue, Chalkboard
or Comic Sans) and a plain one otherwise. `nova` uses Manrope in the same way. No
font is embedded.

### Brand color

`presentation` derives all its colors from one `accent`, navy by default:

```ts
await renderDiagram(source, { look: 'presentation', accent: '#0b6e4f' });
```

`<DiagramRenderer>` takes the same prop, the command line `--accent "#0b6e4f"`,
and the source `accent: "#0b6e4f"` under `config:`, next to `look:`. Use hex,
`rgb()` or a basic color name. Text switches between light and dark to stay
readable, and colors set with `style` or `classDef` are kept. Other looks ignore
the accent.

Charts change a little too. Bars show their values if there is room and no line
runs across them, and the largest bar of a single series, or the largest slice
of a pie with up to six, gets the highlight color.

### Highlight

Point at what matters in any diagram and any look. Name it by its label, and
everything else fades:

```yaml
---
config:
  highlight: Ship
---
```

It is also an option and prop (`highlight: 'Ship'`) and a flag (`--highlight Ship`).
Give a list for several, or repeat the flag. In flowchart, state, class, ER,
architecture and C4 diagrams, arrows make a path, such as the two critical paths
here:

```yaml
---
config:
  highlight:
    - Order --> Pay --> Ship
    - Order --> Reserve stock --> Ship
---
```

![A flowchart with two critical paths highlighted: both routes from Order to Ship stay strong, Refund and Back-order fade](https://raw.githubusercontent.com/emtyty/merslim/main/docs/looks/paths.svg)

A path keeps its nodes and only the lines along it. Steps in between may be left
out: the shortest way is taken, along the arrows if there is one. Name a step to
choose another way. In an init block, write `"highlight": ["A --> B", "C"]`.

| Diagram | What it can name |
|---|---|
| Flowchart, state, architecture, C4 | A node, or a group with all that is in it |
| Class, ER | A class or table |
| Sequence | A participant, or a [message](#point-at-one-step-of-a-sequence) |
| Mindmap | A branch |
| Gantt, timeline, journey | A task or event, or a section |
| Quadrant | A point |
| Git graph | A branch |
| XY chart | A category with bars, or a named series |
| Pie | A slice |

Named on its own, an item keeps its edges and messages strong too. Where labels
are long, the id works as well. What matches nothing is reported in `warnings`,
and the rest still applies. `highlightLabels(ir)` lists the labels of a diagram,
for a picker, and `highlightProblems(ir, highlight)` returns those messages.

In `presentation`, a pie slice or a bar of a single series gets the highlight
color instead, and the largest one does if you name nothing. `none` turns that
off.

### Point at one step of a sequence

To show where something goes wrong, highlight the message and say why in a note:

```mermaid
---
config:
  highlight: "Match(49) (190)"
---
sequenceDiagram
  Caller->>Lookup: Find(190)
  Lookup->>Store: Match(49) (190)
  Store-->>Lookup: row 49
  Note over Lookup: error: lookup.ts:42 compares the index, not the id
```

- **Message**: name it by its text, or by its number, such as `"#2"` for the
  second one, if the same text appears more than once. Messages count from 1, as
  with `autonumber`. Its two participants stay strong, but not their other
  messages. A participant named along with a message keeps only its box and
  lifeline.
- **Error**: a note that starts with `error:` is red, and never fades.
- **Note width**: notes fit up to 60 characters on a line, or more if they cover
  participants that are further apart. Set `noteWidth: 40` under `config:` for
  another number of characters.

### Notes in other diagrams

Flowcharts, XY charts and git graphs take notes from the config, as `Name: text`,
so the diagram itself stays plain mermaid:

```mermaid
---
config:
  notes:
    - "Match: error: lookup.ts:42 compares the index"
    - "Ship: Runs twice a day"
---
flowchart LR
  Read --> Match --> Ship
```

| Diagram | What a note can name |
|---|---|
| Flowchart | A node, by its label or id |
| XY chart | A category (`Feb`), or one value of a series (`Online, Feb`) |
| Git graph | A commit, by its id or tag |

`error:` and `noteWidth` work as above. Text output lists the notes below the
diagram. A name that matches nothing is reported in `warnings`, and so are notes
in other diagram types. In a sequence diagram, write `Note over A: text`.

## Dark mode

Pass a `dark` prop to `<DiagramRenderer/>`, or use the helper to track a `.dark` class on `<html>`:

```ts
import { isDarkMode, watchDarkMode } from 'merslim';

const [dark, setDark] = useState(isDarkMode);
useEffect(() => watchDarkMode(setDark), []);
```

## API surface

### Components

| Export | Purpose |
|---|---|
| `<DiagramRenderer source dark look accent highlight handleRef onError/>` | Parses a source string, dispatches to the matching renderer, exposes a `RendererHandle` ref. |
| `<DiagramExportToolbar source asciiSource filenameBase pngScale .../>` | Copy/download toolbar — 4 buttons by default (SVG/PNG copy + download), plus 2 more (ASCII copy + `.txt` download) when `asciiSource` is supplied. |
| `<FlowchartRenderer/>` `<CycleRenderer/>` `<SequenceRenderer/>` `<ERRenderer/>` `<ClassRenderer/>` `<StateRenderer/>` `<GanttRenderer/>` `<TimelineRenderer/>` `<PieRenderer/>` `<QuadrantRenderer/>` `<XYChartRenderer/>` `<StageTimelineRenderer/>` `<JourneyRenderer/>` `<MindmapRenderer/>` `<ArchitectureRenderer/>` `<C4Renderer/>` `<GitGraphRenderer/>` | Direct-mount renderer per diagram type. Same `RendererProps<T>` signature: `{ ir, dark, look, accent, highlight, handleRef }`. Use these when you already have an IR. |

### Parser / IR

| Export | Type | Purpose |
|---|---|---|
| `parseToIR(source)` | `(string) => Promise<ParseResult>` | Mermaid syntax → typed IR. On success, narrows to `{ ok: true, type: DiagramType, ir: DiagramIR, warnings: ParseWarning[], title?: string, look?: DiagramLook, accent?: string, highlight?: string \| string[] }`. |
| `detectDiagramType(source)` | `(string) => Promise<RecognizedDiagramType \| null>` | Lightweight first-line check. Returns `null` for empty input, `'unsupported'` for unrecognized headers. |

### Builders (headless)

| Convenience (auto-layout) | Power-user (explicit positions) |
|---|---|
| `flowchartToSvg(ir, opts)` | `buildFlowchartSvg(ir, positions, opts)` |
| `classToSvg(ir, opts)` | `buildClassSvg(ir, positions, opts)` |
| `erToSvg(ir, opts)` | `buildErSvg(ir, positions, opts)` |
| `stateToSvg(ir, opts)` | `buildStateSvg(ir, { topLevel, children }, opts)` |
| `mindmapToSvg(ir, opts)` | `buildMindmapSvg(ir, positions, opts)` |
| `sequenceToSvg(ir, opts)` | — |
| `cycleToSvg(ir, opts)` | — |

For any type: `renderDiagram(source, opts)`, `sourceToSvg(source, opts)` and
`svgFromIR(ir, opts)`. `highlightLabels(ir)` lists what `highlight` can name,
and `highlightProblems(ir, highlight)` tells which entries match nothing.

Plus the chart-shaped diagrams which never need positions:
`buildPieSvg`, `buildQuadrantSvg`, `buildXYChartSvg`, `buildStageTimelineSvg`, `buildJourneySvg`, `buildGanttSvg`,
`buildTimelineSvg`, `buildArchitectureSvg`, `buildC4Svg`, `buildGitGraphSvg`.

All builders take a final `{ dark, look, accent, highlight, padding }` options object and return a
self-contained SVG string with `role="img"` and an `aria-label`.

### ASCII builders (headless)

| Export | Type | Purpose |
|---|---|---|
| `sourceToAscii(source)` | `(string) => Promise<string \| null>` | One-call mermaid source → text. `null` only when parsing fails. |
| `asciiFromIR(ir)` | `(DiagramIR) => string \| null` | Synchronous IR → text dispatch. Covers all 17 diagram types. |
| `build{Type}Ascii(ir)` | `(IR) => string` | Per-type builder. One per diagram type — same naming as the SVG builders. |

### Export pipeline

| Export | Purpose |
|---|---|
| `toSvgString(source, opts)` | Serialize any `SvgSource` to a standalone SVG string. |
| `svgToPngBlob(svg, opts)` | Rasterize an SVG string to a PNG `Blob`. |
| `downloadSvg / downloadPng / downloadText` | Trigger a file download (SVG, PNG, or plain text). |
| `copySvgToClipboard / copyPngToClipboard / copyTextToClipboard` | Write SVG (text), PNG (image), or arbitrary text to the clipboard. |
| `getSvgDimensions(svg)` | Best-effort intrinsic size from `viewBox` / attrs. |

### Registry

| Export | Purpose |
|---|---|
| `register({ type, loader })` | Register a renderer for a diagram type. |
| `bootstrapDiagramRenderers()` | One-shot registration of all built-in renderers. |
| `getRenderer(type) / hasRenderer(type)` | Introspect the registry. |

## Examples

- [`examples/playground/`](./examples/playground/) — Vite + React playground
  with all 17 diagram types, a live source editor, look, brand color and highlight
  pickers, dark-mode toggle, and the export toolbar (SVG + PNG + ASCII). `npm install && npm run dev` (or
  `npm run build` for a static `dist/` that opens directly from `file://`).
- [`examples/headless/`](./examples/headless/) — Node script that emits one
  self-contained SVG **and** one Unicode-box-drawing `.txt` per diagram
  type. `npm install && npm start`.
- [`examples/react/App.tsx`](./examples/react/App.tsx) — Minimal React
  snippet showing the same component wiring (including ASCII toolbar
  buttons) without the playground chrome.

## Development

```bash
npm install
npm run type-check   # tsc --noEmit
npm test             # vitest run
npm run build        # tsup → dist/ (ESM + CJS + .d.ts)
```

## Notes & limitations

- The built-in renderers use a handful of Tailwind utility classes for surrounding chrome (loading / error states). The diagrams themselves are pure SVG and render correctly without Tailwind; only the wrapper container styling looks bare. PRs to make this opt-out are welcome.
- `parseToIR` is asynchronous because some builders (gantt, timeline) defer parsing work. Today the body is synchronous but the signature is stable.

## Mermaid compatibility

merslim parses a curated subset of mermaid syntax. The full contract is enforced by [`test/compatCorpus.ts`](./test/compatCorpus.ts) — every entry there is a parse-time test that runs in CI.

Lines that merslim cannot read are reported in `warnings`, with their line number.

**Known gaps:**

| Diagram | Gap |
|---|---|
| all | Themes and other frontmatter or `%%{init}%%` settings, except `title`, `look`, `accent` and `highlight` |
| flowchart | `click`, `linkStyle` and edge settings (`e1@{ animate: true }`) are not drawn |
| class | `namespace { ... }`: the classes are drawn, the frame is not |
| state | Parallel regions (`--`) are drawn together, without a divider |
| xychart | Everything under `config.xyChart`, such as `showDataLabel` and chart size |
| gantt | `excludes`/`todayMarker`/`tickInterval` accepted but not modeled |

XY charts differ from mermaid on purpose in three ways: bars start at zero
unless `y-axis` sets a range, several `bar` series stand side by side instead of
on top of each other (add `stacked` to pile them up), and text output always has one row per value.

If you hit a case not listed here, [add it to the corpus as a `known-gap` entry](./test/compatCorpus.ts) — that converts an issue into an executable spec.

## License

MIT. See [LICENSE](./LICENSE).
