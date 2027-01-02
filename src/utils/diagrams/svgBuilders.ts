// Hand-built standalone SVG generators for each diagram type.
//
// The export pipeline previously cloned the live ReactFlow / vis-timeline DOM
// into a <foreignObject>. Browsers rasterize that unreliably (security
// constraints when an SVG-as-image references foreign HTML), so PNG export
// produced blank or partial output.
//
// db-schema solved the same problem by drawing the SVG by hand from its IR
// + dagre positions (see components/DbSchemaFlow.tsx#buildSvg). These
// builders apply the same approach to every native renderer:
//   - Pure SVG primitives (rect, line, path, text). No HTML, no foreignObject.
//   - Self-contained: ships with its own font-family and inline colors.
//   - Identical visual style to the on-screen renderer — colors, shapes, and
//     layout positions all match.

import type {
  ArchitectureIR,
  ArchitectureNode,
  C4Element,
  C4ElementKind,
  C4IR,
  ClassDiagramIR,
  ClassMember,
  ClassNode,
  ERDiagramIR,
  DbCardinality,
  EdgeArrow,
  EdgeIR,
  FlowchartIR,
  GanttDiagramIR,
  GitGraphIR,
  JourneyIR,
  MindmapIR,
  MindmapNode,
  NodeIR,
  NodeKind,
  PieChartIR,
  QuadrantChartIR,
  StateDiagramIR,
  StateNode,
  StyleIR,
  TimelineIR,
} from './types';
import { layoutFlowchart, routeFlowchartEdges } from './layout/dagreLayout';
import { TECHNICAL_SHADES, TECHNICAL_TASKS, applyLook, isRightAngled, type DiagramLook } from './look';
import { NOTE_FONT, NOTE_LINE_H, NOTE_PAD, boxesWithNotes, flowchartNotes, noteColors, notesByItem, showNote, stackNotes, type NoteBox } from './notes';
import { emphasize, faded, focusOn, highlightList, resolveHighlight, sectionKey, type Emphasis, type Highlight } from './highlight';
import { NOVA_SERIES, novaRoles, type NovaRoles } from './nova';
import { brandFor, brandText, sliceFills, withShadow, type Brand, type Swatch } from './presentation';
import {
  EDGE_LABEL_FONT_SIZE,
  EDGE_LABEL_LINE_HEIGHT,
  edgeLabelLines,
  edgeLabelSize,
  type EdgeRoute,
  type Point,
} from './layout/edgeRouting';
import {
  FLOW_WRAP,
  SLANT,
  SUBGRAPH_PADDING,
  SUBGRAPH_TITLE_FONT_SIZE,
  computeSubgraphBoxes,
  estimateTextWidth,
  flattenSubgraphs,
  flowchartNodeSize,
  splitOnBr,
  wrapText,
  type BBox,
} from './layout/flowchartGeometry';

export { splitOnBr };

// ── XML escaping ────────────────────────────────────────────────────────

export function escXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Color palettes (kept in sync with components/diagrams/shared/theme.ts) ─

interface KindColors {
  border: string;
  headerBg: string;
  accent: string;
  bodyBg: string;
  text: string;
  /** Lines on top of the fill, where outlines have the color of the fill. */
  detail?: string;
}

const LIGHT_KIND: Record<NodeKind, KindColors> = {
  service:  { border: '#86efac', headerBg: '#ecfdf5', accent: '#10b981', bodyBg: '#ffffff', text: '#064e3b' },
  database: { border: '#fcd34d', headerBg: '#fffbeb', accent: '#f59e0b', bodyBg: '#ffffff', text: '#78350f' },
  queue:    { border: '#fda4af', headerBg: '#fff1f2', accent: '#f43f5e', bodyBg: '#ffffff', text: '#881337' },
  storage:  { border: '#67e8f9', headerBg: '#ecfeff', accent: '#06b6d4', bodyBg: '#ffffff', text: '#164e63' },
  user:     { border: '#93c5fd', headerBg: '#eff6ff', accent: '#3b82f6', bodyBg: '#ffffff', text: '#1e3a8a' },
  client:   { border: '#c4b5fd', headerBg: '#f5f3ff', accent: '#8b5cf6', bodyBg: '#ffffff', text: '#4c1d95' },
  external: { border: '#cbd5e1', headerBg: '#f1f5f9', accent: '#64748b', bodyBg: '#ffffff', text: '#334155' },
  process:  { border: '#bfdbfe', headerBg: '#eff6ff', accent: '#60a5fa', bodyBg: '#ffffff', text: '#1e3a8a' },
  decision: { border: '#c4b5fd', headerBg: '#f5f3ff', accent: '#8b5cf6', bodyBg: '#faf5ff', text: '#4c1d95' },
  start:    { border: '#86efac', headerBg: '#ecfdf5', accent: '#10b981', bodyBg: '#ffffff', text: '#064e3b' },
  end:      { border: '#fda4af', headerBg: '#fff1f2', accent: '#f43f5e', bodyBg: '#ffffff', text: '#881337' },
  icon:     { border: '#cbd5e1', headerBg: '#ffffff', accent: '#64748b', bodyBg: '#ffffff', text: '#1e293b' },
  plain:    { border: '#cbd5e1', headerBg: '#f8fafc', accent: '#64748b', bodyBg: '#ffffff', text: '#1e293b' },
};

const DARK_KIND: Record<NodeKind, KindColors> = {
  service:  { border: '#10b981', headerBg: 'rgba(16,185,129,0.12)', accent: '#34d399', bodyBg: '#1e293b', text: '#a7f3d0' },
  database: { border: '#f59e0b', headerBg: 'rgba(245,158,11,0.12)', accent: '#fbbf24', bodyBg: '#1e293b', text: '#fde68a' },
  queue:    { border: '#f43f5e', headerBg: 'rgba(244,63,94,0.12)', accent: '#fb7185', bodyBg: '#1e293b', text: '#fecdd3' },
  storage:  { border: '#06b6d4', headerBg: 'rgba(6,182,212,0.12)', accent: '#22d3ee', bodyBg: '#1e293b', text: '#a5f3fc' },
  user:     { border: '#3b82f6', headerBg: 'rgba(59,130,246,0.12)', accent: '#60a5fa', bodyBg: '#1e293b', text: '#bfdbfe' },
  client:   { border: '#8b5cf6', headerBg: 'rgba(139,92,246,0.12)', accent: '#a78bfa', bodyBg: '#1e293b', text: '#ddd6fe' },
  external: { border: '#64748b', headerBg: 'rgba(100,116,139,0.12)', accent: '#94a3b8', bodyBg: '#1e293b', text: '#cbd5e1' },
  process:  { border: '#60a5fa', headerBg: 'rgba(96,165,250,0.12)', accent: '#93c5fd', bodyBg: '#1e293b', text: '#bfdbfe' },
  decision: { border: '#8b5cf6', headerBg: 'rgba(139,92,246,0.12)', accent: '#a78bfa', bodyBg: '#1e293b', text: '#ddd6fe' },
  start:    { border: '#10b981', headerBg: 'rgba(16,185,129,0.12)', accent: '#34d399', bodyBg: '#1e293b', text: '#a7f3d0' },
  end:      { border: '#f43f5e', headerBg: 'rgba(244,63,94,0.12)', accent: '#fb7185', bodyBg: '#1e293b', text: '#fecdd3' },
  icon:     { border: '#475569', headerBg: '#1e293b', accent: '#94a3b8', bodyBg: '#1e293b', text: '#e2e8f0' },
  plain:    { border: '#475569', headerBg: '#1e293b', accent: '#94a3b8', bodyBg: '#1e293b', text: '#e2e8f0' },
};

// The `modern` look: outline, pastel fill and text of one hue.
const modernKinds = (dark: boolean): Record<NodeKind, KindColors> => {
  const hue = (border: string, bodyBg: string, text: string): KindColors => ({ border, headerBg: bodyBg, accent: border, bodyBg, text });
  const green = dark ? hue('#2fc79b', '#113d33', '#bcf5e0') : hue('#139c75', '#bcf5e0', '#075740');
  const amber = dark ? hue('#e3ae45', '#453413', '#fff0bf') : hue('#d49923', '#fff0bf', '#6c4700');
  const red = dark ? hue('#f07f8e', '#4b1f2d', '#ffdbdf') : hue('#de586a', '#ffdbdf', '#8c203b');
  const cyan = dark ? hue('#43bdd4', '#123f4b', '#cdf3f9') : hue('#1c93ab', '#cdf3f9', '#0b4c5a');
  const blue = dark ? hue('#8aa2fb', '#20295c', '#dfe7ff') : hue('#4a6ff3', '#dfe7ff', '#1c2f80');
  const violet = dark ? hue('#b793ee', '#362558', '#ebdfff') : hue('#8a5bd0', '#ebdfff', '#4b2787');
  const indigo = dark ? hue('#9893d6', '#282652', '#eceaff') : hue('#605b98', '#edebfc', '#393666');
  return {
    service: green,
    database: amber,
    queue: red,
    storage: cyan,
    user: blue,
    client: violet,
    external: indigo,
    process: indigo,
    decision: violet,
    start: green,
    end: red,
    icon: indigo,
    plain: indigo,
  };
};

export interface PaletteCommon {
  canvasBg: string;
  edgeColor: string;
  edgeLabel: string;
  edgeLabelBg: string;
  text: string;
  subtle: string;
  border: string;
  subgraphBg: string;
  subgraphBorder: string;
  subgraphLabel: string;
  /** Factor on the width of edges. Default: 1. */
  edgeScale?: number;
  /** Radius of the bends in right-angled edges. Default: 0. */
  edgeRadius?: number;
}
const LIGHT_COMMON: PaletteCommon = {
  canvasBg: '#ffffff',
  edgeColor: '#94a3b8',
  edgeLabel: '#475569',
  edgeLabelBg: '#ffffff',
  text: '#1e293b',
  subtle: '#64748b',
  border: '#cbd5e1',
  subgraphBg: 'rgba(241, 245, 249, 0.5)',
  subgraphBorder: '#cbd5e1',
  subgraphLabel: '#475569',
};
const DARK_COMMON: PaletteCommon = {
  canvasBg: '#0f172a',
  edgeColor: '#64748b',
  edgeLabel: '#cbd5e1',
  edgeLabelBg: '#1e293b',
  text: '#e2e8f0',
  subtle: '#94a3b8',
  border: '#475569',
  subgraphBg: 'rgba(30, 41, 59, 0.5)',
  subgraphBorder: '#475569',
  subgraphLabel: '#94a3b8',
};

interface Palette {
  common: PaletteCommon;
  byKind: Record<NodeKind, KindColors>;
  /** Only for the `presentation` look. */
  brand?: Brand;
  /** Only for the `nova` look. */
  nova?: NovaRoles;
}

export function palette({ dark = false, look, accent }: Pick<BuildOptions, 'dark' | 'look' | 'accent'>): Palette {
  const common = dark ? DARK_COMMON : LIGHT_COMMON;
  if (look === 'modern') return { common, byKind: modernKinds(dark) };
  if (look === 'nova') return novaPalette(dark);
  if (look !== 'presentation') return { common, byKind: dark ? DARK_KIND : LIGHT_KIND };
  const brand = brandFor(accent, dark);
  const solid = ({ fill, text, detail }: Swatch): KindColors => ({ border: fill, headerBg: fill, accent: fill, bodyBg: fill, text, detail });
  const [main, second, third] = brand.tints.map(solid);
  return {
    brand,
    common: {
      ...common,
      edgeColor: dark ? '#94a3b8' : '#64748b',
      edgeLabel: common.text,
      edgeLabelBg: common.canvasBg,
      border: brand.border,
      subgraphBg: brand.soft.fill,
      subgraphBorder: brand.border,
      subgraphLabel: common.text,
      edgeScale: 1.4,
      edgeRadius: 8,
    },
    byKind: {
      service: main, process: main, plain: main, icon: main,
      database: second, queue: second, storage: second,
      start: third, end: third, user: third, client: third,
      external: solid(brand.neutral),
      decision: solid(brand.highlight),
    },
  };
}

/** Every kind is the same gray card: shape tells them apart. */
function novaPalette(dark: boolean): Palette {
  const nova = novaRoles(dark);
  const card: KindColors = { border: nova.line, headerBg: nova.elevated, accent: nova.line, bodyBg: nova.elevated, text: nova.fg };
  return {
    nova,
    common: {
      canvasBg: nova.content,
      edgeColor: nova.fgTertiary,
      edgeLabel: nova.fgSecondary,
      edgeLabelBg: nova.toolbar,
      text: nova.fg,
      subtle: nova.fgTertiary,
      border: nova.line,
      subgraphBg: nova.toolbar,
      subgraphBorder: nova.lineSubtle,
      subgraphLabel: nova.fgSecondary,
      edgeRadius: 8,
    },
    byKind: {
      service: card, database: card, queue: card, storage: card, user: card, client: card, process: card,
      decision: card, start: card, end: card, icon: card, plain: card,
      external: { ...card, bodyBg: nova.toolbar, text: nova.fgSecondary },
    },
  };
}

const FONT_FAMILY = '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO_FAMILY = '"Fira Code", ui-monospace, SFMono-Regular, Menlo, monospace';

