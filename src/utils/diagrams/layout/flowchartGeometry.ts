// Flowchart geometry shared by the layout pass, the SVG builder and the React
// renderer: label wrapping, node sizes and subgraph frames. Layout and drawing
// must agree on these numbers, so this is the only place they are defined.

import type { FlowchartIR, NodeIR, StyleIR, SubgraphIR } from '../types';

export interface NodeSize {
  width: number;
  height: number;
}

export interface BBox extends NodeSize {
  x: number;
  y: number;
}

// ── Text ─────────────────────────────────────────────────────────────────

// Mermaid-style hard line break. Recognised in labels everywhere text is
// rendered through wrapText/tspans.
const BR_REGEX = /<br\s*\/?>/gi;

/** Split a label on `<br>` / `<br/>` (case-insensitive) into hard-break
 *  segments. The `<br>` tokens themselves are removed. */
export function splitOnBr(text: string): string[] {
  return text.split(BR_REGEX);
}

/** Wrap text to multiple lines. Honours `<br/>` as a hard line break; within
 *  each segment, word-wraps when the segment exceeds maxChars. */
export function wrapText(text: string, maxChars: number): string[] {
  const segments = splitOnBr(text);
  const out: string[] = [];
  for (const seg of segments) {
    if (seg.length <= maxChars) {
      out.push(seg);
      continue;
    }
    const words = seg.split(/\s+/);
    let line = '';
    for (const w of words) {
      if ((line + ' ' + w).trim().length > maxChars && line) {
        out.push(line);
        line = w;
      } else {
        line = (line + ' ' + w).trim();
      }
    }
    if (line) out.push(line);
  }
  return out;
}

/** Approximate rendered width in px. There is no DOM to measure with when
 *  running headless, so this errs slightly wide. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let em = 0;
  // NFD splits accented letters into base + marks, so `Ứ` counts as `U`.
  for (const ch of text.normalize('NFD')) {
    if (/\p{M}/u.test(ch)) continue;
    if (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uff60]|\p{Extended_Pictographic}/u.test(ch) && !/\d/.test(ch)) em += 1.05;
    else if (/[mwMW@%]/.test(ch)) em += 0.92;
    else if (/\p{Lu}/u.test(ch)) em += 0.72;
    else if (/[\sijltfrI.,:;'|!()[\]/-]/.test(ch)) em += 0.38;
    else em += 0.6;
  }
  return em * fontSize;
}

// ── Node sizes ───────────────────────────────────────────────────────────

/** Characters per line inside each node shape. */
export const FLOW_WRAP = { rect: 24, decision: 18, circle: 12 } as const;

/** Width of the slanted or notched part of hexagons, trapezoids and flags. */
export const SLANT = 14;
const RECT_PADDING_X = 16;
const RECT_MIN_WIDTH = 96;

function widestLine(lines: string[], fontSize: number): number {
  return Math.max(0, ...lines.map((l) => estimateTextWidth(l, fontSize)));
}

/** Size of a flowchart node, fitted to its label as it will be wrapped. */
export function flowchartNodeSize(node: NodeIR): NodeSize {
  if (node.kind === 'user' || node.kind === 'start' || node.kind === 'end') {
    // A w×h text block fits a circle of its diagonal.
    const lines = wrapText(node.label, FLOW_WRAP.circle);
    const diagonal = Math.hypot(widestLine(lines, 12), lines.length * 14);
    const size = Math.max(84, Math.ceil(diagonal) + (node.shape === 'double-circle' ? 24 : 14));
    return { width: size, height: size };
  }
  if (node.kind === 'icon') return { width: 100, height: 96 };

  if (node.kind === 'decision') {
    const lines = wrapText(node.label, FLOW_WRAP.decision);
    const textHeight = lines.length * 14;
    const height = Math.max(72, textHeight * 2 + 32);
    // A w×h text block fits a W×H diamond when w/W + h/H <= 1.
    const fitted = widestLine(lines, 12) / (1 - textHeight / height);
    return { width: Math.max(110, Math.ceil(fitted) + 16), height };
  }

  const lines = wrapText(node.label, FLOW_WRAP.rect);
  const width = Math.max(
    RECT_MIN_WIDTH,
    Math.ceil(widestLine(lines, 13)) + RECT_PADDING_X * 2,
  );
  const height = 48 + (lines.length - 1) * 18;
  if (node.shape) return { width: width + SLANT * 2, height };
  // The subroutine shape has a second, inset border.
  return node.kind === 'queue' ? { width: width + 8, height: height + 8 } : { width, height };
}

