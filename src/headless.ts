// `merslim/headless`: everything that needs neither React nor a DOM.

// ── Parser ───────────────────────────────────────────────────────────────
export { parseToIR, detectDiagramType } from './utils/diagrams/parser';

// ── SVG builders (use directly for headless / SSR) ───────────────────────
//
// Three levels:
//   - `renderDiagram(source)` / `sourceToSvg(source)` / `svgFromIR(ir)` for
//     any diagram type.
//   - One-call builders per graph type (`flowchartToSvg`, `stateToSvg`, ...).
//     Internally run dagre.
//   - Position-taking power-user builders (`buildFlowchartSvg(ir, positions)`
//     etc.) for callers who want to compute layout themselves.
//
// Chart-shaped builders (pie, quadrant, xychart, stagetimeline, journey, gantt, timeline, c4,
// architecture, gitgraph) don't need layout — they're one-call already.
export {
  renderDiagram,
  sourceToSvg,
  svgFromIR,
  highlightLabels,
  highlightProblems,
  flowchartToSvg,
  sequenceToSvg,
  classToSvg,
  cycleToSvg,
  stateToSvg,
  erToSvg,
  mindmapToSvg,
} from './utils/diagrams/convenience';
export type { Highlight } from './utils/diagrams/highlight';
export { DIAGRAM_LOOKS } from './utils/diagrams/look';
export { DEFAULT_ACCENT } from './utils/diagrams/presentation';
export type { RenderResult, SvgOptions } from './utils/diagrams/convenience';
export {
  buildFlowchartSvg,
  buildErSvg,
  buildPieSvg,
  buildQuadrantSvg,
  buildJourneySvg,
  buildClassSvg,
  buildStateSvg,
  buildGanttSvg,
  buildTimelineSvg,
  buildMindmapSvg,
  buildArchitectureSvg,
  buildC4Svg,
  buildGitGraphSvg,
  svgStringToElement,
} from './utils/diagrams/svgBuilders';
export type { StateBuildPositions } from './utils/diagrams/svgBuilders';

// ── ASCII builders (use directly for terminal / log / plain-text output) ─
//
// Phase 1 — IR → string. Mirrors the SVG builder family. Unicode
// box-drawing characters; one builder per diagram type. `sourceToAscii`
// is the one-call convenience for callers who only have a mermaid source.
export {
  buildFlowchartAscii,
  buildStateAscii,
  buildSequenceAscii,
  buildClassAscii,
  buildErAscii,
  buildMindmapAscii,
  buildGanttAscii,
  buildJourneyAscii,
  buildPieAscii,
  buildTimelineAscii,
  buildQuadrantAscii,
  buildGitGraphAscii,
  buildArchitectureAscii,
  buildC4Ascii,
} from './utils/diagrams/asciiBuilders';
export { sourceToAscii, asciiFromIR } from './utils/diagrams/asciiSource';

// XY charts, as SVG and as text.
export { buildXYChartSvg, buildXYChartAscii } from './utils/diagrams/xyChart';

// Stage timelines, as SVG and as text.
export { buildStageTimelineSvg, buildStageTimelineAscii } from './utils/diagrams/stageTimeline';

// ── Layout primitive ─────────────────────────────────────────────────────
export { layoutFlowchart } from './utils/diagrams/layout/dagreLayout';
export type { NodeSize } from './utils/diagrams/layout/dagreLayout';
export type { EdgeRoute } from './utils/diagrams/layout/edgeRouting';

// ── All IR / domain types ────────────────────────────────────────────────
export type * from './utils/diagrams/types';