export function tspans(lines: string[], x: number, lineHeight: number): string {
  return lines
    .map((l, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : lineHeight}">${escXml(l)}</tspan>`)
    .join('');
}

export interface BuildOptions {
  dark?: boolean;
  /** Drawing mode. Default: `default`. */
  look?: DiagramLook;
  /** Brand color for the `presentation` look: hex, `rgb()` or a basic color
   *  name. Anything else falls back to navy. */
  accent?: string;
  /** What to highlight: a label, a path (`A --> B`) or several of them, or
   *  `none`. Default: the largest bar or slice in the `presentation` look. */
  highlight?: Highlight;
  /** Edge paths from the layout, in edge order. Without them, edges run
   *  directly between the given node positions. */
  edgeRoutes?: (EdgeRoute | undefined)[];
  /** Outer canvas padding around the bounding box. Default: 32. */
  padding?: number;
}

// ── Common SVG header / arrow marker ────────────────────────────────────

export function arrowDef(id: string, color: string): string {
  return `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${color}"/></marker>`;
}

export function svgOpen(
  viewX: number,
  viewY: number,
  w: number,
  h: number,
  bg: string,
  title?: string,
): string {
  const label = (title ?? 'Diagram').trim() || 'Diagram';
  const titleEl = `<title>${escXml(label)}</title>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewX} ${viewY} ${w} ${h}" width="${w}" height="${h}" font-family='${FONT_FAMILY}' role="img" aria-label="${escXml(label)}">${titleEl}<rect x="${viewX}" y="${viewY}" width="${w}" height="${h}" fill="${bg}"/>`;
}

// ── Flowchart ────────────────────────────────────────────────────────────

export function buildFlowchartSvg(
  ir: FlowchartIR,
  positions: Map<string, { x: number; y: number }>,
  options: BuildOptions = {}
): string {
  const { common, byKind, brand } = palette(options);
  const focus = focusOn(ir, options);
  const padding = options.padding ?? 40;

  const boxes = new Map<string, BBox>();
  for (const node of ir.nodes) {
    const pos = positions.get(node.id);
    if (!pos) continue;
    const size = flowchartNodeSize(node);
    boxes.set(node.id, { x: pos.x, y: pos.y, width: size.width, height: size.height });
  }

  if (boxes.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  const notes = flowchartNotes(ir, boxes);
  const noted = boxesWithNotes(boxes, notes);
  const frames = computeSubgraphBoxes(ir, noted);

  const routes = options.edgeRoutes ?? routeFlowchartEdges(ir, boxes, frames, undefined, isRightAngled(options.look), noted);
  const drawn = ir.edges.map((e, i) => (e.kind === 'invisible' ? undefined : routes[i]));

  const { minX, minY, width, height } = canvasBounds([...noted.values(), ...frames.values()], drawn, ir.edges, padding);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, 'Flowchart diagram'));
  parts.push(`<defs>${flowMarkers(common)}</defs>`);

  // Subgraph frames — behind everything else, outer frames before inner ones
  for (const sg of flattenSubgraphs(ir.subgraphs)) {
    const frame = frames.get(sg.id);
    if (frame) parts.push(buildSubgraphFrame(sg.label, frame, common, sg.style));
  }

  parts.push(
    drawEdges(
      ir.edges.map((e, i) => ({
        route: drawn[i],
        label: e.label,
        dash: EDGE_DASH[e.kind ?? 'solid'],
        width: e.kind === 'thick' ? 2.5 : 1.5,
        start: FLOW_MARKER[e.arrow?.source ?? 'none'],
        end: FLOW_MARKER[e.arrow?.target ?? 'arrow'],
        emphasis: focus.line(i, e.source, e.target),
      })),
      common,
    ),
  );

  // Nodes
  for (const node of ir.nodes) {
    const box = boxes.get(node.id);
    if (!box) continue;
    const shape = buildFlowNode(node, box, applyStyle(byKind[node.kind], node.style), node.style);
    parts.push(focus.show(brand ? withShadow(shape, options.dark ?? false) : shape, node.id));
    for (const note of notes.get(node.id) ?? []) {
      parts.push(showNote(focus, drawNote({ ...note, x: box.x + note.x, y: box.y + note.y }, options), note.text, node.id));
    }
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look, true);
}

/** A note where its box says. */
export function drawNote(note: NoteBox, options: BuildOptions): string {
  const colors = noteColors(note.text, options.dark ?? false, palette(options));
  const x = note.x + NOTE_PAD / 2;
  return (
    `<rect x="${note.x}" y="${note.y}" width="${note.width}" height="${note.height}" rx="4" fill="${colors.fill}" stroke="${colors.border}" stroke-width="${colors.width}"/>` +
    `<text x="${x}" y="${note.y + 18}" font-size="${NOTE_FONT}" fill="${colors.text}">${tspans(note.lines, x, NOTE_LINE_H)}</text>`
  );
}

function buildSubgraphFrame(label: string, box: BBox, common: PaletteCommon, style?: StyleIR): string {
  const title = splitOnBr(label).join(' ');
  return (
    `<rect class="subgraph" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="12" fill="${escXml(style?.fill ?? common.subgraphBg)}" stroke="${escXml(style?.stroke ?? common.subgraphBorder)}" stroke-width="1.5"/>` +
    `<text x="${box.x + SUBGRAPH_PADDING}" y="${box.y + 22}" font-size="${SUBGRAPH_TITLE_FONT_SIZE}" font-weight="600" fill="${escXml(style?.color ?? common.subgraphLabel)}">${escXml(title)}</text>`
  );
}

// ── Edges (shared by all graph diagrams) ─────────────────────────────────

export const EDGE_DASH: Partial<Record<NonNullable<EdgeIR['kind']>, string>> = { dashed: '6 4', dotted: '2 3' };

export const FLOW_MARKER: Record<EdgeArrow, string | undefined> = {
  none: undefined,
  arrow: 'arr',
  biarrow: 'arr',
  open: 'arr-open',
  cross: 'arr-cross',
  circle: 'arr-circle',
};

function marker(id: string, w: number, h: number, body: string): string {
  return `<marker id="${id}" viewBox="0 0 ${w} ${h}" refX="${w - 1}" refY="${h / 2}" markerUnits="userSpaceOnUse" markerWidth="${w}" markerHeight="${h}" orient="auto-start-reverse">${body}</marker>`;
}

export function flowMarkers(common: PaletteCommon): string {
  const line = `fill="none" stroke="${common.edgeColor}" stroke-width="1.5"`;
  return (
    arrowDef('arr', common.edgeColor) +
    marker('arr-open', 12, 12, `<path d="M 2 1 L 11 6 L 2 11" ${line}/>`) +
    marker('arr-cross', 12, 12, `<path d="M 1 1 L 11 11 M 11 1 L 1 11" ${line}/>`) +
    marker('arr-circle', 12, 12, `<circle cx="6" cy="6" r="4.5" fill="${common.canvasBg}" stroke="${common.edgeColor}" stroke-width="1.5"/>`)
  );
}

interface DrawnEdge {
  route?: EdgeRoute;
  label?: string;
  dash?: string;
  width?: number;
  /** Marker ids for each end. */
  start?: string;
  end?: string;
  /** Short texts next to each end (cardinalities). */
  startText?: string;
  endText?: string;
  emphasis?: Emphasis;
  /** Instead of the colors all edges share. The markers are up to the caller. */
  color?: { line: string; text: string };
}

/** Text beside the line, just clear of the marker at that end. */
function endText(text: string | undefined, at: Point, next: Point, common: PaletteCommon): string {
  if (!text) return '';
  const vertical = Math.abs(next.y - at.y) >= Math.abs(next.x - at.x);
  const x = vertical ? at.x + 8 : at.x + Math.sign(next.x - at.x) * 24;
  const y = vertical ? at.y + (next.y > at.y ? 24 : -16) : at.y - 7;
  return `<text x="${x}" y="${y}" text-anchor="${vertical ? 'start' : 'middle'}" font-size="11" fill="${common.edgeLabel}">${escXml(text)}</text>`;
}

/** Path through right-angled `points` with rounded bends; null for others. */
function roundCorners(points: Point[], radius: number): string | null {
  const n = (v: number) => Math.round(v * 100) / 100;
  const stops = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 0.01);
  const lengths = stops.slice(1).map((p, i) => Math.hypot(p.x - stops[i].x, p.y - stops[i].y));
  if (stops.length < 2 || stops.slice(1).some((p, i) => Math.min(Math.abs(p.x - stops[i].x), Math.abs(p.y - stops[i].y)) >= 1)) return null;
  let d = `M ${n(stops[0].x)} ${n(stops[0].y)}`;
  for (let i = 1; i < stops.length - 1; i++) {
    const p = stops[i];
    const towards = (q: Point, length: number) => {
      const t = Math.min(radius, lengths[i - 1] / 2, lengths[i] / 2) / length;
      return `${n(p.x + (q.x - p.x) * t)} ${n(p.y + (q.y - p.y) * t)}`;
    };
    d += ` L ${towards(stops[i - 1], lengths[i - 1])} Q ${n(p.x)} ${n(p.y)} ${towards(stops[i + 1], lengths[i])}`;
  }
  const last = stops[stops.length - 1];
  return `${d} L ${n(last.x)} ${n(last.y)}`;
}

/** All lines first, then all labels, so no line crosses out a label. */
export function drawEdges(edges: DrawnEdge[], common: PaletteCommon): string {
  const lines: string[] = [];
  const labels: string[] = [];
  // Faded ones first and paths last, so that nothing crosses over those.
  const rank = (e: DrawnEdge) => (e.emphasis === 'faded' ? 0 : e.emphasis === 'onpath' ? 2 : 1);
  for (const e of [...edges].sort((a, b) => rank(a) - rank(b))) {
    if (!e.route) continue;
    const wrap = (markup: string) => emphasize(markup, e.emphasis);
    const ink = e.emphasis && e.emphasis !== 'faded' ? common.text : (e.color?.text ?? common.edgeLabel);
    const { points, label: at } = e.route;
    const d = (common.edgeRadius && roundCorners(points, common.edgeRadius)) || e.route.d;
    const dash = e.dash ? ` stroke-dasharray="${e.dash}"` : '';
    const start = e.start ? ` marker-start="url(#${e.start})"` : '';
    const end = e.end ? ` marker-end="url(#${e.end})"` : '';
    lines.push(wrap(`<path d="${d}" stroke="${e.color?.line ?? common.edgeColor}" stroke-width="${(e.width ?? 1.5) * (common.edgeScale ?? 1)}" fill="none"${dash}${start}${end}/>`));
    labels.push(wrap(endText(e.startText, points[0], points[1], common)));
    labels.push(wrap(endText(e.endText, points[points.length - 1], points[points.length - 2], common)));
    if (!e.label) continue;
    const text = edgeLabelLines(e.label);
    const { width, height } = edgeLabelSize(e.label);
    const y = at.y - ((text.length - 1) * EDGE_LABEL_LINE_HEIGHT) / 2 + 4;
    labels.push(wrap(
      `<rect x="${at.x - width / 2}" y="${at.y - height / 2}" width="${width}" height="${height}" fill="${common.edgeLabelBg}" rx="3"/>` +
        `<text x="${at.x}" y="${y}" text-anchor="middle" font-size="${EDGE_LABEL_FONT_SIZE}" font-weight="500" fill="${ink}">${text.length === 1 ? escXml(text[0]) : tspans(text, at.x, EDGE_LABEL_LINE_HEIGHT)}</text>`,
    ));
  }
  return lines.join('') + labels.join('');
}

/** Canvas around boxes, edges and edge labels. */
export function canvasBounds(
  boxes: BBox[],
  routes: (EdgeRoute | undefined)[],
  edges: { label?: string }[],
  padding: number,
): { minX: number; minY: number; width: number; height: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number, w = 0, h = 0) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const b of boxes) add(b.x, b.y, b.width, b.height);
  routes.forEach((route, i) => {
    if (!route) return;
    for (const p of route.points) add(p.x, p.y);
    const { width, height } = edgeLabelSize(edges[i].label);
    if (width) add(route.label.x - width / 2, route.label.y - height / 2, width, height);
  });
  minX -= padding;
  minY -= padding;
  return { minX, minY, width: Math.round(maxX + padding - minX), height: Math.round(maxY + padding - minY) };
}

export function applyStyle(c: KindColors, style?: StyleIR): KindColors {
  if (!style) return c;
  const text = style.color ?? (style.fill ? readableOn(style.fill) ?? c.text : c.text);
  // Solid shapes have no outline of their own, so it follows the new fill.
  const stroke = style.stroke ?? (c.detail && style.fill ? style.fill : c.border);
  return {
    ...c,
    border: escXml(stroke),
    accent: escXml(style.stroke ?? (style.fill ? stroke : c.accent)),
    bodyBg: escXml(style.fill ?? c.bodyBg),
    text: escXml(text),
    detail: c.detail && escXml(style.stroke ?? (style.fill ? text : c.detail)),
  };
}

/** Dark or light text for a hex background; null for other color syntaxes. */
function readableOn(color: string): string | null {
  const hex = color.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#1e293b' : '#ffffff';
}

/** Outline points for the straight-sided node shapes. */
function shapePoints(shape: NodeIR['shape'], b: BBox): string | null {
  const [l, r, t, m] = [b.x, b.x + b.width, b.y, b.y + b.height / 2];
  const bottom = b.y + b.height;
  const s = SLANT;
  switch (shape) {
    case 'hexagon':
      return `${l + s},${t} ${r - s},${t} ${r},${m} ${r - s},${bottom} ${l + s},${bottom} ${l},${m}`;
    case 'parallelogram':
      return `${l + s},${t} ${r},${t} ${r - s},${bottom} ${l},${bottom}`;
    case 'parallelogram-alt':
      return `${l},${t} ${r - s},${t} ${r},${bottom} ${l + s},${bottom}`;
    case 'trapezoid':
      return `${l + s},${t} ${r - s},${t} ${r},${bottom} ${l},${bottom}`;
    case 'trapezoid-alt':
      return `${l},${t} ${r},${t} ${r - s},${bottom} ${l + s},${bottom}`;
    case 'flag':
      return `${l},${t} ${r},${t} ${r},${bottom} ${l},${bottom} ${l + s},${m}`;
    default:
      return null;
  }
}

