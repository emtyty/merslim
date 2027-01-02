// Dagre-based DAG layout for FlowchartIR.
//
// Takes a FlowchartIR + per-node dimensions and returns absolute positions
// for every node. Renderer-agnostic — produces plain { x, y } coordinates.

import dagre from 'dagre';
import { boxesWithNotes, flowchartNotes } from '../notes';
import type { FlowchartIR, FlowDirection, NodeIR } from '../types';
import {
  SLANT,
  SVG_FRAME,
  computeSubgraphBoxes,
  flattenSubgraphs,
  flowchartNodeSize,
  type BBox,
  type FrameMetrics,
  type NodeSize,
} from './flowchartGeometry';
import { SELF_LOOP_SIZE, edgeLabelSize, routeEdges, type EdgeRoute, type Point, type RouteEnd } from './edgeRouting';

export type { NodeSize };

export interface LayoutResult {
  /** Absolute top-left coordinates per node id. */
  nodePositions: Map<string, { x: number; y: number }>;
  /** Bounding box of the entire graph (post-padding). */
  width: number;
  height: number;
  /** Path per edge, in the order of `ir.edges`. Pass it to the SVG builder.
   *  Empty for edges that were not laid out and with `subgraphFrames: false`. */
  edgeRoutes: (EdgeRoute | undefined)[];
}

export interface DagreLayoutOptions {
  /** Default node size when not provided per-node. When omitted, nodes are
   *  sized to fit their label, matching what `buildFlowchartSvg` draws. */
  defaultNodeSize?: NodeSize;
  /** Map of nodeId → { width, height }. Falls back to defaultNodeSize. */
  nodeSizes?: Map<string, NodeSize>;
  /** Spacing between sibling nodes in the same rank. Default: 60. */
  nodeSeparation?: number;
  /** Spacing between ranks. Default: 80. */
  rankSeparation?: number;
  /** Outer margin. Default: 24. */
  margin?: number;
  /** Leave room for subgraph frames, their titles and edge labels, and route
   *  the edges. Default: true. Turn off when node sizes are not in px. */
  subgraphFrames?: boolean;
  /** Frame size to leave room for when `subgraphFrames` is off. */
  frameMetrics?: FrameMetrics;
  /** Least distance of long edges to what they pass. Default: 20. */
  edgeSeparation?: number;
  /** Run edges horizontally and vertically instead of in curves. */
  rightAngles?: boolean;
}

const DAGRE_RANK_DIR: Record<FlowDirection, string> = {
  TB: 'TB',
  BT: 'BT',
  LR: 'LR',
  RL: 'RL',
};

export function layoutFlowchart(ir: FlowchartIR, options: DagreLayoutOptions = {}): LayoutResult {
  const sizes = new Map<string, NodeSize>();
  for (const node of ir.nodes) {
    sizes.set(
      node.id,
      options.nodeSizes?.get(node.id) ?? options.defaultNodeSize ?? flowchartNodeSize(node),
    );
  }

  const inPixels = options.subgraphFrames !== false;
  const notes = flowchartNotes(inPixels ? ir : { ...ir, notes: undefined }, sizes);
  // Nodes are centered in their room, so it grows on both sides.
  const room = new Map(
    [...sizes].map(([id, { width, height }]) => {
      const own = notes.get(id) ?? [];
      const reach = (from: number, to: number, size: number) => size + 2 * Math.max(0, -from, to - size);
      return [id, {
        width: reach(Math.min(...own.map((n) => n.x)), Math.max(...own.map((n) => n.x + n.width)), width),
        height: reach(Math.min(...own.map((n) => n.y)), Math.max(...own.map((n) => n.y + n.height)), height),
      }];
    }),
  );
  const first = runDagre(ir, sizes, room, options);
  const metrics = options.frameMetrics ?? (inPixels ? SVG_FRAME : null);

  // Dagre sizes a cluster by its content only, so a title wider than that
  // would run into the neighbours. Reserve the missing width on one node of
  // each such subgraph and lay out again; the node itself is not drawn wider.
  const slots = metrics && ir.subgraphs?.length ? reserveTitleWidth(ir, room, sizes, first.nodePositions, metrics) : null;
  const result = slots ? runDagre(ir, sizes, slots, options) : first;
  if (!inPixels) return { ...result, edgeRoutes: [] };

  const margin = options.margin ?? 24;
  const boxes = toBoxes(result.nodePositions, sizes);
  const noted = boxesWithNotes(boxes, notes);
  const frames = computeSubgraphBoxes(ir, noted);
  const edgeRoutes = routeFlowchartEdges(ir, boxes, frames, result.bends, options.rightAngles, noted);
  let { width, height } = result;
  for (const frame of [...frames.values(), ...noted.values()]) {
    width = Math.max(width, frame.x + frame.width + margin);
    height = Math.max(height, frame.y + frame.height + margin);
  }
  return { nodePositions: result.nodePositions, width, height, edgeRoutes };
}

