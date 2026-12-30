// One-call rendering: IR → SVG and source → SVG / ASCII, layout included.
//
// Callers with a custom layout can still use the position-taking builders
// (`buildFlowchartSvg`, `buildClassSvg`, ...) directly.

import { asciiFromIR } from './asciiSource';
import { cycleToSvg } from './cycle';
import { layoutFlowchart } from './layout/dagreLayout';
import { applyLook, isRightAngled, type DiagramLook } from './look';
import { findLabel, highlightList, isNone, isPath, itemLabels, noPaths, notFound, resolveHighlight, type Highlight } from './highlight';
import { parseAccent } from './presentation';
import { parseToIR } from './parser';
import { sequenceToSvg } from './sequenceSvg';
import {
  buildArchitectureSvg,
  buildC4Svg,
  buildFlowchartSvg,
  buildGanttSvg,
  buildGitGraphSvg,
  buildJourneySvg,
  buildPieSvg,
  buildQuadrantSvg,
  buildTimelineSvg,
  classToSvg,
  erToSvg,
  escXml,
  mindmapToSvg,
  palette,
  stateToSvg,
} from './svgBuilders';
import { buildXYChartSvg, xyChartLabels } from './xyChart';
import { buildStageTimelineSvg } from './stageTimeline';
import type { DiagramIR, DiagramType, FlowchartIR, ParseWarning } from './types';

export { classToSvg, cycleToSvg, erToSvg, mindmapToSvg, sequenceToSvg, stateToSvg };

export interface SvgOptions {
  dark?: boolean;
  /** Drawing mode. Default: what the source asks for, else `default`. */
  look?: DiagramLook;
  /** Brand color for the `presentation` look: hex, `rgb()` or a basic color
   *  name. Default: what the source asks for, else navy. */
  accent?: string;
  /** What to highlight: a label, a path (`A --> B`) or several of them, or `none`. Default: what the source
   *  asks for, else the largest bar or slice in the `presentation` look. */
  highlight?: Highlight;
  /** Outer canvas padding around the drawing. */
  padding?: number;
}

/** One-call flowchart → SVG. Internally runs dagre layout. */
export function flowchartToSvg(ir: FlowchartIR, options: SvgOptions = {}): string {
  const { nodePositions, edgeRoutes } = layoutFlowchart(ir, { rightAngles: isRightAngled(options.look) });
  return buildFlowchartSvg(ir, nodePositions, { ...options, edgeRoutes });
}

/** Any IR → SVG string. Covers every diagram type, no DOM needed. */
export function svgFromIR(ir: DiagramIR, options: SvgOptions = {}): string {
  switch (ir.type) {
    case 'flowchart':
      return flowchartToSvg(ir, options);
    case 'cycle':
      return cycleToSvg(ir, options);
    case 'sequence':
      return sequenceToSvg(ir, options);
    case 'class':
      return classToSvg(ir, options);
    case 'state':
      return stateToSvg(ir, options);
    case 'er':
      return erToSvg(ir, options);
    case 'mindmap':
      return mindmapToSvg(ir, options);
    case 'gantt':
      return buildGanttSvg(ir, options);
    case 'timeline':
      return buildTimelineSvg(ir, options);
    case 'pie':
      return buildPieSvg(ir, options);
    case 'quadrant':
      return buildQuadrantSvg(ir, options);
    case 'xychart':
      return buildXYChartSvg(ir, options);
    case 'stagetimeline':
      return buildStageTimelineSvg(ir, options);
    case 'journey':
      return buildJourneySvg(ir, options);
    case 'architecture':
      return buildArchitectureSvg(ir, options);
    case 'c4':
      return buildC4Svg(ir, options);
    case 'gitgraph':
      return buildGitGraphSvg(ir, options);
  }
}

/** Add a heading above a finished SVG, for types whose IR has no title. */
function withTitle(svg: string, title: string, dark: boolean, look?: DiagramLook): string {
  const box = svg.match(/viewBox="(\S+) (\S+) (\S+) (\S+)" width="\S+" height="\S+"/);
  if (!box) return svg;
  const [x, y, w, h] = box.slice(1).map(Number);
  const { common } = palette({ dark, look });
  const strip = 32;
  const heading = applyLook(
    `<rect x="${x}" y="${y - strip}" width="${w}" height="${strip + 1}" fill="${common.canvasBg}"/>` +
    `<text x="${x + w / 2}" y="${y}" text-anchor="middle" font-size="16" font-weight="700" fill="${common.text}">${escXml(title)}</text>`,
    look,
  );
  return svg
    .replace(box[0], `viewBox="${x} ${y - strip} ${w} ${h + strip}" width="${w}" height="${h + strip}"`)
    .replace(/<\/svg>\s*$/, () => `${heading}</svg>`);
}

/** Labels that `highlight` can name in this diagram. */
export function highlightLabels(ir: DiagramIR): string[] {
  return ir.type === 'xychart' ? xyChartLabels(ir) : itemLabels(ir);
}

/** What in `highlight` names nothing in this diagram, as messages. The rest
 *  is highlighted all the same. */
export function highlightProblems(ir: DiagramIR, highlight: Highlight): string[] {
  const wanted = highlightList(highlight) ?? [];
  if (ir.type !== 'xychart') return resolveHighlight(ir, wanted).problems;
  const labels = xyChartLabels(ir);
  return wanted.filter((w) => findLabel(labels, w).length === 0 && !isNone(w)).map((w) => (isPath(w) ? noPaths(w) : notFound(w)));
}

export type RenderResult =
  | { ok: true; type: DiagramType; output: string; warnings: ParseWarning[] }
  | { ok: false; error: string };

/** Mermaid source → SVG or text, together with everything the parser had to
 *  skip. Prefer this when the source is machine-written: an empty `warnings`
 *  means the diagram shows all of it. */
export async function renderDiagram(
  source: string,
  options: SvgOptions & { format?: 'svg' | 'ascii' } = {},
): Promise<RenderResult> {
  const parsed = await parseToIR(source);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { type, ir, warnings, title } = parsed;
  const look = options.look ?? parsed.look;
  const accent = options.accent ?? parsed.accent;
  if (accent !== undefined && !parseAccent(accent)) return { ok: false, error: `Unknown accent color "${accent}"` };
  const highlight = options.highlight ?? parsed.highlight;
  if (highlight !== undefined && options.format !== 'ascii') {
    // Options have no line of their own.
    const at = options.highlight === undefined ? source.split(/\r\n?|\n/).findIndex((l) => /\bhighlight["']?\s*:/.test(l)) : 0;
    for (const message of highlightProblems(ir, highlight)) warnings.push({ line: Math.max(0, at) + 1, message });
    warnings.sort((a, b) => a.line - b.line);
  }
  try {
    let output: string;
    if (options.format === 'ascii') {
      const text = asciiFromIR(ir) ?? '';
      output = title ? `${title}\n\n${text}` : text;
    } else {
      output = svgFromIR(ir, { ...options, look, accent, highlight });
      if (title) output = withTitle(output, title, options.dark ?? false, look);
    }
    return { ok: true, type, output, warnings };
  } catch (err) {
    return { ok: false, error: `Could not draw the diagram: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Mermaid source → SVG string, or null when it cannot be rendered. */
export async function sourceToSvg(source: string, options: SvgOptions = {}): Promise<string | null> {
  const result = await renderDiagram(source, options);
  return result.ok ? result.output : null;
}
