// Dagre-based DAG layout for FlowchartIR.
//
// Takes a FlowchartIR + per-node dimensions and returns absolute positions
// for every node. Renderer-agnostic — produces plain { x, y } coordinates.

import dagre from 'dagre';
import type { FlowchartIR, FlowDirection } from '../types';
import {
  SUBGRAPH_PADDING,
  computeSubgraphBoxes,
  flattenSubgraphs,
  flowchartNodeSize,
  subgraphTitleWidth,
  type BBox,
  type NodeSize,
} from './flowchartGeometry';

export type { NodeSize };

export interface LayoutResult {
  /** Absolute top-left coordinates per node id. */
  nodePositions: Map<string, { x: number; y: number }>;
  /** Bounding box of the entire graph (post-padding). */
  width: number;
  height: number;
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
  /** Leave room for subgraph frames and their titles. Default: true. Turn off
   *  when node sizes are not in px, or when frames are not drawn. */
  subgraphFrames?: boolean;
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

  const first = runDagre(ir, sizes, sizes, options);
  if (options.subgraphFrames === false || !ir.subgraphs?.length) return first;

  // Dagre sizes a cluster by its content only, so a title wider than that
  // would run into the neighbours. Reserve the missing width on one node of
  // each such subgraph and lay out again; the node itself is not drawn wider.
  const slots = reserveTitleWidth(ir, sizes, first.nodePositions);
  const result = slots ? runDagre(ir, sizes, slots, options) : first;

  const margin = options.margin ?? 24;
  for (const frame of computeSubgraphBoxes(ir, toBoxes(result.nodePositions, sizes)).values()) {
    result.width = Math.max(result.width, frame.x + frame.width + margin);
    result.height = Math.max(result.height, frame.y + frame.height + margin);
  }
  return result;
}

function toBoxes(
  positions: Map<string, { x: number; y: number }>,
  sizes: Map<string, NodeSize>,
): Map<string, BBox> {
  return new Map([...positions].map(([id, pos]) => [id, { ...pos, ...sizes.get(id)! }]));
}

function reserveTitleWidth(
  ir: FlowchartIR,
  sizes: Map<string, NodeSize>,
  positions: Map<string, { x: number; y: number }>,
): Map<string, NodeSize> | null {
  const boxes = toBoxes(positions, sizes);
  const slots = new Map(sizes);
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
    const needed = subgraphTitleWidth(sg.label) - SUBGRAPH_PADDING * 2;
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

/** One dagre pass. `slots` is the space reserved per node; `sizes` is what will
 *  be drawn, centered in its slot. */
function runDagre(
  ir: FlowchartIR,
  sizes: Map<string, NodeSize>,
  slots: Map<string, NodeSize>,
  options: DagreLayoutOptions,
): LayoutResult {
  const nodeSep = options.nodeSeparation ?? 60;
  const rankSep = options.rankSeparation ?? 80;
  const margin = options.margin ?? 24;

  const g = new dagre.graphlib.Graph({ multigraph: true, compound: true });
  g.setGraph({
    rankdir: DAGRE_RANK_DIR[ir.direction],
    nodesep: nodeSep,
    ranksep: rankSep,
    marginx: margin,
    marginy: margin,
  });
  g.setDefaultEdgeLabel(() => ({}));

  // Subgraph parents (compound graph), nested ones inside their parent
  const subgraphs = flattenSubgraphs(ir.subgraphs);
  const parentOf = new Map(subgraphs.map((sg) => [sg.id, sg.parent]));
  for (const sg of subgraphs) {
    g.setNode(sg.id, { label: sg.label, clusterLabelPos: 'top' });
    if (sg.parent) g.setParent(sg.id, sg.parent);
  }

  // Nodes — also track one representative child per subgraph so that any
  // edges pointing at the subgraph itself can be redirected. Dagre's
  // compound layout crashes with "Cannot set properties of undefined
  // (setting 'rank')" if an edge endpoint is the cluster node.
  const representativeChild = new Map<string, string>();
  for (const node of ir.nodes) {
    g.setNode(node.id, { ...slots.get(node.id)!, label: node.label });
    if (node.subgraph && parentOf.has(node.subgraph)) {
      g.setParent(node.id, node.subgraph);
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
  for (const edge of ir.edges) {
    const source = resolveEndpoint(edge.source);
    const target = resolveEndpoint(edge.target);
    if (!source || !target) continue;
    if (!g.hasNode(source) || !g.hasNode(target)) continue;
    // A node linked to its own subgraph may have been redirected to itself.
    if (source === target && edge.source !== edge.target) continue;
    g.setEdge(source, target, edge.label ? { label: edge.label } : {});
  }

  dagre.layout(g);

  const nodePositions = new Map<string, { x: number; y: number }>();
  let maxX = 0;
  let maxY = 0;
  for (const node of ir.nodes) {
    const { x, y } = g.node(node.id) as { x: number; y: number };
    const size = sizes.get(node.id)!;
    // dagre returns the CENTER of the node — convert to top-left
    const topLeft = { x: x - size.width / 2, y: y - size.height / 2 };
    nodePositions.set(node.id, topLeft);
    maxX = Math.max(maxX, topLeft.x + size.width);
    maxY = Math.max(maxY, topLeft.y + size.height);
  }

  return {
    nodePositions,
    width: maxX + margin,
    height: maxY + margin,
  };
}