/** How edges meet a node of this kind. */
export function routeEndFor(node: NodeIR, box: BBox): RouteEnd {
  if (node.kind === 'decision') return { box, outline: 'diamond' };
  if (node.kind === 'user' || node.kind === 'start' || node.kind === 'end') return { box, outline: 'ellipse' };
  switch (node.shape) {
    case 'parallelogram':
    case 'parallelogram-alt':
    case 'trapezoid':
    case 'trapezoid-alt':
      return { box, inset: { left: SLANT / 2, right: SLANT / 2 } };
    case 'flag':
      return { box, inset: { left: SLANT, right: 0 } };
    default:
      return { box };
  }
}

/** Route every edge whose two ends have a box. Without `bends` (positions
 *  chosen by the caller) edges run directly between the nodes. */
export function routeFlowchartEdges(
  ir: FlowchartIR,
  boxes: Map<string, BBox>,
  frames: Map<string, BBox>,
  bends?: (EdgeBends | undefined)[],
  rightAngles = false,
  /** What edges keep clear of: the nodes, with what is next to them. */
  occupied = boxes,
): (EdgeRoute | undefined)[] {
  const ends = new Map<string, RouteEnd>();
  for (const [id, box] of frames) ends.set(id, { box, floating: true });
  for (const node of ir.nodes) {
    const box = boxes.get(node.id);
    if (box) ends.set(node.id, routeEndFor(node, box));
  }
  const pairKey = (e: { source: string; target: string }) => JSON.stringify([e.source, e.target].sort());
  const pairs = new Map<string, number>();
  for (const e of ir.edges) pairs.set(pairKey(e), (pairs.get(pairKey(e)) ?? 0) + 1);
  const ranksHorizontal = ir.direction === 'LR' || ir.direction === 'RL';
  return routeEdges(
    ir.edges.map((edge, i) => {
      const source = ends.get(edge.source);
      const target = ends.get(edge.target);
      if (!source || !target) return undefined;
      const bend = bends?.[i];
      let horizontal = ranksHorizontal;
      if (!bend && source !== target) {
        const gapX = Math.max(target.box.x - source.box.x - source.box.width, source.box.x - target.box.x - target.box.width);
        const gapY = Math.max(target.box.y - source.box.y - source.box.height, source.box.y - target.box.y - target.box.height);
        horizontal = gapX > gapY;
      }
      return {
        source,
        target,
        // Between adjacent ranks the one bend only matters for a label or to
        // keep parallel edges apart; without it the curve is smoother.
        via: bend?.points.length === 1 && !edge.label && pairs.get(pairKey(edge)) === 1 ? [] : (bend?.points ?? []),
        label: bend?.label,
        labelSize: edgeLabelSize(edge.label),
        horizontal,
      };
    }),
    rightAngles ? [...occupied.values()] : undefined,
  );
}

function toBoxes(
  positions: Map<string, { x: number; y: number }>,
  sizes: Map<string, NodeSize>,
): Map<string, BBox> {
  return new Map([...positions].map(([id, pos]) => [id, { ...pos, ...sizes.get(id)! }]));
}

function reserveTitleWidth(
  ir: FlowchartIR,
  room: Map<string, NodeSize>,
  sizes: Map<string, NodeSize>,
  positions: Map<string, { x: number; y: number }>,
  metrics: FrameMetrics,
): Map<string, NodeSize> | null {
  const boxes = toBoxes(positions, sizes);
  const slots = new Map(room);
  let changed = false;
  const subgraphs = flattenSubgraphs(ir.subgraphs);
  const parentOf = new Map(subgraphs.map((sg) => [sg.id, sg.parent]));
  const isInside = (id: string | undefined, ancestor: string): boolean =>
    id !== undefined && (id === ancestor || isInside(parentOf.get(id), ancestor));
  for (const sg of subgraphs) {
    const members = ir.nodes.filter((n) => isInside(n.subgraph, sg.id));
    if (members.length === 0) continue;
    const left = Math.min(...members.map((n) => boxes.get(n.id)!.x));
    const right = Math.max(...members.map((n) => boxes.get(n.id)!.x + boxes.get(n.id)!.width));
    const needed = metrics.titleWidth(sg.label) - metrics.side * 2;
    if (right - left >= needed) continue;
    const widest = members.reduce((a, b) =>
      sizes.get(b.id)!.width > sizes.get(a.id)!.width ? b : a,
    );
    const slot = slots.get(widest.id)!;
    slots.set(widest.id, { ...slot, width: Math.max(slot.width, needed) });
    changed = true;
  }
  return changed ? slots : null;
}

interface EdgeBends {
  points: Point[];
  /** Only for labelled edges. */
  label?: Point;
}

/** One dagre pass. `slots` is the space reserved per node; `sizes` is what will
 *  be drawn, centered in its slot. */
