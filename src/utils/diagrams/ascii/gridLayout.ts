// Dagre-based layout adapter for ASCII rendering.
//
// Reuses the same engine as the SVG flowchart layout (layoutFlowchart from
// ../layout/dagreLayout) — but feeds it character-cell sizes and snaps the
// resulting floating-point coordinates to integer grid positions. The
// builders only ever deal with integer (col, row) so there's no aliasing.

import { layoutFlowchart, type NodeSize } from '../layout/dagreLayout';
import { computeSubgraphBoxes, flattenSubgraphs, type FrameMetrics } from '../layout/flowchartGeometry';
import type { FlowchartIR } from '../types';
import { MAX_TEXT_WIDTH, displayWidth } from './textWidth';

export interface GridBoxPosition {
  col: number;
  row: number;
  width: number;
  height: number;
}

export interface GridLayoutResult {
  positions: Map<string, GridBoxPosition>;
  /** Subgraph frames by id, outer ones before the frames inside them. */
  frames: Map<string, GridBoxPosition>;
}

/** One free cell between a frame and its content; the title is part of the
 *  top border: `┌─ Title ─┐`. */
const FRAME: FrameMetrics = { side: 2, top: 2, bottom: 2, titleWidth: (label) => Math.min(displayWidth(label), MAX_TEXT_WIDTH) + 6, snap: true };

/** Estimate the cell size (chars × rows) for a labeled box. Includes a 2-col
 *  horizontal padding for the border. Default minimum height = 3 (top border,
 *  label row, bottom border). */
export function boxSizeForLabel(label: string, options: { minWidth?: number; height?: number } = {}): NodeSize {
  const minWidth = options.minWidth ?? 7;
  const height = options.height ?? 3;
  return { width: Math.max(minWidth, Math.min(displayWidth(label), MAX_TEXT_WIDTH) + 4), height };
}

/** Run dagre on a FlowchartIR using character-cell node sizes, then snap to
 *  integer grid coordinates suitable for `AsciiCanvas`. */
export function layoutFlowchartAscii(
  ir: FlowchartIR,
  nodeSizes: Map<string, NodeSize>
): GridLayoutResult {
  // Dagre's nodesep/ranksep are measured in the same units as node sizes,
  // i.e. character cells here. 4-cell rank gap leaves room for arrows
  // ('─→ '), 2-cell node gap for vertical channel spacing.
  //
  // We deliberately strip edge labels before handing the IR to dagre. With
  // labels, dagre reserves vertical space for the label text in each rank
  // gap — at character-cell granularity that can mean 20+ blank rows between
  // ranks for a 10-char label. The ASCII builders draw their own edge
  // labels along the orthogonal path, so dagre doesn't need to know about
  // them.
  const labellessIR: FlowchartIR = {
    ...ir,
    edges: ir.edges.map((e) => ({ ...e, label: undefined })),
  };
  // In left-to-right charts labels sit in the rank gap, so it has to fit them.
  const horizontal = ir.direction === 'LR' || ir.direction === 'RL';
  const longestLabel = Math.max(0, ...ir.edges.map((e) => displayWidth(e.label ?? '')));
  const rankSeparation = horizontal ? Math.max(4, Math.min(longestLabel + 3, 32)) : 4;
  // Groups of a top-down chart often end up side by side, with the label of
  // an edge between them in the gap.
  const subgraphs = flattenSubgraphs(ir.subgraphs);
  const groups = new Set(subgraphs.map((sg) => sg.id));
  const groupLabels = ir.edges.filter((e) => groups.has(e.source) || groups.has(e.target)).map((e) => displayWidth(e.label ?? ''));
  const widestGroupLabel = horizontal ? 0 : Math.min(Math.max(0, ...groupLabels), 32);
  const { nodePositions } = layoutFlowchart(labellessIR, {
    defaultNodeSize: { width: 12, height: 3 },
    nodeSizes,
    nodeSeparation: 2,
    rankSeparation,
    margin: 1,
    subgraphFrames: false,
    frameMetrics: FRAME,
    edgeSeparation: Math.max(3, Math.ceil((widestGroupLabel + 5) / 2)),
  });

  const positions = new Map<string, GridBoxPosition>();
  for (const [id, { x, y }] of nodePositions) {
    const size = nodeSizes.get(id) ?? { width: 12, height: 3 };
    positions.set(id, {
      col: Math.round(x),
      row: Math.round(y),
      width: size.width,
      height: size.height,
    });
  }

  const cells = new Map([...positions].map(([id, p]) => [id, { x: p.col, y: p.row, width: p.width, height: p.height }]));
  const boxes = computeSubgraphBoxes(ir, cells, FRAME);
  const frames = new Map<string, GridBoxPosition>();
  for (const { id } of subgraphs) {
    const box = boxes.get(id);
    if (box) frames.set(id, { col: box.x, row: box.y, width: box.width, height: box.height });
  }

  // Start one cell from the top left, whatever dagre reserved there.
  const all = [...positions.values(), ...frames.values()];
  const left = Math.min(...all.map((p) => p.col)) - 1;
  const top = Math.min(...all.map((p) => p.row)) - 1;
  for (const p of all) {
    p.col -= left;
    p.row -= top;
  }
  return { positions, frames };
}
