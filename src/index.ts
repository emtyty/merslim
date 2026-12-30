// Public API for `merslim`.
//
// Three entry points by use case:
//
// 1. Drop-in React component — give it a mermaid-style source string and
//    it renders the diagram natively:
//      <DiagramRenderer source={mermaidSource} dark={isDark} />
//
// 2. Programmatic IR → SVG (headless / SSR / build-time):
//      const result = await renderDiagram(source);
//      if (result.ok) result.output, result.warnings
//    Import from `merslim/headless` to leave React out entirely.
//
// 3. Renderer registry — extend with custom diagram types:
//      register({ type: 'myCustom', loader: () => import('./MyRenderer') });
//
// Call `bootstrapDiagramRenderers()` once at app startup before mounting
// any <DiagramRenderer/> instance. It lazily registers every built-in
// renderer; each one's code is only fetched the first time a diagram of
// that type appears.

// ── Components ───────────────────────────────────────────────────────────
export { default as DiagramRenderer } from './components/diagrams/DiagramRenderer';
export { default as DiagramExportToolbar } from './components/diagrams/DiagramExportToolbar';
export type { AsciiSource } from './components/diagrams/DiagramExportToolbar';

// Individual renderers, exported so callers who already have an IR can
// skip the source-string parsing step entirely. Static imports here mean
// the consumer's bundler will tree-shake renderers they don't reference.
export { default as FlowchartRenderer } from './components/diagrams/FlowchartRenderer';
export { default as CycleRenderer } from './components/diagrams/CycleRenderer';
export { default as ERRenderer } from './components/diagrams/ERRenderer';
export { default as PieRenderer } from './components/diagrams/PieRenderer';
export { default as QuadrantRenderer } from './components/diagrams/QuadrantRenderer';
export { default as XYChartRenderer } from './components/diagrams/XYChartRenderer';
export { default as StageTimelineRenderer } from './components/diagrams/StageTimelineRenderer';
export { default as JourneyRenderer } from './components/diagrams/JourneyRenderer';
export { default as SequenceRenderer } from './components/diagrams/SequenceRenderer';
export { default as ClassRenderer } from './components/diagrams/ClassRenderer';
export { default as StateRenderer } from './components/diagrams/StateRenderer';
export { default as GanttRenderer } from './components/diagrams/GanttRenderer';
export { default as TimelineRenderer } from './components/diagrams/TimelineRenderer';
export { default as MindmapRenderer } from './components/diagrams/MindmapRenderer';
export { default as ArchitectureRenderer } from './components/diagrams/ArchitectureRenderer';
export { default as C4Renderer } from './components/diagrams/C4Renderer';
export { default as GitGraphRenderer } from './components/diagrams/GitGraphRenderer';

// ── Registry + bootstrap ─────────────────────────────────────────────────
export { bootstrapDiagramRenderers } from './components/diagrams/bootstrap';
export {
  register,
  getRenderer,
  hasRenderer,
  _resetRegistry,
} from './utils/diagrams/registry';
export type {
  RendererHandle,
  RendererProps,
  RendererEntry,
  IRForType,
} from './utils/diagrams/registry';

// ── Parsers, builders, layout, IR types ─────────────────────────────────
export * from './headless';

// ── Export pipeline (clipboard / download / serialize) ──────────────────
export {
  toSvgString,
  svgToPngBlob,
  getSvgDimensions,
  downloadSvg,
  downloadPng,
  copySvgToClipboard,
  copyPngToClipboard,
  copyTextToClipboard,
  downloadText,
  INLINEABLE_STYLE_PROPS,
} from './utils/diagrams/export';
export type {
  SvgSource,
  PngOptions,
  SvgStringOptions,
} from './utils/diagrams/export';

// ── Dark-mode helpers ────────────────────────────────────────────────────
export { isDarkMode, watchDarkMode } from './components/diagrams/darkMode';

// ── Theme tokens ─────────────────────────────────────────────────────────
export { getDiagramTheme } from './components/diagrams/shared/theme';