function runDagre(
  ir: FlowchartIR,
  sizes: Map<string, NodeSize>,
  slots: Map<string, NodeSize>,
  options: DagreLayoutOptions,
): Omit<LayoutResult, 'edgeRoutes'> & { bends: (EdgeBends | undefined)[] } {
  const nodeSep = options.nodeSeparation ?? 60;
  const rankSep = options.rankSeparation ?? 80;
  const margin = options.margin ?? 24;

  // Dagre keeps ids as keys of plain objects, where a node called
  // `constructor` or `toString` would clash with the built-in property.
  const key = (id: string) => `n:${id}`;
  const g = new dagre.graphlib.Graph({ multigraph: true, compound: true });
  g.setGraph({
    rankdir: DAGRE_RANK_DIR[ir.direction],
    nodesep: nodeSep,
    ranksep: rankSep,
    edgesep: options.edgeSeparation ?? 20,
    marginx: margin,
    marginy: margin,
  });
  g.setDefaultEdgeLabel(() => ({}));

  // Subgraph parents (compound graph), nested ones inside their parent
  const subgraphs = flattenSubgraphs(ir.subgraphs);
  const parentOf = new Map(subgraphs.map((sg) => [sg.id, sg.parent]));
  for (const sg of subgraphs) {
    g.setNode(key(sg.id), { label: sg.label, clusterLabelPos: 'top' });
    if (sg.parent) g.setParent(key(sg.id), key(sg.parent));
  }

  // Nodes — also track one representative child per subgraph so that any
  // edges pointing at the subgraph itself can be redirected. Dagre's
  // compound layout crashes with "Cannot set properties of undefined
  // (setting 'rank')" if an edge endpoint is the cluster node.
  const representativeChild = new Map<string, string>();
  for (const node of ir.nodes) {
    g.setNode(key(node.id), { ...slots.get(node.id)!, label: node.label });
    if (node.subgraph && parentOf.has(node.subgraph)) {
      g.setParent(key(node.id), key(node.subgraph));
      // The node also represents every enclosing subgraph.
      for (let id: string | undefined = node.subgraph; id; id = parentOf.get(id)) {
        if (!representativeChild.has(id)) representativeChild.set(id, node.id);
      }
    }
  }

  // Edges — redirect any endpoint that is itself a subgraph (cluster) to
  // one of its children. Drop the edge if the cluster has no children.
  const resolveEndpoint = (id: string): string | null => {
    if (!parentOf.has(id)) return id;
    return representativeChild.get(id) ?? null;
  };
  const inPixels = options.subgraphFrames !== false;
  for (const [i, edge] of ir.edges.entries()) {
    const source = resolveEndpoint(edge.source);
    const target = resolveEndpoint(edge.target);
    if (!source || !target) continue;
    if (!g.hasNode(key(source)) || !g.hasNode(key(target))) continue;
    // A node linked to its own subgraph may have been redirected to itself.
    if (source === target && edge.source !== edge.target) continue;
    if (!inPixels) {
      g.setEdge(key(source), key(target), {});
      continue;
    }
    // Reserve the label's space; the name keeps parallel edges apart.
    const size = edgeLabelSize(edge.label);
    if (source === target) {
      size.width += SELF_LOOP_SIZE;
      size.height += SELF_LOOP_SIZE;
    }
    g.setEdge(key(source), key(target), { ...size, labelpos: 'c', minlen: edge.minLength ?? 1 }, `e${i}`);
  }

  dagre.layout(g);

  const nodePositions = new Map<string, { x: number; y: number }>();
  let maxX = 0;
  let maxY = 0;
  for (const node of ir.nodes) {
    const { x, y } = g.node(key(node.id)) as { x: number; y: number };
    const size = sizes.get(node.id)!;
    // dagre returns the CENTER of the node — convert to top-left
    const topLeft = { x: x - size.width / 2, y: y - size.height / 2 };
    nodePositions.set(node.id, topLeft);
    maxX = Math.max(maxX, topLeft.x + size.width);
    maxY = Math.max(maxY, topLeft.y + size.height);
  }

  // First and last point are dagre's own guess at the node outline.
  const bends = ir.edges.map((edge, i): EdgeBends | undefined => {
    const source = resolveEndpoint(edge.source);
    const target = resolveEndpoint(edge.target);
    if (!inPixels || !source || !target) return undefined;
    const e = g.edge(key(source), key(target), `e${i}`) as { points?: Point[]; x?: number; y?: number } | undefined;
    if (!e?.points) return undefined;
    for (const p of e.points) {
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return { points: e.points.slice(1, -1), label: e.x !== undefined && e.y !== undefined ? { x: e.x, y: e.y } : undefined };
  });

  return {
    nodePositions,
    bends,
    width: maxX + margin,
    height: maxY + margin,
  };
}