export function buildFlowNode(node: NodeIR, box: BBox, c: KindColors, style?: StyleIR): string {
  // Explicit line styles replace the defaults on the outline.
  const outline = (width: number) =>
    `stroke-width="${escXml(style?.strokeWidth ?? String(width))}"` +
    (style?.strokeDasharray ? ` stroke-dasharray="${escXml(style.strokeDasharray)}"` : '');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  if (node.kind === 'decision') {
    const left = box.x, right = box.x + box.width, top = box.y, bottom = box.y + box.height;
    const points = `${cx},${top} ${right},${cy} ${cx},${bottom} ${left},${cy}`;
    const lines = wrapText(node.label, FLOW_WRAP.decision);
    return (
      `<polygon points="${points}" fill="${c.bodyBg}" stroke="${c.accent}" ${outline(1.5)}/>` +
      `<text x="${cx}" y="${cy + 4 - (lines.length - 1) * 7}" text-anchor="middle" font-size="12" font-weight="600" fill="${c.text}">${tspans(lines, cx, 14)}</text>`
    );
  }

  if (node.kind === 'database') {
    // cylinder
    const rx = box.width / 2;
    const ry = 8;
    const top = box.y;
    const bottom = box.y + box.height;
    const path = `M ${box.x} ${top + ry} A ${rx} ${ry} 0 0 0 ${box.x + box.width} ${top + ry} L ${box.x + box.width} ${bottom - ry} A ${rx} ${ry} 0 0 1 ${box.x} ${bottom - ry} Z`;
    const ellipse = `<ellipse cx="${cx}" cy="${top + ry}" rx="${rx}" ry="${ry}" fill="${c.bodyBg}" stroke="${c.detail ?? c.accent}" stroke-width="${c.detail ? 1.5 : 2}"/>`;
    const lines = wrapText(node.label, FLOW_WRAP.rect);
    return (
      `<path d="${path}" fill="${c.bodyBg}" stroke="${c.border}" ${outline(1)}/>` +
      ellipse +
      `<text x="${cx}" y="${cy + 6 - (lines.length - 1) * 7}" text-anchor="middle" font-size="13" font-weight="500" fill="${c.text}">${tspans(lines, cx, 14)}</text>`
    );
  }

  if (node.kind === 'user' || node.kind === 'start' || node.kind === 'end') {
    const r = Math.min(box.width, box.height) / 2;
    const lines = wrapText(node.label, FLOW_WRAP.circle);
    return (
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c.bodyBg}" stroke="${c.accent}" ${outline(2)}/>` +
      (node.shape === 'double-circle' ? `<circle cx="${cx}" cy="${cy}" r="${r - 5}" fill="none" stroke="${c.detail ?? c.accent}" stroke-width="1"/>` : '') +
      `<text x="${cx}" y="${cy + 4 - (lines.length - 1) * 7}" text-anchor="middle" font-size="12" font-weight="600" fill="${c.text}">${tspans(lines, cx, 14)}</text>`
    );
  }

  if (node.kind === 'queue') {
    // double-rect (subroutine)
    const lines = wrapText(node.label, FLOW_WRAP.rect);
    return (
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="8" fill="${c.bodyBg}" stroke="${c.accent}" ${outline(1)}/>` +
      `<rect x="${box.x + 4}" y="${box.y + 4}" width="${box.width - 8}" height="${box.height - 8}" rx="5" fill="none" stroke="${c.detail ?? c.border}" stroke-width="1"/>` +
      `<text x="${cx}" y="${cy + 5 - (lines.length - 1) * 8}" text-anchor="middle" font-size="13" font-weight="500" fill="${c.text}">${tspans(lines, cx, 16)}</text>`
    );
  }

  const lines = wrapText(node.label, FLOW_WRAP.rect);
  const text = `<text x="${cx}" y="${cy + 4 - (lines.length - 1) * 8}" text-anchor="middle" font-size="13" font-weight="500" fill="${c.text}">${tspans(lines, cx, 16)}</text>`;

  const points = shapePoints(node.shape, box);
  if (points) {
    return `<polygon points="${points}" fill="${c.bodyBg}" stroke="${c.accent}" stroke-linejoin="round" ${outline(1.5)}/>${text}`;
  }
  if (node.shape === 'stadium') {
    return `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="${box.height / 2}" fill="${c.bodyBg}" stroke="${c.accent}" ${outline(1.5)}/>${text}`;
  }

  // Default rect, with an accent stripe that follows the rounded corners.
  const { x, y, height } = box;
  const stripe = `M ${x + 4} ${y + 2} A 10 10 0 0 0 ${x} ${y + 10} V ${y + height - 10} A 10 10 0 0 0 ${x + 4} ${y + height - 2} Z`;
  return (
    `<rect x="${x}" y="${y}" width="${box.width}" height="${height}" rx="10" fill="${c.bodyBg}" stroke="${c.border}" ${outline(1)}/>` +
    `<path class="accent" d="${stripe}" fill="${c.accent}"/>` +
    text
  );
}

// ── State diagram ────────────────────────────────────────────────────────

export interface StateBuildPositions {
  /** Top-level nodes: absolute top-left. */
  topLevel: Map<string, { x: number; y: number; width: number; height: number }>;
  /** Children inside composites: position relative to composite top-left. */
  children: Map<string, { x: number; y: number; width: number; height: number; parent: string }>;
}

export function buildStateSvg(
  ir: StateDiagramIR,
  positions: StateBuildPositions,
  options: BuildOptions = {}
): string {
  const { common, brand } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 40;

  const boxes = new Map<string, BBox>();
  for (const [id, p] of positions.topLevel) {
    boxes.set(id, p);
  }
  for (const [id, p] of positions.children) {
    const parent = boxes.get(p.parent);
    if (!parent) continue;
    boxes.set(id, { x: parent.x + p.x, y: parent.y + p.y, width: p.width, height: p.height });
  }

  if (boxes.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  const flow = stateToFlowchart(ir);
  const frames = new Map([...boxes].filter(([id]) => !flow.nodes.some((node) => node.id === id)));
  const routes = options.edgeRoutes ?? routeFlowchartEdges(flow, boxes, frames, undefined, isRightAngled(options.look));
  const { minX, minY, width, height } = canvasBounds([...boxes.values()], routes, ir.transitions, padding);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, 'State diagram'));
  parts.push(`<defs>${arrowDef('arr', common.edgeColor)}</defs>`);

  // Composite frames first (so they sit BEHIND children)
  for (const s of outerFirst(ir.states)) {
    if (s.kind !== 'composite') continue;
    const box = boxes.get(s.id);
    if (!box) continue;
    const headerBg = brand?.tints[3].fill ?? (dark ? '#1e293b' : '#f1f5f9');
    parts.push(
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="14" fill="${brand?.soft.fill ?? (dark ? 'rgba(15,23,42,0.5)' : '#ffffff')}"/>` +
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="32" rx="14" fill="${headerBg}"/>` +
      `<rect x="${box.x}" y="${box.y + 18}" width="${box.width}" height="14" fill="${headerBg}"/>` +
      `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="14" fill="none" stroke="${common.border}" stroke-width="1.5"/>` +
      `<line x1="${box.x}" y1="${box.y + 32}" x2="${box.x + box.width}" y2="${box.y + 32}" stroke="${common.border}" stroke-width="1"/>` +
      `<text x="${box.x + box.width / 2}" y="${box.y + 21}" text-anchor="middle" font-size="13" font-weight="600" fill="${brand?.tints[3].text ?? common.text}">${escXml(s.label || s.id)}</text>`
    );
  }

  parts.push(drawEdges(ir.transitions.map((t, i) => ({ route: routes[i], label: t.label, end: 'arr', emphasis: focus.line(i, t.source, t.target) })), common));

  // Non-composite states
  for (const s of ir.states) {
    if (s.kind === 'composite') continue;
    const box = boxes.get(s.id);
    if (!box) continue;
    parts.push(focus.show(buildStateBox(s, box, common, dark, brand), s.id));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

function buildStateBox(s: StateNode, box: BBox, common: PaletteCommon, dark: boolean, brand?: Brand): string {
  if (s.kind === 'start' || s.kind === 'end') {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const r = 12;
    const fill = s.kind === 'start' ? (dark ? '#e2e8f0' : '#0f172a') : (dark ? '#0f172a' : '#ffffff');
    const stroke = dark ? '#e2e8f0' : '#0f172a';
    const inner = s.kind === 'end'
      ? `<circle cx="${cx}" cy="${cy}" r="${r - 4}" fill="${dark ? '#e2e8f0' : '#0f172a'}"/>`
      : '';
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>${inner}`;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const colors = brand && (s.kind === 'choice' ? brand.highlight : brand.tints[0]);
  const fill = colors?.fill ?? (dark ? '#1e293b' : '#ffffff');
  const lift = (shape: string) => (brand ? withShadow(shape, dark) : shape);
  if (s.kind === 'choice') {
    const points = `${cx},${box.y} ${box.x + box.width},${cy} ${cx},${box.y + box.height} ${box.x},${cy}`;
    return lift(`<polygon points="${points}" fill="${fill}" stroke="${colors?.fill ?? common.subtle}" stroke-width="1.5"/>`);
  }
  if (s.kind === 'fork' || s.kind === 'join') {
    return `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="3" fill="${dark ? '#e2e8f0' : '#0f172a'}"/>`;
  }
  const lines = wrapText(s.label || s.id, FLOW_WRAP.rect);
  return (
    lift(`<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="14" fill="${fill}" stroke="${colors?.fill ?? common.border}" stroke-width="1.5"/>`) +
    `<text x="${cx}" y="${cy + 5 - (lines.length - 1) * 8}" text-anchor="middle" font-size="13" font-weight="500" fill="${colors?.text ?? common.text}">${lines.length === 1 ? escXml(lines[0]) : tspans(lines, cx, 16)}</text>`
  );
}

/** Sort so that every state comes after the composite it lives in. */
function outerFirst(states: StateNode[]): StateNode[] {
  const byId = new Map(states.map((s) => [s.id, s]));
  const depth = (s: StateNode): number => {
    let d = 0;
    for (let p = s.parent; p && d <= states.length; p = byId.get(p)?.parent) d++;
    return d;
  };
  return [...states].sort((a, b) => depth(a) - depth(b));
}

/** View a state diagram as a flowchart, for layout and edge routing.
 *  Composites with content become subgraphs. */
function stateToFlowchart(ir: StateDiagramIR): FlowchartIR {
  const filled = new Set(ir.states.map((s) => s.parent));
  const isGroup = (s: StateNode) => s.kind === 'composite' && filled.has(s.id);
  const nested = (parent: string | undefined, depth = 0): FlowchartIR['subgraphs'] =>
    depth > ir.states.length
      ? []
      : ir.states
          .filter((s) => isGroup(s) && s.parent === parent)
          .map((s) => ({ id: s.id, label: s.label || s.id, subgraphs: nested(s.id, depth + 1) }));
  const kinds: Partial<Record<StateNode['kind'], NodeKind>> = { start: 'start', end: 'end', choice: 'decision' };
  return {
    type: 'flowchart',
    direction: ir.direction ?? 'TB',
    nodes: ir.states
      .filter((s) => !isGroup(s))
      .map((s) => ({ id: s.id, label: s.label || s.id, kind: kinds[s.kind] ?? 'process', subgraph: s.parent })),
    edges: ir.transitions.map((t) => ({ source: t.source, target: t.target, label: t.label })),
    subgraphs: nested(undefined),
  };
}

function stateSize(s: StateNode, horizontal: boolean): { width: number; height: number } {
  if (s.kind === 'start' || s.kind === 'end') return { width: 24, height: 24 };
  if (s.kind === 'choice') return { width: 40, height: 40 };
  if (s.kind === 'fork' || s.kind === 'join') return horizontal ? { width: 8, height: 90 } : { width: 90, height: 8 };
  return flowchartNodeSize({ id: s.id, label: s.label || s.id, kind: 'process' });
}

/** One-call state diagram → SVG, including nested composites. */
export function stateToSvg(ir: StateDiagramIR, options: BuildOptions = {}): string {
  const flow = stateToFlowchart(ir);
  const horizontal = flow.direction === 'LR' || flow.direction === 'RL';
  const nodeSizes = new Map(ir.states.map((s) => [s.id, stateSize(s, horizontal)]));
  const { nodePositions, edgeRoutes } = layoutFlowchart(flow, { rightAngles: isRightAngled(options.look), nodeSizes, nodeSeparation: 50, rankSeparation: 60 });
  const boxes = new Map([...nodePositions].map(([id, pos]) => [id, { ...pos, ...nodeSizes.get(id)! }]));
  const topLevel = new Map([...computeSubgraphBoxes(flow, boxes), ...boxes]);
  return buildStateSvg(ir, { topLevel, children: new Map() }, { ...options, edgeRoutes });
}

// ── Class diagram ────────────────────────────────────────────────────────

export function buildClassSvg(
  ir: ClassDiagramIR,
  positions: Map<string, { x: number; y: number; width: number; height: number }>,
  options: BuildOptions = {}
): string {
  const { common, brand } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 40;

  if (positions.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  const routes = options.edgeRoutes ?? routeFlowchartEdges(classToFlowchart(ir), positions, new Map(), undefined, isRightAngled(options.look));
  const { minX, minY, width, height } = canvasBounds([...positions.values()], routes, ir.relations, padding);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, 'Class diagram'));
  parts.push(`<defs>${classMarkers(common)}</defs>`);

  parts.push(
    drawEdges(
      ir.relations.map((rel, i) => {
        // Routes run from parent to child for relations laid out that way.
        const flipped = isUpward(rel);
        const tail = rel.kind === 'composition' ? 'diamond' : rel.kind === 'aggregation' ? 'diamond-open' : undefined;
        const head =
          rel.kind === 'inheritance' || rel.kind === 'realization'
            ? 'triangle'
            : rel.kind === 'dependency' || rel.directed
              ? 'arr-open'
              : undefined;
        return {
          route: routes[i],
          label: rel.label,
          dash: rel.kind === 'dependency' || rel.kind === 'realization' ? '6 4' : undefined,
          start: flipped ? head : tail,
          end: flipped ? tail : head,
          startText: flipped ? rel.targetCardinality : rel.sourceCardinality,
          endText: flipped ? rel.sourceCardinality : rel.targetCardinality,
          emphasis: focus.line(i, rel.source, rel.target),
        };
      }),
      common,
    ),
  );

  // Class nodes
  for (const cls of ir.classes) {
    const p = positions.get(cls.id);
    if (!p) continue;
    parts.push(focus.show(buildClassNode(cls, p, common, dark, brand), cls.id));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

function classMarkers(common: PaletteCommon): string {
  const outline = (fill: string) => `fill="${fill}" stroke="${common.edgeColor}" stroke-width="1.5" stroke-linejoin="round"`;
  return (
    flowMarkers(common) +
    marker('triangle', 16, 16, `<path d="M 2 2 L 15 8 L 2 14 Z" ${outline(common.canvasBg)}/>`) +
    marker('diamond', 20, 12, `<path d="M 1 6 L 10 1.5 L 19 6 L 10 10.5 Z" ${outline(common.edgeColor)}/>`) +
    marker('diamond-open', 20, 12, `<path d="M 1 6 L 10 1.5 L 19 6 L 10 10.5 Z" ${outline(common.canvasBg)}/>`)
  );
}

/** Parents and interfaces go above what derives from them. */
const isUpward = (rel: ClassDiagramIR['relations'][number]) => rel.kind === 'inheritance' || rel.kind === 'realization';

function classToFlowchart(ir: ClassDiagramIR): FlowchartIR {
  return {
    type: 'flowchart',
    direction: ir.direction ?? 'TB',
    nodes: ir.classes.map((c) => ({ id: c.id, label: c.label, kind: 'process' })),
    edges: ir.relations.map((r) =>
      isUpward(r) ? { source: r.target, target: r.source, label: r.label } : { source: r.source, target: r.target, label: r.label },
    ),
  };
}

const CLASS_MEMBER_FONT = 11;
const CLASS_CHAR_WIDTH = 6.7;
const classHeaderHeight = (cls: ClassNode) => (cls.stereotype ? 44 : 30);

function memberSignature(m: ClassMember): string {
  return m.kind === 'method'
    ? `${m.name}(${m.parameters ?? ''})${m.returnType ? `: ${m.returnType}` : ''}`
    : `${m.name}${m.returnType ? `: ${m.returnType}` : ''}`;
}

function classSize(cls: ClassNode): { width: number; height: number } {
  const members = cls.members.map((m) => memberSignature(m).length * CLASS_CHAR_WIDTH + 34);
  const width = Math.max(150, estimateTextWidth(cls.label, 13) + 32, ...members);
  return {
    width: Math.ceil(Math.min(width, 460)),
    height: Math.max(classHeaderHeight(cls) + 34, classHeaderHeight(cls) + 12 + cls.members.length * 18),
  };
}

/** One-call class diagram → SVG. */
export function classToSvg(ir: ClassDiagramIR, options: BuildOptions = {}): string {
  const nodeSizes = new Map(ir.classes.map((c) => [c.id, classSize(c)]));
  const { nodePositions, edgeRoutes } = layoutFlowchart(classToFlowchart(ir), { rightAngles: isRightAngled(options.look), nodeSizes, nodeSeparation: 50, rankSeparation: 70 });
  const positions = new Map([...nodePositions].map(([id, pos]) => [id, { ...pos, ...nodeSizes.get(id)! }]));
  return buildClassSvg(ir, positions, { ...options, edgeRoutes });
}

const VIS_SYMBOL: Record<string, string> = { public: '+', private: '-', protected: '#', package: '~' };

function buildClassNode(cls: ClassNode, p: { x: number; y: number; width: number; height: number }, common: PaletteCommon, dark: boolean, brand?: Brand): string {
  const headerBg = brand?.tints[0].fill ?? (dark ? '#1e293b' : '#f1f5f9');
  const card = `<rect width="${p.width}" height="${p.height}" rx="8" fill="${dark ? '#0f172a' : '#ffffff'}"/>`;
  const headerH = classHeaderHeight(cls);
  const rowH = 18;
  const attrs = cls.members.filter((m) => m.kind === 'attribute');
  const methods = cls.members.filter((m) => m.kind === 'method');

  const parts: string[] = [];
  parts.push(`<g transform="translate(${p.x},${p.y})">`);
  parts.push(brand ? withShadow(card, dark) : card);
  parts.push(`<rect width="${p.width}" height="${headerH}" rx="8" fill="${headerBg}"/>`);
  parts.push(`<rect y="${headerH - 8}" width="${p.width}" height="8" fill="${headerBg}"/>`);
  // Outlined last, so the header does not cover the line.
  parts.push(`<rect width="${p.width}" height="${p.height}" rx="8" fill="none" stroke="${common.border}" stroke-width="1"/>`);
  parts.push(`<line x1="0" y1="${headerH}" x2="${p.width}" y2="${headerH}" stroke="${common.border}"/>`);
  if (cls.stereotype) {
    parts.push(`<text x="${p.width / 2}" y="17" text-anchor="middle" font-size="10" font-style="italic" fill="${brand?.tints[0].text ?? common.subtle}">«${escXml(cls.stereotype)}»</text>`);
  }
  parts.push(`<text x="${p.width / 2}" y="${headerH - 10}" text-anchor="middle" font-size="13" font-weight="600" fill="${brand?.tints[0].text ?? common.text}">${escXml(cls.label)}</text>`);

  let y = headerH + 14;
  for (const m of attrs) {
    parts.push(buildClassMember(m, y, p.width, common));
    y += rowH;
  }
  if (attrs.length > 0 && methods.length > 0) {
    parts.push(`<line x1="6" y1="${y - 6}" x2="${p.width - 6}" y2="${y - 6}" stroke="${common.border}" stroke-dasharray="3 2"/>`);
    y += 4;
  }
  for (const m of methods) {
    parts.push(buildClassMember(m, y, p.width, common));
    y += rowH;
  }
  parts.push('</g>');
  return parts.join('');
}

function buildClassMember(m: ClassMember, y: number, width: number, common: PaletteCommon): string {
  const sym = m.visibility ? VIS_SYMBOL[m.visibility] ?? '' : '';
  const sig = memberSignature(m);
  const max = Math.max(8, Math.floor((width - 30) / CLASS_CHAR_WIDTH));
  return (
    `<text x="10" y="${y}" font-family='${MONO_FAMILY}' font-size="${CLASS_MEMBER_FONT}" fill="${common.subtle}">${escXml(sym)}</text>` +
    `<text x="22" y="${y}" font-family='${MONO_FAMILY}' font-size="${CLASS_MEMBER_FONT}" fill="${common.text}">${escXml(sig.length > max ? sig.slice(0, max - 1) + '…' : sig)}</text>`
  );
}

// ── ER diagram ───────────────────────────────────────────────────────────
//
// Mirrors components/DbSchemaFlow.tsx#buildSvg, parameterized over a
// position map and the dark flag.

export function buildErSvg(
  ir: ERDiagramIR,
  positions: Map<string, { x: number; y: number; width: number; height: number }>,
  options: BuildOptions = {}
): string {
  const { common, brand } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const headerBg = brand?.tints[0].fill ?? (dark ? '#1e293b' : '#f8fafc');
  const padding = options.padding ?? 40;
  const HEADER_H = 34;
  const ROW_H = 26;

  if (positions.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  // Hand-built schemas may link actual columns; those edges run row to row.
  const columnOf = (table: string, col: string) =>
    ir.schema.tables.find((t) => t.name === table)?.columns.findIndex((c) => c.name === col) ?? -1;
  const byColumn = ir.schema.relations.map((r) => columnOf(r.fromTable, r.fromCol) >= 0 || columnOf(r.toTable, r.toCol) >= 0);
  const flow = erToFlowchart(ir);
  const routes = (options.edgeRoutes ?? routeFlowchartEdges(flow, positions, new Map(), undefined, isRightAngled(options.look))).map((r, i) => (byColumn[i] ? undefined : r));
  const { minX, minY, width, height } = canvasBounds([...positions.values()], routes, flow.edges, padding);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, 'Entity-relationship diagram'));
  parts.push(`<defs>${erMarkers(common)}</defs>`);

  parts.push(
    drawEdges(
      ir.schema.relations.map((rel, i) => ({
        route: routes[i],
        label: rel.fromCol || undefined,
        dash: rel.identifying ? undefined : '5 4',
        start: rel.cardinality && ER_MARKER[rel.cardinality.from],
        end: rel.cardinality ? ER_MARKER[rel.cardinality.to] : 'arr',
        emphasis: focus.line(i, rel.fromTable, rel.toTable),
      })),
      common,
    ),
  );
  for (const [i, rel] of ir.schema.relations.entries()) {
    if (!byColumn[i]) continue;
    const fromTable = ir.schema.tables.find((t) => t.name === rel.fromTable);
    const toTable = ir.schema.tables.find((t) => t.name === rel.toTable);
    if (!fromTable || !toTable) continue;
    const fromPos = positions.get(rel.fromTable);
    const toPos = positions.get(rel.toTable);
    if (!fromPos || !toPos) continue;

    const fromColIdx = fromTable.columns.findIndex((c) => c.name === rel.fromCol);
    const toColIdx = toTable.columns.findIndex((c) => c.name === rel.toCol);
    const fy = fromColIdx >= 0
      ? fromPos.y + HEADER_H + fromColIdx * ROW_H + ROW_H / 2
      : fromPos.y + fromPos.height / 2;
    const ty = toColIdx >= 0
      ? toPos.y + HEADER_H + toColIdx * ROW_H + ROW_H / 2
      : toPos.y + toPos.height / 2;
    const goRight = (toPos.x + toPos.width / 2) > (fromPos.x + fromPos.width / 2);
    const fx = goRight ? fromPos.x + fromPos.width : fromPos.x;
    const tx = goRight ? toPos.x : toPos.x + toPos.width;
    const cp = Math.max(40, Math.abs(tx - fx) * 0.55);
    const c1x = goRight ? fx + cp : fx - cp;
    const c2x = goRight ? tx - cp : tx + cp;
    const d = options.look === 'technical' ? `H ${(fx + tx) / 2} V ${ty} H ${tx}` : `C ${c1x} ${fy}, ${c2x} ${ty}, ${tx} ${ty}`;
    const emphasis = focus.line(i, rel.fromTable, rel.toTable);
    parts.push(emphasize(`<path d="M ${fx} ${fy} ${d}" stroke="${common.edgeColor}" stroke-width="${1.4 * (common.edgeScale ?? 1)}" fill="none" stroke-dasharray="5 4" marker-end="url(#arr)"/>`, emphasis));
    const lx = (fx + tx) / 2;
    const ly = (fy + ty) / 2 - 5;
    const labelText = fromColIdx >= 0 ? 'FK' : rel.fromCol;
    const labelLines = splitOnBr(labelText);
    const labelY = ly - (labelLines.length - 1) * 5;
    parts.push(emphasize(`<text x="${lx}" y="${labelY}" font-size="9" font-style="italic" fill="${common.subtle}" text-anchor="middle">${tspans(labelLines, lx, 10)}</text>`, emphasis));
  }

  // Tables
  for (const table of ir.schema.tables) {
    const p = positions.get(table.name);
    if (!p) continue;
    const first = parts.length;
    parts.push(`<g transform="translate(${p.x},${p.y})">`);
    const card = `<rect width="${p.width}" height="${p.height}" rx="8" fill="${dark ? '#0f172a' : '#ffffff'}"/>`;
    parts.push(brand ? withShadow(card, dark) : card);
    parts.push(`<rect x="0.5" y="0.5" width="${p.width - 1}" height="${HEADER_H - 1}" rx="7.5" fill="${headerBg}"/>`);
    if (table.columns.length) parts.push(`<rect y="${HEADER_H - 8}" x="0.5" width="${p.width - 1}" height="8" fill="${headerBg}"/>`);
    // Outlined last, so the header does not cover the line.
    parts.push(`<rect width="${p.width}" height="${p.height}" rx="8" fill="none" stroke="${common.border}" stroke-width="1"/>`);
    if (table.columns.length) parts.push(`<line x1="0" y1="${HEADER_H}" x2="${p.width}" y2="${HEADER_H}" stroke="${common.border}"/>`);
    parts.push(`<text x="12" y="${HEADER_H / 2 + 5}" font-family='${MONO_FAMILY}' font-size="12" font-weight="600" fill="${brand?.tints[0].text ?? common.text}">${escXml(table.name)}</text>`);
    for (let i = 0; i < table.columns.length; i++) {
      const col = table.columns[i];
      const rowY = HEADER_H + i * ROW_H;
      const textY = rowY + ROW_H / 2 + 3;
      if (i > 0) {
        parts.push(`<line x1="8" y1="${rowY}" x2="${p.width - 8}" y2="${rowY}" stroke="${dark ? '#1e293b' : '#f1f5f9'}"/>`);
      }
      const nameColor = brand && (col.isPK || col.isFK) ? brand.ink : col.isPK ? '#d97706' : col.isFK ? '#0284c7' : (dark ? '#cbd5e1' : '#475569');
      const marker = col.isPK ? '🔑' : col.isFK ? '↗' : '·';
      parts.push(`<text x="14" y="${textY}" font-size="10" fill="${nameColor}">${marker}</text>`);
      parts.push(`<text x="28" y="${textY}" font-family='${MONO_FAMILY}' font-size="11" font-weight="${col.isPK ? '600' : '400'}" fill="${nameColor}">${escXml(col.name)}</text>`);
      parts.push(`<text x="${p.width - 12}" y="${textY}" text-anchor="end" font-family='${MONO_FAMILY}' font-size="10" fill="${common.subtle}">${escXml(col.type)}</text>`);
    }
    parts.push('</g>');
    parts.push(focus.show(parts.splice(first).join(''), table.name));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

const ER_MARKER: Record<DbCardinality, string> = {
  one: 'er-one',
  'zero-or-one': 'er-zero-one',
  'one-or-many': 'er-many',
  'zero-or-many': 'er-zero-many',
};

/** Crow's-foot ends. The table is on the right-hand side of each drawing. */
function erMarkers(common: PaletteCommon): string {
  const line = (d: string) => `<path d="${d}" fill="none" stroke="${common.edgeColor}" stroke-width="1.5"/>`;
  const ring = (cx: number) => `<circle cx="${cx}" cy="7" r="4" fill="${common.canvasBg}" stroke="${common.edgeColor}" stroke-width="1.5"/>`;
  const foot = line('M 11 7 L 21 1.5 M 11 7 L 21 12.5');
  return (
    arrowDef('arr', common.edgeColor) +
    marker('er-one', 22, 14, line('M 11 1.5 V 12.5 M 15 1.5 V 12.5')) +
    marker('er-zero-one', 22, 14, ring(8) + line('M 15 1.5 V 12.5')) +
    marker('er-many', 22, 14, line('M 8 1.5 V 12.5') + foot) +
    marker('er-zero-many', 22, 14, ring(6.5) + foot)
  );
}

function erToFlowchart(ir: ERDiagramIR): FlowchartIR {
  return {
    type: 'flowchart',
    direction: 'LR',
    nodes: ir.schema.tables.map((t) => ({ id: t.name, label: t.name, kind: 'process' })),
    edges: ir.schema.relations.map((r) => ({ source: r.fromTable, target: r.toTable, label: r.fromCol || undefined })),
  };
}

/** One-call ER diagram → SVG. */
export function erToSvg(ir: ERDiagramIR, options: BuildOptions = {}): string {
  const nodeSizes = new Map(
    ir.schema.tables.map((t) => {
      const rows = t.columns.map((c) => (c.name.length + c.type.length) * CLASS_CHAR_WIDTH + 64);
      const width = Math.max(200, t.name.length * 7.4 + 28, ...rows);
      return [t.name, { width: Math.ceil(width), height: 34 + t.columns.length * 26 }];
    }),
  );
  const { nodePositions, edgeRoutes } = layoutFlowchart(erToFlowchart(ir), { rightAngles: isRightAngled(options.look), nodeSizes, nodeSeparation: 50, rankSeparation: 90 });
  const positions = new Map([...nodePositions].map(([id, pos]) => [id, { ...pos, ...nodeSizes.get(id)! }]));
  return buildErSvg(ir, positions, { ...options, edgeRoutes });
}

// ── Mindmap ──────────────────────────────────────────────────────────────

export function buildMindmapSvg(
  ir: MindmapIR,
  positions: Map<string, { x: number; y: number; width: number; height: number; depth: number }>,
  options: BuildOptions = {}
): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 60;

  if (positions.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of positions.values()) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.width);
    maxY = Math.max(maxY, p.y + p.height);
  }
  minX -= padding; minY -= padding; maxX += padding; maxY += padding;
  const width = Math.round(maxX - minX);
  const height = Math.round(maxY - minY);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, ir.root.label || 'Mindmap'));

  // Edges (parent → child)
  const collect = (node: MindmapNode) => {
    const p = positions.get(node.id);
    if (!p) return;
    for (const c of node.children) {
      const cp = positions.get(c.id);
      if (!cp) continue;
      const fx = p.x + p.width / 2;
      const fy = p.y + p.height / 2;
      const tx = cp.x + cp.width / 2;
      const ty = cp.y + cp.height / 2;
      const c1x = fx + (tx - fx) * 0.4;
      const c2x = fx + (tx - fx) * 0.6;
      // Turn half way through the gap between the two columns.
      const turn = tx > fx ? (p.x + p.width + cp.x) / 2 : (p.x + cp.x + cp.width) / 2;
      const d = options.look === 'technical' ? `H ${turn} V ${ty} H ${tx}` : `C ${c1x} ${fy}, ${c2x} ${ty}, ${tx} ${ty}`;
      parts.push(focus.show(`<path d="M ${fx} ${fy} ${d}" stroke="${common.edgeColor}" stroke-width="${1.5 * (common.edgeScale ?? 1)}" fill="none"/>`, c.id));
      collect(c);
    }
  };
  collect(ir.root);

  const palettes = brand?.tints.map((t) => ({ bg: t.fill, border: t.fill, text: t.text })) ?? (nova && [
    { bg: nova.accent, border: nova.accent, text: nova.onAccent },
    { bg: nova.elevated, border: nova.lineStrong, text: nova.fg },
    { bg: nova.toolbar, border: nova.line, text: nova.fgSecondary },
  ]) ?? [
    dark
      ? { bg: '#e2e8f0', border: '#f8fafc', text: '#0f172a' }
      : { bg: '#1e293b', border: '#0f172a', text: '#f8fafc' },
    dark
      ? { bg: 'rgba(59,130,246,0.20)', border: '#60a5fa', text: '#bfdbfe' }
      : { bg: '#dbeafe', border: '#3b82f6', text: '#1e3a8a' },
    dark
      ? { bg: 'rgba(16,185,129,0.20)', border: '#34d399', text: '#a7f3d0' }
      : { bg: '#dcfce7', border: '#10b981', text: '#064e3b' },
    dark
      ? { bg: 'rgba(245,158,11,0.20)', border: '#fbbf24', text: '#fde68a' }
      : { bg: '#fef3c7', border: '#f59e0b', text: '#78350f' },
    dark
      ? { bg: 'rgba(244,63,94,0.20)', border: '#fb7185', text: '#fecdd3' }
      : { bg: '#fee2e2', border: '#f43f5e', text: '#881337' },
    dark
      ? { bg: 'rgba(139,92,246,0.20)', border: '#a78bfa', text: '#ddd6fe' }
      : { bg: '#ede9fe', border: '#8b5cf6', text: '#4c1d95' },
  ];

  // Nodes
  const renderNode = (node: MindmapNode) => {
    const p = positions.get(node.id);
    if (!p) return;
    const c = palettes[Math.min(p.depth, palettes.length - 1)];
    const isRoot = p.depth === 0;
    const lines = wrapText(node.label, MINDMAP_WRAP);
    const first = parts.length;
    const radius = node.shape === 'circle' ? Math.min(p.width, p.height) / 2 : node.shape === 'rounded' ? 999 : node.shape === 'square' ? 4 : 12;
    // Dark fills are translucent; back them so the connectors stay hidden.
    if (dark) parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="${radius}" ry="${radius}" fill="${common.canvasBg}"/>`);
    const shape = `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="${radius}" ry="${radius}" fill="${c.bg}" stroke="${c.border}" stroke-width="2"/>`;
    parts.push(brand ? withShadow(shape, dark) : shape);
    parts.push(
      `<text x="${p.x + p.width / 2}" y="${p.y + p.height / 2 + 4 - (lines.length - 1) * 8}" text-anchor="middle" font-size="${isRoot ? 14 : 12}" font-weight="${isRoot ? 700 : 500}" fill="${c.text}">${lines.length === 1 ? escXml(lines[0]) : tspans(lines, p.x + p.width / 2, 16)}</text>`
    );
    parts.push(focus.show(parts.splice(first).join(''), node.id));
    for (const child of node.children) renderNode(child);
  };
  renderNode(ir.root);

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

const MINDMAP_WRAP = 28;

/** One-call mindmap → SVG. Branches fan out to both sides of the root, and
 *  every subtree gets its own vertical band, so nothing overlaps. */
export function mindmapToSvg(ir: MindmapIR, options: BuildOptions = {}): string {
  const GAP_X = 56;
  const GAP_Y = 14;
  const positions = new Map<string, { x: number; y: number; width: number; height: number; depth: number }>();
  const size = (node: MindmapNode, depth: number) => {
    const lines = wrapText(node.label, MINDMAP_WRAP);
    const text = Math.max(...lines.map((l) => estimateTextWidth(l, depth === 0 ? 14 : 12)));
    const width = Math.max(depth === 0 ? 100 : 64, Math.ceil(text) + 32);
    const height = (depth === 0 ? 44 : 32) + (lines.length - 1) * 16;
    // Circles are drawn as pills, which need room at the ends.
    return { width: node.shape === 'circle' ? width + 12 : width, height };
  };
  const heights = new Map<MindmapNode, number>();
  const measure = (node: MindmapNode, depth: number): number => {
    const children = node.children.map((c) => measure(c, depth + 1));
    const total = children.reduce((a, b) => a + b + GAP_Y, -GAP_Y);
    const h = Math.max(size(node, depth).height, children.length ? total : 0);
    heights.set(node, h);
    return h;
  };
  measure(ir.root, 0);

  // `edge` is the x nearest the root; `side` is 1 to the right, -1 to the left.
  const place = (nodes: MindmapNode[], edge: number, side: 1 | -1, depth: number) => {
    const total = nodes.reduce((a, c) => a + heights.get(c)! + GAP_Y, -GAP_Y);
    return (centerY: number): void => {
      let y = centerY - total / 2;
      for (const node of nodes) {
        const { width, height } = size(node, depth);
        const h = heights.get(node)!;
        const x = side === 1 ? edge : edge - width;
        positions.set(node.id, { x, y: y + (h - height) / 2, width, height, depth });
        place(node.children, side === 1 ? x + width + GAP_X : x - GAP_X, side, depth + 1)(y + h / 2);
        y += h + GAP_Y;
      }
    };
  };

  const root = size(ir.root, 0);
  positions.set(ir.root.id, { x: -root.width / 2, y: -root.height / 2, ...root, depth: 0 });
  // Fill the right side first, until it holds half of the total height.
  const half = ir.root.children.reduce((a, c) => a + heights.get(c)!, 0) / 2;
  const right: MindmapNode[] = [];
  let used = 0;
  for (const child of ir.root.children) {
    if (used >= half) break;
    right.push(child);
    used += heights.get(child)!;
  }
  place(right, root.width / 2 + GAP_X, 1, 1)(0);
  place(ir.root.children.slice(right.length), -root.width / 2 - GAP_X, -1, 1)(0);
  return buildMindmapSvg(ir, positions, options);
}

// ── Gantt ────────────────────────────────────────────────────────────────

export function buildGanttSvg(ir: GanttDiagramIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 24;
  if (ir.tasks.length === 0) return svgOpen(0, 0, 200, 60, common.canvasBg) + '</svg>';

  const sections = new Map<string, typeof ir.tasks>();
  for (const t of ir.tasks) {
    const s = t.section ?? 'Tasks';
    if (!sections.has(s)) sections.set(s, []);
    sections.get(s)!.push(t);
  }

  const rowH = 30;
  const sectionHeaderH = 24;
  const labelW = 160;
  const chartW = 760;
  const headerH = 36;
  const totalRows = ir.tasks.length;
  const totalSections = sections.size;
  const titleH = ir.title ? 32 : 0;
  const bodyH = headerH + totalSections * sectionHeaderH + totalRows * rowH;
  const width = padding * 2 + labelW + chartW;
  const height = padding * 2 + titleH + bodyH;

  let minTime = Infinity, maxTime = -Infinity;
  for (const t of ir.tasks) {
    minTime = Math.min(minTime, new Date(t.start).getTime());
    maxTime = Math.max(maxTime, new Date(t.end).getTime());
  }
  if (!isFinite(minTime) || !isFinite(maxTime) || maxTime === minTime) maxTime = minTime + 86400000;
  const timeToX = (t: number) => padding + labelW + ((t - minTime) / (maxTime - minTime)) * chartW;

  const colors: Record<string, { fill: string; stroke: string; text: string }> = dark
    ? {
        default: { fill: 'rgba(59,130,246,0.30)', stroke: '#60a5fa', text: '#bfdbfe' },
        active: { fill: 'rgba(245,158,11,0.30)', stroke: '#fbbf24', text: '#fde68a' },
        done: { fill: 'rgba(16,185,129,0.30)', stroke: '#34d399', text: '#a7f3d0' },
        crit: { fill: 'rgba(244,63,94,0.30)', stroke: '#fb7185', text: '#fecdd3' },
        milestone: { fill: 'rgba(139,92,246,0.40)', stroke: '#a78bfa', text: '#ddd6fe' },
      }
    : {
        default: { fill: '#bfdbfe', stroke: '#3b82f6', text: '#1e3a8a' },
        active: { fill: '#fde68a', stroke: '#f59e0b', text: '#78350f' },
        done: { fill: '#a7f3d0', stroke: '#10b981', text: '#064e3b' },
        crit: { fill: '#fecaca', stroke: '#f43f5e', text: '#881337' },
        milestone: { fill: '#ddd6fe', stroke: '#8b5cf6', text: '#4c1d95' },
      };

  if (brand) {
    const used = { default: brand.tints[0], active: brand.highlight, done: brand.tints[2], crit: brand.danger, milestone: brand.highlight };
    for (const [status, s] of Object.entries(used)) colors[status] = { fill: s.fill, stroke: s.fill, text: s.text };
  }
  if (nova) {
    // The accent is where the work is now; what is done steps back.
    colors.default = { fill: nova.elevated, stroke: nova.lineStrong, text: nova.fg };
    colors.active = { fill: nova.accent, stroke: nova.accent, text: nova.onAccent };
    colors.done = { fill: nova.toolbarHover, stroke: nova.lineSubtle, text: nova.fgSecondary };
    colors.crit = { fill: nova.danger.fill, stroke: nova.danger.text, text: nova.danger.text };
    colors.milestone = { fill: nova.fg, stroke: nova.fg, text: nova.fg };
  }

  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'Gantt chart'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="15" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }
  // Time axis (start, mid, end)
  const axisY = padding + titleH + headerH - 4;
  for (const ratio of [0, 0.5, 1]) {
    const x = padding + labelW + ratio * chartW;
    const time = minTime + (maxTime - minTime) * ratio;
    const date = new Date(time);
    const label = `${date.getMonth() + 1}/${date.getDate()}/${String(date.getFullYear()).slice(2)}`;
    parts.push(`<text x="${x}" y="${axisY}" text-anchor="middle" font-size="10" fill="${common.subtle}">${escXml(label)}</text>`);
    parts.push(`<line x1="${x}" y1="${axisY + 4}" x2="${x}" y2="${padding + titleH + bodyH}" stroke="${common.border}" stroke-dasharray="2 3"/>`);
  }

  let cy = padding + titleH + headerH;
  for (const [section, tasks] of sections) {
    parts.push(`<rect x="${padding}" y="${cy}" width="${labelW + chartW}" height="${sectionHeaderH}" fill="${brand?.soft.fill ?? (dark ? '#1e293b' : '#f8fafc')}"/>`);
    parts.push(`<text x="${padding + 8}" y="${cy + 16}" font-size="11" font-weight="600" fill="${common.text}">${escXml(section)}</text>`);
    cy += sectionHeaderH;
    for (const t of tasks) {
      const first = parts.length;
      const x1 = timeToX(new Date(t.start).getTime());
      const x2 = timeToX(new Date(t.end).getTime());
      const c = (options.look === 'technical' && TECHNICAL_TASKS[t.status]) || (colors[t.status] ?? colors.default);
      parts.push(`<text x="${padding + 8}" y="${cy + rowH / 2 + 4}" font-size="11" fill="${common.text}">${escXml(t.label)}</text>`);
      if (t.status === 'milestone') {
        const cx = x1;
        const my = cy + rowH / 2;
        parts.push(`<polygon points="${cx},${my - 7} ${cx + 7},${my} ${cx},${my + 7} ${cx - 7},${my}" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1.5"/>`);
      } else {
        const w = Math.max(4, x2 - x1);
        parts.push(`<rect x="${x1}" y="${cy + 6}" width="${w}" height="${rowH - 12}" rx="4" fill="${c.fill}" stroke="${c.stroke}" stroke-width="1"/>`);
      }
      parts.push(focus.show(parts.splice(first).join(''), t));
      cy += rowH;
    }
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Timeline ─────────────────────────────────────────────────────────────