// ── Subgraph frames ──────────────────────────────────────────────────────

export const SUBGRAPH_TITLE_FONT_SIZE = 12;
/** Space between a frame's top edge and its content, holding the title. */
export const SUBGRAPH_HEADER = 36;
export const SUBGRAPH_PADDING = 16;

/** Space a frame takes around its content, in px or in character cells. */
export interface FrameMetrics {
  /** Left and right. */
  side: number;
  top: number;
  bottom: number;
  /** Frame width needed to show the title on one line. */
  titleWidth: (label: string) => number;
  /** Keep frames on whole units, for character cells. */
  snap?: boolean;
}

export interface FlatSubgraph {
  id: string;
  label: string;
  parent?: string;
  style?: StyleIR;
}

/** Flatten nested subgraphs, parents before their children. A repeated id is
 *  kept only once, so a subgraph can never end up as its own ancestor. */
export function flattenSubgraphs(
  subgraphs: SubgraphIR[] | undefined,
  parent?: string,
  seen = new Set<string>(),
): FlatSubgraph[] {
  return (subgraphs ?? []).flatMap((sg) => {
    if (seen.has(sg.id)) return [];
    seen.add(sg.id);
    return [
      { id: sg.id, label: sg.label, parent, style: sg.style },
      ...flattenSubgraphs(sg.subgraphs, sg.id, seen),
    ];
  });
}

/** Frame width needed to show the title on one line. */
export function subgraphTitleWidth(label: string): number {
  const text = splitOnBr(label).join(' ');
  return Math.ceil(estimateTextWidth(text, SUBGRAPH_TITLE_FONT_SIZE)) + SUBGRAPH_PADDING * 2;
}

export const SVG_FRAME: FrameMetrics = {
  side: SUBGRAPH_PADDING,
  top: SUBGRAPH_HEADER,
  bottom: SUBGRAPH_PADDING,
  titleWidth: subgraphTitleWidth,
};

/** Frame rectangle for each subgraph, wrapped around its nodes and nested
 *  frames. Subgraphs without any positioned node get no frame. */
export function computeSubgraphBoxes(
  ir: FlowchartIR,
  nodeBoxes: Map<string, BBox>,
  metrics: FrameMetrics = SVG_FRAME,
): Map<string, BBox> {
  const flat = flattenSubgraphs(ir.subgraphs);
  const content = new Map<string, BBox[]>(flat.map((sg) => [sg.id, []]));
  for (const node of ir.nodes) {
    const box = nodeBoxes.get(node.id);
    if (box && node.subgraph) content.get(node.subgraph)?.push(box);
  }

  const frames = new Map<string, BBox>();
  // Children come after their parents, so walk backwards: inner frames first.
  for (const sg of [...flat].reverse()) {
    const boxes = content.get(sg.id)!;
    if (boxes.length === 0) continue;
    const left = Math.min(...boxes.map((b) => b.x)) - metrics.side;
    const right = Math.max(...boxes.map((b) => b.x + b.width)) + metrics.side;
    const top = Math.min(...boxes.map((b) => b.y)) - metrics.top;
    const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + metrics.bottom;
    const width = Math.max(right - left, metrics.titleWidth(sg.label));
    const x = (left + right - width) / 2;
    const frame = { x: metrics.snap ? Math.floor(x) : x, y: top, width, height: bottom - top };
    frames.set(sg.id, frame);
    if (sg.parent) content.get(sg.parent)?.push(frame);
  }
  return frames;
}