export function buildTimelineSvg(ir: TimelineIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 24;

  if (ir.events.length === 0) return svgOpen(0, 0, 200, 60, common.canvasBg) + '</svg>';

  // Group events by section (preserving order)
  const sectionsMap = new Map<string, typeof ir.events>();
  for (const e of ir.events) {
    const s = e.section ?? '';
    if (!sectionsMap.has(s)) sectionsMap.set(s, []);
    sectionsMap.get(s)!.push(e);
  }

  const titleH = ir.title ? 32 : 0;
  const sectionHeaderH = 28;
  const eventH = 56;
  const rows: { type: 'section' | 'event'; data: string | typeof ir.events[number] }[] = [];
  for (const [section, events] of sectionsMap) {
    if (section) rows.push({ type: 'section', data: section });
    for (const e of events) rows.push({ type: 'event', data: e });
  }

  const lineX = padding + 80;
  const eventBoxX = lineX + 24;
  const eventBoxW = 480;
  const width = padding * 2 + 80 + 24 + eventBoxW;
  let height = padding * 2 + titleH;
  for (const r of rows) height += r.type === 'section' ? sectionHeaderH : eventH;
  height += 20;

  const sectionColors = brand?.series ?? (nova && NOVA_SERIES) ?? ['#3b82f6', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#06b6d4'];

  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'Timeline'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="15" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }
  // Vertical timeline line
  parts.push(`<line x1="${lineX}" y1="${padding + titleH}" x2="${lineX}" y2="${height - padding}" stroke="${common.border}" stroke-width="2"/>`);

  let cy = padding + titleH + 8;
  let sectionIndex = -1;
  for (const r of rows) {
    if (r.type === 'section') {
      sectionIndex++;
      parts.push(`<text x="${padding}" y="${cy + 16}" font-size="11" font-weight="700" fill="${common.subtle}">${escXml(r.data as string)}</text>`);
      cy += sectionHeaderH;
    } else {
      const e = r.data as (typeof ir.events)[number];
      const color = sectionColors[Math.max(0, sectionIndex) % sectionColors.length];
      const first = parts.length;
      // Period dot
      parts.push(`<circle cx="${lineX}" cy="${cy + eventH / 2}" r="6" fill="${color}" stroke="${common.canvasBg}" stroke-width="2"/>`);
      parts.push(`<text x="${lineX - 12}" y="${cy + eventH / 2 + 4}" text-anchor="end" font-size="11" font-weight="600" fill="${common.text}">${escXml(e.period)}</text>`);
      // Event card
      const cardFill = brand?.soft.fill ?? (dark ? 'rgba(30,41,59,0.6)' : '#f8fafc');
      const card = `<rect x="${eventBoxX}" y="${cy + 4}" width="${eventBoxW}" height="${eventH - 12}" rx="8" fill="${cardFill}" stroke="${brand ? cardFill : nova ? common.border : color}" stroke-width="1"/>`;
      parts.push(brand ? withShadow(card, dark) : card);
      const lines = wrapText(e.text, 60);
      for (let i = 0; i < Math.min(lines.length, 3); i++) {
        parts.push(`<text x="${eventBoxX + 12}" y="${cy + 22 + i * 14}" font-size="11" fill="${common.text}">${escXml(lines[i])}</text>`);
      }
      parts.push(focus.show(parts.splice(first).join(''), e));
      cy += eventH;
    }
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Pie chart ────────────────────────────────────────────────────────────

const PIE_PALETTE = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4',
  '#ec4899', '#84cc16', '#f97316', '#6366f1', '#14b8a6', '#d946ef',
];

const MODERN_PIE = [
  '#4a6ff3', '#1fa37c', '#e0a62f', '#de586a', '#8a5bd0', '#2a9fb8',
  '#d1609b', '#7fa83a', '#d9793a', '#605b98', '#3aa79b', '#b45fc4',
];

export function buildPieSvg(ir: PieChartIR, options: BuildOptions = {}): string {
  const { common, brand } = palette(options);
  const padding = options.padding ?? 20;
  const titleH = ir.title ? 32 : 0;
  const legendW = 200;
  const radius = 160;
  const cx = padding + radius + 16;
  const cy = padding + titleH + radius + 16;
  const width = padding * 2 + radius * 2 + 32 + legendW;
  const height = padding * 2 + titleH + radius * 2 + 32;

  const total = ir.slices.reduce((s, sl) => s + sl.value, 0);
  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'Pie chart'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="16" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }

  if (total === 0 || ir.slices.length === 0) {
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${common.border}"/>`);
    parts.push('</svg>');
    return applyLook(parts.join(''), options.look);
  }

  // Slices
  const technical = options.look === 'technical';
  const focus = focusOn(ir, options);
  const wanted = highlightList(options.highlight);
  const picked = wanted && resolveHighlight(ir, wanted).items;
  const chosen = picked && ir.slices.flatMap((s, i) => (picked.has(s) ? [i] : []));
  // Brand colors mark the slice by its fill; in others, the rest fades.
  const step = (slice: PieChartIR['slices'][number], first: number) => {
    if (!brand && !focus.keeps(slice)) parts.push(faded(parts.splice(first).join('')));
  };
  const shades = brand ? sliceFills(ir.slices.map((s) => s.value), brand, options.dark ?? false, chosen) : technical ? TECHNICAL_SHADES : options.look === 'modern' ? MODERN_PIE : options.look === 'nova' ? NOVA_SERIES : PIE_PALETTE;
  // A light gray slice would look faded itself.
  const fillOf = (i: number) => (technical && chosen?.includes(i) ? (options.dark ? '#e5e5e5' : '#404040') : shades[i % shades.length]);
  let startAngle = -Math.PI / 2;
  ir.slices.forEach((slice, i) => {
    const first = parts.length;
    const fraction = slice.value / total;
    const endAngle = startAngle + fraction * Math.PI * 2;
    const fill = fillOf(i);
    if (fraction >= 0.999) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fill}" stroke="${common.canvasBg}" stroke-width="2"/>`);
    } else {
      const x1 = cx + Math.cos(startAngle) * radius;
      const y1 = cy + Math.sin(startAngle) * radius;
      const x2 = cx + Math.cos(endAngle) * radius;
      const y2 = cy + Math.sin(endAngle) * radius;
      const largeArc = fraction > 0.5 ? 1 : 0;
      parts.push(
        `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z" fill="${fill}" stroke="${common.canvasBg}" stroke-width="2"/>`
      );
    }
    // In-slice percentage label (only if slice is big enough to fit text)
    if (ir.showData && fraction >= 0.04) {
      const mid = (startAngle + endAngle) / 2;
      const lx = cx + Math.cos(mid) * radius * 0.65;
      const ly = cy + Math.sin(mid) * radius * 0.65;
      parts.push(
        `<text x="${lx}" y="${ly + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="${brand ? brandText(fill) : technical ? readableOn(fill) : '#ffffff'}">${(fraction * 100).toFixed(1)}%</text>`
      );
    }
    step(slice, first);
    startAngle = endAngle;
  });

  // Legend
  const legendX = cx + radius + 24;
  let legendY = padding + titleH + 16;
  ir.slices.forEach((slice, i) => {
    const fill = fillOf(i);
    const pct = ((slice.value / total) * 100).toFixed(1);
    const first = parts.length;
    parts.push(`<rect x="${legendX}" y="${legendY - 10}" width="14" height="14" rx="2" fill="${fill}"/>`);
    parts.push(`<text x="${legendX + 22}" y="${legendY + 1}" font-size="12" fill="${common.text}">${escXml(slice.label)}</text>`);
    parts.push(`<text x="${legendX + 22}" y="${legendY + 16}" font-size="10" fill="${common.subtle}">${slice.value} · ${pct}%</text>`);
    step(slice, first);
    legendY += 32;
  });

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Quadrant chart ───────────────────────────────────────────────────────

export function buildQuadrantSvg(ir: QuadrantChartIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 60;
  const titleH = ir.title ? 32 : 0;
  const chartW = 700;
  const chartH = 500;
  // Reserve extra horizontal space for the Y-axis endpoint labels (e.g.
  // "High Impact" / "Low Impact"), which extend leftward from the chart's
  // left edge with text-anchor="end".
  const yAxis = ir.yAxisLabel ?? { low: 'Low', high: 'High' };
  const xAxis = ir.xAxisLabel ?? { low: 'Low', high: 'High' };
  const longestYLabel = Math.max(yAxis.low.length, yAxis.high.length);
  const leftPadding = Math.max(padding, longestYLabel * 7 + 24);
  const width = leftPadding + chartW + padding;
  const height = padding * 2 + titleH + chartH;
  const x0 = leftPadding;
  const y0 = padding + titleH;

  // The top right is where things should be, so it is the strongest.
  const tints = brand
    ? { q1: brand.tints[3].fill, q2: `${brand.tints[3].fill}80`, q3: brand.soft.fill, q4: `${brand.tints[3].fill}80` }
    : nova
    ? { q1: nova.elevated, q2: nova.toolbar, q3: nova.content, q4: nova.toolbar }
    : dark
    ? { q1: 'rgba(16,185,129,0.18)', q2: 'rgba(245,158,11,0.18)', q3: 'rgba(244,63,94,0.18)', q4: 'rgba(59,130,246,0.18)' }
    : { q1: '#10b98120', q2: '#f59e0b20', q3: '#ef444420', q4: '#3b82f620' };

  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'Quadrant chart'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="16" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }

  const halfW = chartW / 2;
  const halfH = chartH / 2;
  // Quadrant fills (Q3 bottom-left, Q4 bottom-right, Q2 top-left, Q1 top-right)
  parts.push(`<rect x="${x0}" y="${y0 + halfH}" width="${halfW}" height="${halfH}" fill="${tints.q3}"/>`);
  parts.push(`<rect x="${x0 + halfW}" y="${y0 + halfH}" width="${halfW}" height="${halfH}" fill="${tints.q4}"/>`);
  parts.push(`<rect x="${x0}" y="${y0}" width="${halfW}" height="${halfH}" fill="${tints.q2}"/>`);
  parts.push(`<rect x="${x0 + halfW}" y="${y0}" width="${halfW}" height="${halfH}" fill="${tints.q1}"/>`);

  // Cross axes
  parts.push(`<line x1="${x0}" y1="${y0 + halfH}" x2="${x0 + chartW}" y2="${y0 + halfH}" stroke="${common.border}" stroke-width="1"/>`);
  parts.push(`<line x1="${x0 + halfW}" y1="${y0}" x2="${x0 + halfW}" y2="${y0 + chartH}" stroke="${common.border}" stroke-width="1"/>`);

  // Quadrant labels
  const labels = ir.quadrantLabels ?? {};
  if (labels.q1) parts.push(`<text x="${x0 + halfW + halfW / 2}" y="${y0 + halfH / 2}" text-anchor="middle" font-size="13" font-weight="500" fill="${common.text}">${escXml(labels.q1)}</text>`);
  if (labels.q2) parts.push(`<text x="${x0 + halfW / 2}" y="${y0 + halfH / 2}" text-anchor="middle" font-size="13" font-weight="500" fill="${common.text}">${escXml(labels.q2)}</text>`);
  if (labels.q3) parts.push(`<text x="${x0 + halfW / 2}" y="${y0 + halfH + halfH / 2}" text-anchor="middle" font-size="13" font-weight="500" fill="${common.text}">${escXml(labels.q3)}</text>`);
  if (labels.q4) parts.push(`<text x="${x0 + halfW + halfW / 2}" y="${y0 + halfH + halfH / 2}" text-anchor="middle" font-size="13" font-weight="500" fill="${common.text}">${escXml(labels.q4)}</text>`);

  // Axis endpoint labels (outside the chart). `leftPadding` was sized to
  // fit the widest Y-axis label so they don't get clipped at viewBox edge.
  parts.push(`<text x="${x0}" y="${y0 + chartH + 24}" text-anchor="start" font-size="12" fill="${common.text}">${escXml(xAxis.low)}</text>`);
  parts.push(`<text x="${x0 + chartW}" y="${y0 + chartH + 24}" text-anchor="end" font-size="12" fill="${common.text}">${escXml(xAxis.high)}</text>`);
  parts.push(`<text x="${x0 - 12}" y="${y0 + chartH}" text-anchor="end" font-size="12" fill="${common.text}">${escXml(yAxis.low)}</text>`);
  parts.push(`<text x="${x0 - 12}" y="${y0 + 12}" text-anchor="end" font-size="12" fill="${common.text}">${escXml(yAxis.high)}</text>`);

  // Points
  for (const p of ir.points) {
    const px = x0 + p.x * chartW;
    const py = y0 + (1 - p.y) * chartH; // y is inverted (1 = top)
    const dot = `<circle cx="${px}" cy="${py}" r="6" fill="${brand?.ink ?? nova?.fg ?? '#3b82f6'}" stroke="${common.canvasBg}" stroke-width="2"/>`;
    const label = `<text x="${px}" y="${py - 12}" text-anchor="middle" font-size="11" font-weight="500" fill="${common.text}">${escXml(p.label)}</text>`;
    parts.push(focus.show(dot + label, p));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Journey ──────────────────────────────────────────────────────────────

export function buildJourneySvg(ir: JourneyIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const padding = options.padding ?? 40;
  const titleH = ir.title ? 32 : 0;
  const SECTION_HEADER_H = 32;
  const TASK_H = 36;
  const labelW = 200;
  const chartW = 600;
  const SCORE_MAX = 7;

  const allTasks: { sectionTitle: string; sectionIdx: number; label: string; score: number; actors: string[] }[] = [];
  ir.sections.forEach((s, idx) => {
    s.tasks.forEach((t) => allTasks.push({ sectionTitle: s.title, sectionIdx: idx, label: t.label, score: t.score, actors: t.actors }));
  });

  const totalH = padding * 2 + titleH + ir.sections.length * SECTION_HEADER_H + allTasks.length * TASK_H + 40;
  const width = padding * 2 + labelW + chartW;
  const height = totalH;

  const sectionColors = brand?.series ?? (nova && NOVA_SERIES) ?? ['#3b82f6', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#06b6d4'];

  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'User journey'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="16" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }

  // Score axis labels at top of chart area
  const chartX = padding + labelW;
  const axisY = padding + titleH + 14;
  for (let s = 1; s <= SCORE_MAX; s++) {
    const x = chartX + ((s - 1) / (SCORE_MAX - 1)) * chartW;
    parts.push(`<text x="${x}" y="${axisY}" text-anchor="middle" font-size="10" fill="${common.subtle}">${s}</text>`);
  }

  let cy = padding + titleH + SECTION_HEADER_H;
  ir.sections.forEach((section, idx) => {
    const color = sectionColors[idx % sectionColors.length];
    parts.push(`<rect x="${padding}" y="${cy - SECTION_HEADER_H + 4}" width="${labelW + chartW}" height="${SECTION_HEADER_H - 4}" fill="${nova?.toolbar ?? `${color}20`}" rx="6"/>`);
    parts.push(`<text x="${padding + 10}" y="${cy - 12}" font-size="12" font-weight="600" fill="${common.text}">${escXml(section.title)}</text>`);

    section.tasks.forEach((task) => {
      const first = parts.length;
      // Task label on left
      parts.push(`<text x="${padding + 10}" y="${cy + TASK_H / 2 + 4}" font-size="12" fill="${common.text}">${escXml(task.label)}</text>`);
      // Score dot on the score axis
      const scoreClamped = Math.max(1, Math.min(SCORE_MAX, task.score));
      const dotX = chartX + ((scoreClamped - 1) / (SCORE_MAX - 1)) * chartW;
      const dotY = cy + TASK_H / 2;
      // Connecting line (gray) under the dot
      parts.push(`<line x1="${chartX}" y1="${dotY}" x2="${chartX + chartW}" y2="${dotY}" stroke="${common.border}" stroke-dasharray="2 3"/>`);
      parts.push(`<circle cx="${dotX}" cy="${dotY}" r="8" fill="${color}" stroke="${common.canvasBg}" stroke-width="2"/>`);
      parts.push(`<text x="${dotX}" y="${dotY + 3}" text-anchor="middle" font-size="10" font-weight="700" fill="${brand ? brandText(color) : '#ffffff'}">${task.score}</text>`);
      // Actors
      if (task.actors.length > 0) {
        const actorsText = task.actors.join(', ');
        parts.push(`<text x="${dotX + 14}" y="${dotY + 4}" font-size="10" fill="${common.subtle}">${escXml(actorsText)}</text>`);
      }
      parts.push(focus.show(parts.splice(first).join(''), task));
      cy += TASK_H;
    });
    cy += SECTION_HEADER_H;
  });

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Architecture-beta ────────────────────────────────────────────────────

const ARCH_ICON_TINT: Record<string, { fill: string; border: string }> = {
  aws:        { fill: '#fff5e6', border: '#ff9900' },
  google:     { fill: '#e8f0fe', border: '#4285f4' },
  azure:      { fill: '#e3f2fd', border: '#0078d4' },
  cloudflare: { fill: '#fff4e0', border: '#f48120' },
  docker:     { fill: '#e7f3ff', border: '#2496ed' },
  kubernetes: { fill: '#eaf1ff', border: '#326ce5' },
  redis:      { fill: '#fde7e3', border: '#dc382d' },
  postgresql: { fill: '#e3f2fa', border: '#336791' },
  mongodb:    { fill: '#e8f5e9', border: '#47a248' },
  cloud:      { fill: '#f0f4ff', border: '#6366f1' },
  database:   { fill: '#fff7ed', border: '#f59e0b' },
  disk:       { fill: '#ecfeff', border: '#06b6d4' },
  server:     { fill: '#ecfdf5', border: '#10b981' },
  internet:   { fill: '#eff6ff', border: '#3b82f6' },
};

function archTint(icon: string | undefined, dark: boolean): { fill: string; border: string } {
  if (!icon) return dark ? { fill: '#1e293b', border: '#475569' } : { fill: '#ffffff', border: '#cbd5e1' };
  const key = Object.keys(ARCH_ICON_TINT).find((k) => icon.toLowerCase().includes(k));
  const base = key ? ARCH_ICON_TINT[key] : { fill: '#ffffff', border: '#cbd5e1' };
  if (!dark) return base;
  // Dark mode — use the border color tinted background
  return { fill: `${base.border}25`, border: base.border };
}

export function buildArchitectureSvg(ir: ArchitectureIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 40;

  const SERVICE_W = 130;
  const SERVICE_H = 80;

  const filled = new Set(ir.nodes.map((n) => n.parent));
  const isGroup = (n: ArchitectureNode) => n.kind === 'group' && filled.has(n.id);
  // Ids may repeat or form a cycle; expand each group once.
  const seen = new Set<string>();
  const groups = (parent: string | undefined): FlowchartIR['subgraphs'] =>
    ir.nodes
      .filter((n) => isGroup(n) && n.parent === parent && !seen.has(n.id) && seen.add(n.id))
      .map((n) => ({ id: n.id, label: n.label, subgraphs: groups(n.id) }));
  // `a:L -- R:b` puts b to the left of a, so lay that edge out from b to a.
  const flipped = ir.edges.map((e) => e.sourceSide === 'L' || (e.sourceSide !== 'R' && e.targetSide === 'R'));
  const flow: FlowchartIR = {
    type: 'flowchart',
    direction: 'LR',
    nodes: ir.nodes.filter((n) => !isGroup(n)).map((n) => ({ id: n.id, label: n.label, kind: 'process', subgraph: n.parent })),
    edges: ir.edges.map((e, i) =>
      flipped[i] ? { source: e.target, target: e.source, label: e.label } : { source: e.source, target: e.target, label: e.label },
    ),
    subgraphs: groups(undefined),
  };
  const nodeSizes = new Map(
    ir.nodes.map((n) => [n.id, { width: Math.max(SERVICE_W, Math.ceil(estimateTextWidth(n.label, 12)) + 24), height: SERVICE_H }]),
  );
  const { nodePositions, edgeRoutes } = layoutFlowchart(flow, { rightAngles: isRightAngled(options.look), nodeSizes, nodeSeparation: 40, rankSeparation: 70 });
  const boxes = new Map([...nodePositions].map(([id, pos]) => [id, { ...pos, ...nodeSizes.get(id)! }]));
  const abs = new Map([...computeSubgraphBoxes(flow, boxes), ...boxes]);
  if (abs.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';
  const { minX, minY, width, height } = canvasBounds([...abs.values()], edgeRoutes, flow.edges, padding);

  const parts: string[] = [];
  parts.push(svgOpen(minX, minY, width, height, common.canvasBg, 'Architecture diagram'));
  parts.push(`<defs>${arrowDef('arr', common.edgeColor)}</defs>`);

  // Groups first (under children + edges), outer ones before inner ones
  const groupOrder = flattenSubgraphs(flow.subgraphs).map((g) => g.id);
  const emptyGroups = ir.nodes.filter((n) => n.kind === 'group' && !isGroup(n)).map((n) => n.id);
  for (const id of [...groupOrder, ...emptyGroups]) {
    const n = ir.nodes.find((node) => node.id === id)!;
    const b = abs.get(id);
    if (!b) continue;
    const tint = brand || nova ? { fill: common.subgraphBg, border: common.subgraphBorder } : archTint(n.icon, dark);
    parts.push(
      `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="12" fill="${tint.fill}" stroke="${tint.border}" stroke-width="1.5" stroke-dasharray="6 4"/>`
    );
    parts.push(`<text x="${b.x + 14}" y="${b.y + 22}" font-size="12" font-weight="700" fill="${common.text}">${escXml(n.label)}</text>`);
  }

  parts.push(
    drawEdges(
      ir.edges.map((e, i) => {
        const arrow = e.arrow ?? 'target';
        const atSource = arrow === 'source' || arrow === 'both' ? 'arr' : undefined;
        const atTarget = arrow === 'target' || arrow === 'both' ? 'arr' : undefined;
        return {
          route: edgeRoutes[i],
          label: e.label,
          start: flipped[i] ? atTarget : atSource,
          end: flipped[i] ? atSource : atTarget,
          emphasis: focus.line(i, e.source, e.target),
        };
      }),
      common,
    ),
  );

  // Services
  for (const n of ir.nodes) {
    if (n.kind !== 'service') continue;
    const b = abs.get(n.id);
    if (!b) continue;
    const first = parts.length;
    const solid = brand?.tints[0];
    const tint = solid ? { fill: solid.fill, border: solid.fill } : archTint(n.icon, dark);
    const badge = brand?.tints[3] ?? (nova && { fill: dark ? nova.elevatedHover : nova.toolbarHover, text: nova.fgSecondary }) ?? { fill: tint.border, text: '#ffffff' };
    const card = `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="10" fill="${tint.fill}" stroke="${tint.border}" stroke-width="1.5"/>`;
    parts.push(brand ? withShadow(card, dark) : card);
    // Icon placeholder badge (top-center)
    parts.push(`<circle cx="${b.x + b.width / 2}" cy="${b.y + 22}" r="14" fill="${badge.fill}" opacity="${brand || nova ? 1 : 0.85}"/>`);
    if (n.icon) {
      const short = n.icon.split(':').pop()!.slice(0, 3).toUpperCase();
      parts.push(`<text x="${b.x + b.width / 2}" y="${b.y + 26}" text-anchor="middle" font-size="9" font-weight="700" fill="${badge.text}">${escXml(short)}</text>`);
    }
    parts.push(`<text x="${b.x + b.width / 2}" y="${b.y + 56}" text-anchor="middle" font-size="12" font-weight="600" fill="${solid?.text ?? common.text}">${escXml(n.label)}</text>`);
    parts.push(focus.show(parts.splice(first).join(''), n.id));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── C4 model ────────────────────────────────────────────────────────────

interface C4Style {
  fill: string;
  border: string;
  text: string;
  badge: string;
  badgeText: string;
  /** Cylinder / queue shape variant */
  shape: 'rect' | 'person' | 'cylinder' | 'queue' | 'boundary' | 'node';
  dashed?: boolean;
}

function c4StyleFor(kind: C4ElementKind, dark: boolean, brand?: Brand, look?: DiagramLook): C4Style {
  const isExternal = kind.endsWith('-external');
  // Color tiers — Person, System, Container, Component
  const base = kind.startsWith('person')
    ? { fill: dark ? 'rgba(8, 80, 134, 0.4)' : '#08427b', text: '#ffffff' }
    : kind.startsWith('system')
      ? { fill: dark ? 'rgba(17, 102, 187, 0.4)' : '#1168bd', text: '#ffffff' }
      : kind.startsWith('container')
        ? { fill: dark ? 'rgba(67, 130, 245, 0.4)' : '#438dd5', text: '#ffffff' }
        : kind.startsWith('component')
          ? { fill: dark ? 'rgba(133, 187, 245, 0.4)' : '#85bbf0', text: '#0f172a' }
          : { fill: dark ? 'rgba(148, 163, 184, 0.3)' : '#9ca3af', text: '#0f172a' };

  let shape: C4Style['shape'] = 'rect';
  if (kind.startsWith('person')) shape = 'person';
  else if (kind.endsWith('-db')) shape = 'cylinder';
  else if (kind.endsWith('-queue')) shape = 'queue';
  else if (kind.endsWith('boundary')) shape = 'boundary';
  else if (kind === 'node') shape = 'node';

  if (brand) {
    const tier = kind.startsWith('person') ? 0 : kind.startsWith('system') ? 1 : kind.startsWith('container') ? 2 : 3;
    const { fill, text, detail } = isExternal ? brand.neutral : brand.tints[tier];
    return { fill, text, border: shape === 'cylinder' ? detail : fill, badge: fill, badgeText: text, shape, dashed: shape === 'boundary' || shape === 'node' };
  }

  if (look === 'modern') {
    const kinds = modernKinds(dark);
    const c = kind.startsWith('person') ? kinds.user : kind.startsWith('system') ? kinds.client : kind.startsWith('container') ? kinds.storage : kinds.service;
    const [border, fill, text] = !isExternal ? [c.border, c.bodyBg, c.text] : dark ? ['#8f8da6', '#2c2b3a', '#e4e3ee'] : ['#8f8da6', '#f1f0f6', '#3f3d55'];
    return { fill, border, text, badge: fill, badgeText: text, shape, dashed: shape === 'boundary' || shape === 'node' };
  }

  if (look === 'nova') {
    const { common, byKind } = palette({ dark, look });
    const c = isExternal ? byKind.external : byKind.service;
    return { fill: c.bodyBg, border: common.border, text: c.text, badge: c.bodyBg, badgeText: c.text, shape, dashed: shape === 'boundary' || shape === 'node' };
  }

  return {
    fill: isExternal ? (dark ? 'rgba(100, 116, 139, 0.4)' : '#999999') : base.fill,
    border: isExternal ? '#64748b' : '#073b6f',
    text: base.text,
    badge: '#0f172a40',
    badgeText: '#ffffff',
    shape,
    dashed: shape === 'boundary' || shape === 'node',
  };
}

function c4BadgeLabel(kind: C4ElementKind): string {
  if (kind.startsWith('person')) return 'Person';
  if (kind.endsWith('-external')) {
    if (kind.startsWith('system')) return 'External System';
    if (kind.startsWith('container')) return 'External Container';
    if (kind.startsWith('component')) return 'External Component';
  }
  if (kind.endsWith('-db')) return kind.startsWith('system') ? 'System' : kind.startsWith('container') ? 'Container' : 'Component';
  if (kind.endsWith('-queue')) return kind.startsWith('system') ? 'System' : kind.startsWith('container') ? 'Container' : 'Component';
  if (kind === 'system') return 'System';
  if (kind === 'container') return 'Container';
  if (kind === 'component') return 'Component';
  if (kind === 'node') return 'Deployment Node';
  return 'Boundary';
}

export function buildC4Svg(ir: C4IR, options: BuildOptions = {}): string {
  const { common, brand } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 40;
  const titleH = ir.title ? 32 : 0;

  const ELEM_W = 200;
  const ELEM_H = 110;

  const nonBoundary = ir.elements.filter((e) => !c4StyleFor(e.kind, dark).shape.includes('boundary') && c4StyleFor(e.kind, dark).shape !== 'node');
  const boundaries = ir.elements.filter((e) => {
    const s = c4StyleFor(e.kind, dark);
    return s.shape === 'boundary' || s.shape === 'node';
  });

  // Boundaries become subgraphs, so outsiders are kept out of their frames.
  // Ids may repeat or form a cycle; expand each boundary once.
  const seen = new Set<string>();
  const groups = (parent: string | undefined): FlowchartIR['subgraphs'] =>
    boundaries
      .filter((b) => b.parent === parent && !seen.has(b.id) && seen.add(b.id))
      .map((b) => ({ id: b.id, label: `${b.label} [${c4BadgeLabel(b.kind)}]`, subgraphs: groups(b.id) }));
  const flow: FlowchartIR = {
    type: 'flowchart',
    direction: 'TB',
    nodes: nonBoundary.map((e) => ({ id: e.id, label: e.label, kind: 'process', subgraph: e.parent })),
    edges: ir.relations.map((r) => ({
      source: r.source,
      target: r.target,
      label: [r.label, r.technology ? `[${r.technology}]` : ''].filter(Boolean).join('<br/>') || undefined,
    })),
    subgraphs: groups(undefined),
  };
  const nodeSizes = new Map(nonBoundary.map((e) => [e.id, { width: ELEM_W, height: ELEM_H }]));
  const { nodePositions, edgeRoutes } = layoutFlowchart(flow, { rightAngles: isRightAngled(options.look), nodeSizes, rankSeparation: 70 });
  const positions = new Map([...nodePositions].map(([id, pos]) => [id, { ...pos, width: ELEM_W, height: ELEM_H }]));
  const frames = computeSubgraphBoxes(flow, positions);
  if (positions.size === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';

  const bounds = canvasBounds([...positions.values(), ...frames.values()], edgeRoutes, flow.edges, padding);
  const { minX, width } = bounds;
  const height = bounds.height + titleH;
  const viewMinY = bounds.minY - titleH;

  const parts: string[] = [];
  parts.push(svgOpen(minX, viewMinY, width, height, common.canvasBg, ir.title || `C4 ${ir.variant} diagram`));
  parts.push(`<defs>${arrowDef('arr', common.edgeColor)}</defs>`);
  if (ir.title) {
    parts.push(`<text x="${minX + width / 2}" y="${viewMinY + 28}" text-anchor="middle" font-size="16" font-weight="700" fill="${common.text}">${escXml(ir.title)}</text>`);
  }

  // Boundaries first (under everything else), outer ones before inner ones
  for (const { id } of flattenSubgraphs(flow.subgraphs)) {
    const p = frames.get(id);
    const b = boundaries.find((e) => e.id === id);
    if (!p || !b) continue;
    const style = c4StyleFor(b.kind, dark);
    parts.push(
      `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="8" fill="none" stroke="${brand ? common.subgraphBorder : options.look === 'nova' ? common.border : dark ? '#64748b' : style.border}" stroke-width="1.5" stroke-dasharray="8 4"/>` +
        `<text x="${p.x + 12}" y="${p.y + 22}" font-size="12" font-weight="700" fill="${common.text}">${escXml(b.label)}<tspan font-size="10" font-weight="400" font-style="italic" fill="${common.subtle}"> [${escXml(c4BadgeLabel(b.kind))}]</tspan></text>`,
    );
  }

  parts.push(drawEdges(flow.edges.map((e, i) => ({ route: edgeRoutes[i], label: e.label, end: 'arr', emphasis: focus.line(i, e.source, e.target) })), common));

  // Elements (non-boundaries)
  for (const el of nonBoundary) {
    const p = positions.get(el.id);
    if (!p) continue;
    const element = buildC4Element(el, p, dark, brand, options.look);
    parts.push(focus.show(brand ? withShadow(element, dark) : element, el.id));
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

function buildC4Element(el: C4Element, p: { x: number; y: number; width: number; height: number }, dark: boolean, brand?: Brand, look?: DiagramLook): string {
  const style = c4StyleFor(el.kind, dark, brand, look);
  const cx = p.x + p.width / 2;
  const parts: string[] = [];

  if (style.shape === 'person') {
    // Head + body
    const headR = 14;
    parts.push(
      `<rect x="${p.x}" y="${p.y + headR + 8}" width="${p.width}" height="${p.height - headR - 8}" rx="10" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`
    );
    const head = `<circle cx="${cx}" cy="${p.y + headR + 4}" r="${headR}" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`;
    // Clear outlines would run through the text, so there it goes behind.
    if (look === 'modern' || look === 'nova') parts.unshift(head);
    else parts.push(head);
  } else if (style.shape === 'cylinder') {
    const ry = 8;
    parts.push(
      `<path d="M ${p.x} ${p.y + ry} A ${p.width / 2} ${ry} 0 0 0 ${p.x + p.width} ${p.y + ry} L ${p.x + p.width} ${p.y + p.height - ry} A ${p.width / 2} ${ry} 0 0 1 ${p.x} ${p.y + p.height - ry} Z" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`
    );
    parts.push(`<ellipse cx="${cx}" cy="${p.y + ry}" rx="${p.width / 2}" ry="${ry}" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`);
  } else if (style.shape === 'queue') {
    parts.push(
      `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="${p.height / 2}" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`
    );
  } else {
    parts.push(
      `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" rx="8" fill="${style.fill}" stroke="${style.border}" stroke-width="1.5"/>`
    );
  }

  // Inner text: badge + label + tech + description
  const badgeY = p.y + (style.shape === 'person' ? 36 : style.shape === 'cylinder' ? 30 : 18);
  parts.push(`<text x="${cx}" y="${badgeY}" text-anchor="middle" font-size="9" font-style="italic" font-weight="600" fill="${style.text}" opacity="0.85">[${escXml(c4BadgeLabel(el.kind))}]</text>`);
  parts.push(`<text x="${cx}" y="${badgeY + 18}" text-anchor="middle" font-size="13" font-weight="700" fill="${style.text}">${escXml(el.label)}</text>`);
  if (el.technology) {
    parts.push(`<text x="${cx}" y="${badgeY + 32}" text-anchor="middle" font-size="10" font-style="italic" fill="${style.text}" opacity="0.85">[${escXml(el.technology)}]</text>`);
  }
  if (el.description) {
    const lines = wrapText(el.description, 28);
    const startY = badgeY + (el.technology ? 48 : 36);
    for (let i = 0; i < Math.min(lines.length, 2); i++) {
      parts.push(`<text x="${cx}" y="${startY + i * 12}" text-anchor="middle" font-size="10" fill="${style.text}" opacity="0.92">${escXml(lines[i])}</text>`);
    }
  }
  return parts.join('');
}

// ── GitGraph ─────────────────────────────────────────────────────────────

interface GitCommit {
  id: string;
  branch: string;
  parents: string[];
  tag?: string;
  type: 'NORMAL' | 'REVERSE' | 'HIGHLIGHT';
  isMerge?: boolean;
}

/** Walk the ops to find the commits and branches. */
function gitHistory(ir: GitGraphIR): { commits: GitCommit[]; branchOrder: string[] } {
  const commits: GitCommit[] = [];
  const branchOrder: string[] = ['main'];
  const branchHead = new Map<string, string | null>(); // branch → latest commit id
  branchHead.set('main', null);
  let currentBranch = 'main';
  let counter = 0;

  for (const op of ir.ops) {
    if (op.kind === 'branch') {
      if (!branchOrder.includes(op.name)) branchOrder.push(op.name);
      branchHead.set(op.name, branchHead.get(currentBranch) ?? null);
      currentBranch = op.name;
    } else if (op.kind === 'checkout') {
      currentBranch = op.name;
      if (!branchOrder.includes(op.name)) branchOrder.push(op.name);
      if (!branchHead.has(op.name)) branchHead.set(op.name, null);
    } else if (op.kind === 'commit') {
      const id = op.id ?? `c${++counter}`;
      const parent = branchHead.get(currentBranch);
      const commit: GitCommit = {
        id,
        branch: currentBranch,
        parents: parent ? [parent] : [],
        tag: op.tag,
        type: op.type ?? 'NORMAL',
      };
      commits.push(commit);
      branchHead.set(currentBranch, id);
    } else if (op.kind === 'merge') {
      const id = `merge-${++counter}`;
      const a = branchHead.get(currentBranch);
      const b = branchHead.get(op.from);
      const commit: GitCommit = {
        id,
        branch: currentBranch,
        parents: [a, b].filter((p): p is string => !!p),
        tag: op.tag,
        type: 'NORMAL',
        isMerge: true,
      };
      commits.push(commit);
      branchHead.set(currentBranch, id);
    } else if (op.kind === 'cherry-pick') {
      const id = `cherry-${++counter}`;
      const parent = branchHead.get(currentBranch);
      commits.push({
        id,
        branch: currentBranch,
        parents: parent ? [parent] : [],
        type: 'HIGHLIGHT',
      });
      branchHead.set(currentBranch, id);
    }
  }
  return { commits, branchOrder };
}

/** What notes can name: each commit by its id, as drawn, or by its tag. */
export const commitNames = (ir: GitGraphIR) => gitHistory(ir).commits.map((c): [string, string?] => [c.id, c.tag]);

const COMMIT_NOTE_CHARS = 60;

export function buildGitGraphSvg(ir: GitGraphIR, options: BuildOptions = {}): string {
  const { common, brand, nova } = palette(options);
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const padding = options.padding ?? 40;
  const titleH = ir.title ? 32 : 0;
  const { commits, branchOrder } = gitHistory(ir);

  const BRANCH_GAP = 60;
  const COMMIT_GAP = 70;
  const branchIdx = new Map<string, number>(branchOrder.map((b, i) => [b, i]));
  const branchX = (b: string) => padding + 90 + (branchIdx.get(b) ?? 0) * BRANCH_GAP;

  const commitPositions = new Map<string, { x: number; y: number }>();
  const labelX = padding + 90 + branchOrder.length * BRANCH_GAP + 24;
  const tagAt = (c: GitCommit) => labelX + c.id.length * 7 + 12;
  // Notes follow the id and tag. Tall ones push the commits around them apart.
  const notes = new Map(
    [...notesByItem(ir.notes, commits.map((c) => [c.id, c.tag]))].map(([i, texts]) => {
      const c = commits[i];
      const x = tagAt(c) + (c.tag ? c.tag.length * 6.5 + 24 : 4);
      return [i, { x, ...stackNotes(texts, ir.noteWidth ?? COMMIT_NOTE_CHARS) }];
    }),
  );
  let extra = 0;
  commits.forEach((c, i) => {
    const more = Math.max(0, (notes.get(i)?.height ?? 0) + 12 - COMMIT_GAP) / 2;
    extra += more;
    commitPositions.set(c.id, { x: branchX(c.branch), y: padding + titleH + 40 + i * COMMIT_GAP + extra });
    extra += more;
  });

  const width = Math.max(padding * 2 + 90 + branchOrder.length * BRANCH_GAP + 200, ...[...notes.values()].map((n) => Math.ceil(n.x + n.width + padding)));
  const height = padding * 2 + titleH + 60 + commits.length * COMMIT_GAP + extra;

  const branchColors = brand?.series ?? (nova && NOVA_SERIES) ?? ['#3b82f6', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#06b6d4', '#ec4899'];
  const branchColor = (b: string) => branchColors[(branchIdx.get(b) ?? 0) % branchColors.length];

  const parts: string[] = [];
  parts.push(svgOpen(0, 0, width, height, common.canvasBg, ir.title || 'Git graph'));
  if (ir.title) {
    parts.push(`<text x="${width / 2}" y="22" text-anchor="middle" font-size="15" font-weight="600" fill="${common.text}">${escXml(ir.title)}</text>`);
  }
  // Branch labels at top
  for (const b of branchOrder) {
    const first = parts.length;
    const x = branchX(b);
    const y = padding + titleH + 16;
    parts.push(`<text x="${x}" y="${y}" text-anchor="middle" font-size="11" font-weight="700" fill="${branchColor(b)}">${escXml(b)}</text>`);
    // Branch swim-line
    parts.push(`<line x1="${x}" y1="${y + 8}" x2="${x}" y2="${height - padding}" stroke="${branchColor(b)}" stroke-width="2" opacity="0.3"/>`);
    parts.push(focus.show(parts.splice(first).join(''), b));
  }

  // Parent connections
  for (const c of commits) {
    const cp = commitPositions.get(c.id);
    if (!cp) continue;
    const first = parts.length;
    for (const pid of c.parents) {
      const pp = commitPositions.get(pid);
      if (!pp) continue;
      const sameLane = pp.x === cp.x;
      const stroke = branchColor(c.branch);
      if (sameLane) {
        parts.push(`<line x1="${pp.x}" y1="${pp.y}" x2="${cp.x}" y2="${cp.y}" stroke="${stroke}" stroke-width="2"/>`);
      } else {
        // Curve from parent commit to child
        const midY = (pp.y + cp.y) / 2;
        parts.push(`<path d="M ${pp.x} ${pp.y} C ${pp.x} ${midY}, ${cp.x} ${midY}, ${cp.x} ${cp.y}" stroke="${stroke}" stroke-width="2" fill="none"/>`);
      }
    }
    parts.push(focus.show(parts.splice(first).join(''), c.branch));
  }

  // Commit nodes
  for (const [i, c] of commits.entries()) {
    const cp = commitPositions.get(c.id);
    if (!cp) continue;
    const first = parts.length;
    const color = branchColor(c.branch);
    const r = 9;
    if (c.type === 'REVERSE') {
      parts.push(`<rect x="${cp.x - r}" y="${cp.y - r}" width="${r * 2}" height="${r * 2}" fill="${dark ? '#0f172a' : '#ffffff'}" stroke="${color}" stroke-width="2"/>`);
    } else if (c.type === 'HIGHLIGHT') {
      parts.push(`<rect x="${cp.x - r}" y="${cp.y - r}" width="${r * 2}" height="${r * 2}" rx="3" fill="${color}" stroke="${color}" stroke-width="2"/>`);
    } else if (c.isMerge) {
      parts.push(`<circle cx="${cp.x}" cy="${cp.y}" r="${r}" fill="${dark ? '#0f172a' : '#ffffff'}" stroke="${color}" stroke-width="2.5"/>`);
      parts.push(`<circle cx="${cp.x}" cy="${cp.y}" r="${r - 4}" fill="${color}"/>`);
    } else {
      parts.push(`<circle cx="${cp.x}" cy="${cp.y}" r="${r}" fill="${color}" stroke="${dark ? '#0f172a' : '#ffffff'}" stroke-width="2"/>`);
    }
    // Commit id label
    parts.push(`<text x="${labelX}" y="${cp.y + 4}" font-family='${MONO_FAMILY}' font-size="11" fill="${common.text}">${escXml(c.id)}</text>`);
    if (c.tag) {
      const tagX = tagAt(c);
      parts.push(`<rect x="${tagX}" y="${cp.y - 8}" width="${c.tag.length * 6.5 + 12}" height="16" rx="3" fill="${color}" opacity="${brand || nova ? 1 : 0.85}"/>`);
      parts.push(`<text x="${tagX + 6}" y="${cp.y + 4}" font-size="10" font-weight="700" fill="${brand ? brandText(color) : '#ffffff'}">${escXml(c.tag)}</text>`);
    }
    parts.push(focus.show(parts.splice(first).join(''), c.branch));
    const own = notes.get(i);
    for (const n of own?.notes ?? []) {
      parts.push(showNote(focus, drawNote({ ...n, x: own!.x, y: cp.y - own!.height / 2 + n.y }, options), n.text, c.branch));
    }
  }

  parts.push('</svg>');
  return applyLook(parts.join(''), options.look);
}

// ── Helper: parse SVG string into element ───────────────────────────────

/** Parse an SVG string to an SVGSVGElement so it can flow through the
 *  centralized export pipeline (which expects a DOM element). */
export function svgStringToElement(svg: string): SVGSVGElement | null {
  if (typeof window === 'undefined' || !window.DOMParser) return null;
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.tagName !== 'svg') return null;
  // Import into the live document so the element behaves normally.
  const imported = document.importNode(root, true) as unknown as SVGSVGElement;
  return imported;
}
