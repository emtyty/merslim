// Turns node boxes plus the bend points chosen by the layout into drawable
// edge paths. Edges leave and enter through the side facing the next bend,
// and edges sharing a side are spread out along it, so A→B and B→A stay apart.

import { estimateTextWidth, wrapText, type BBox, type NodeSize } from './flowchartGeometry';

export interface Point {
  x: number;
  y: number;
}

export interface EdgeRoute {
  /** SVG path data. */
  d: string;
  /** Points the path passes through, first and last on the node outlines. */
  points: Point[];
  /** Center of the edge label. */
  label: Point;
}

export type Outline = 'rect' | 'diamond' | 'ellipse';

export interface RouteEnd {
  /** Ends sharing a box object share its ports. */
  box: BBox;
  outline?: Outline;
  /** How far the outline sits inside the box at mid-height (slanted shapes). */
  inset?: { left: number; right: number };
  /** Large frames: attach level with the other end instead of at the middle. */
  floating?: boolean;
}

export interface RouteRequest {
  source: RouteEnd;
  target: RouteEnd;
  /** Bend points between the two nodes, in order. */
  via: Point[];
  label?: Point;
  labelSize?: NodeSize;
  /** Whether ranks run left/right rather than up/down. */
  horizontal: boolean;
}

// ── Labels ───────────────────────────────────────────────────────────────

export const EDGE_LABEL_FONT_SIZE = 11;
export const EDGE_LABEL_LINE_HEIGHT = 14;

export function edgeLabelLines(label: string): string[] {
  return wrapText(label, 30);
}

export function edgeLabelSize(label: string | undefined): NodeSize {
  if (!label) return { width: 0, height: 0 };
  const lines = edgeLabelLines(label);
  return {
    width: Math.ceil(Math.max(...lines.map((l) => estimateTextWidth(l, EDGE_LABEL_FONT_SIZE)))) + 10,
    height: lines.length * EDGE_LABEL_LINE_HEIGHT + 4,
  };
}

// ── Self-loops ───────────────────────────────────────────────────────────

export const SELF_LOOP_SIZE = 34;

function selfLoop(req: RouteRequest): EdgeRoute {
  const { box } = req.source;
  const size = req.labelSize ?? { width: 0, height: 0 };
  // The control points sit further out than the curve reaches (3/4).
  const reach = (SELF_LOOP_SIZE - 6) / 0.75;
  if (req.horizontal) {
    const cx = box.x + box.width / 2;
    const y = box.y + box.height;
    const half = Math.min(14, box.width / 4);
    return {
      d: `M ${n(cx + half)} ${n(y)} C ${n(cx + half)} ${n(y + reach)}, ${n(cx - half)} ${n(y + reach)}, ${n(cx - half)} ${n(y)}`,
      points: [{ x: cx + half, y }, { x: cx, y: y + SELF_LOOP_SIZE - 6 }, { x: cx - half, y }],
      label: { x: cx, y: y + SELF_LOOP_SIZE + size.height / 2 },
    };
  }
  const cy = box.y + box.height / 2;
  const x = box.x + box.width;
  const half = Math.min(14, box.height / 4);
  // Diamonds and circles are narrower away from the middle.
  const at = (y: number) => boundary(req.source, 'R', y);
  return {
    d: `M ${n(at(cy - half))} ${n(cy - half)} C ${n(x + reach)} ${n(cy - half)}, ${n(x + reach)} ${n(cy + half)}, ${n(at(cy + half))} ${n(cy + half)}`,
    points: [{ x: at(cy - half), y: cy - half }, { x: x + SELF_LOOP_SIZE - 6, y: cy }, { x: at(cy + half), y: cy + half }],
    label: { x: x + SELF_LOOP_SIZE + size.width / 2, y: cy },
  };
}

// ── Ports ────────────────────────────────────────────────────────────────

type Side = 'L' | 'R' | 'T' | 'B';

const center = (b: BBox): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const inside = (b: BBox, p: Point) => p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Two decimals are plenty and keep the SVG small. */
const n = (v: number) => Math.round(v * 100) / 100;

function sideTowards(b: BBox, p: Point, horizontal: boolean): Side {
  const h: Side | null = p.x >= b.x + b.width ? 'R' : p.x <= b.x ? 'L' : null;
  const v: Side | null = p.y >= b.y + b.height ? 'B' : p.y <= b.y ? 'T' : null;
  const c = center(b);
  return (horizontal ? h ?? v : v ?? h) ?? (horizontal ? (p.x >= c.x ? 'R' : 'L') : p.y >= c.y ? 'B' : 'T');
}

/** Coordinate of the outline on `side`, at position `cross` along that side. */
function boundary(end: RouteEnd, side: Side, cross: number): number {
  const c = center(end.box);
  const vertical = side === 'T' || side === 'B';
  const half = (vertical ? end.box.height : end.box.width) / 2;
  const crossHalf = (vertical ? end.box.width : end.box.height) / 2;
  const t = Math.min(1, Math.abs(cross - (vertical ? c.x : c.y)) / crossHalf);
  const reach = end.outline === 'diamond' ? half * (1 - t) : end.outline === 'ellipse' ? half * Math.sqrt(1 - t * t) : half;
  switch (side) {
    case 'L':
      return c.x - reach + (end.inset?.left ?? 0);
    case 'R':
      return c.x + reach - (end.inset?.right ?? 0);
    case 'T':
      return c.y - reach;
    case 'B':
      return c.y + reach;
  }
}

interface Port {
  end: RouteEnd;
  side: Side;
  /** The next point along the edge; ports are ordered by it. */
  towards: Point;
  point: Point;
}

function placePorts(ports: Port[]): void {
  const groups = new Map<BBox, Map<Side, Port[]>>();
  for (const p of ports) {
    const sides = groups.get(p.end.box) ?? new Map<Side, Port[]>();
    groups.set(p.end.box, sides);
    sides.set(p.side, [...(sides.get(p.side) ?? []), p]);
  }
  for (const [box, sides] of groups) {
    for (const [side, group] of sides) {
      const vertical = side === 'T' || side === 'B';
      const axis = vertical ? 'x' : 'y';
      const length = vertical ? box.width : box.height;
      const middle = center(box)[axis];
      const pointed = (group[0].end.outline ?? 'rect') !== 'rect';
      const step = group.length > 1 ? Math.min(18, (length * (pointed ? 0.4 : 0.7)) / (group.length - 1)) : 0;
      group.sort((a, b) => a.towards[axis] - b.towards[axis]);
      group.forEach((p, i) => {
        const cross = p.end.floating
          ? clamp(p.towards[axis], box[axis] + 12, box[axis] + length - 12)
          : middle + (i - (group.length - 1) / 2) * step;
        const along = boundary(p.end, side, cross);
        p.point = vertical ? { x: cross, y: along } : { x: along, y: cross };
      });
    }
  }
}

// ── Paths ────────────────────────────────────────────────────────────────

/** Smooth curve through points that advance steadily along one axis. Starts
 *  and ends parallel to that axis and never overshoots (monotone cubic). */
function monotonePath(points: Point[], horizontal: boolean): string {
  const u = points.map((p) => (horizontal ? p.x : p.y));
  const v = points.map((p) => (horizontal ? p.y : p.x));
  const slopes = points.map((_, i) => {
    if (i === 0 || i === points.length - 1) return 0;
    const h0 = u[i] - u[i - 1];
    const h1 = u[i + 1] - u[i];
    const s0 = (v[i] - v[i - 1]) / h0;
    const s1 = (v[i + 1] - v[i]) / h1;
    if (s0 * s1 <= 0) return 0;
    const p = (s0 * h1 + s1 * h0) / (h0 + h1);
    return Math.sign(s0) * Math.min(Math.abs(s0), Math.abs(s1), Math.abs(p) / 2) * 2;
  });
  const at = (a: number, b: number) => (horizontal ? `${n(a)} ${n(b)}` : `${n(b)} ${n(a)}`);
  let d = `M ${at(u[0], v[0])}`;
  for (let i = 1; i < points.length; i++) {
    const h = (u[i] - u[i - 1]) / 3;
    // Two-point edges get longer handles: a plain S-curve.
    const k = points.length === 2 ? 1.5 : 1;
    d += ` C ${at(u[i - 1] + h * k, v[i - 1] + h * k * slopes[i - 1])}, ${at(u[i] - h * k, v[i] - h * k * slopes[i])}, ${at(u[i], v[i])}`;
  }
  return d;
}

/** Polyline with rounded bends, for the rare edge that doubles back. */
function roundedPath(points: Point[]): string {
  const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let d = `M ${n(points[0].x)} ${n(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const m = mid(points[i], points[i + 1]);
    d += ` Q ${n(points[i].x)} ${n(points[i].y)}, ${n(m.x)} ${n(m.y)}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${n(last.x)} ${n(last.y)}`;
}

// ── Right angles ─────────────────────────────────────────────────────────

type Span = [from: number, to: number];

interface Turn {
  point: Point;
  next: Point;
  /** The gap between ranks the turn may move in. */
  gap: Span;
}

/** Path of horizontal and vertical runs. Edges cross over to the next lane
 *  only in the gaps between ranks, and turns sharing a gap are spread out so
 *  that no two edges run on top of each other. */
function rightAngledPaths(routes: { points: Point[]; label?: Point; horizontal: boolean }[], occupied: { boxes: BBox[]; labels: BBox[] }): Point[][] {
  const turns: (Turn & { edge: number; at: number; horizontal: boolean })[] = [];
  const spansOf = (horizontal: boolean): Span[] => {
    const spans = [...occupied.boxes, ...occupied.labels]
      .map((b): Span => (horizontal ? [b.x, b.x + b.width] : [b.y, b.y + b.height]))
      .sort((a, b) => a[0] - b[0]);
    const merged: Span[] = [];
    for (const span of spans) {
      const last = merged[merged.length - 1];
      if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
      else merged.push([...span]);
    }
    return merged;
  };
  const spans = new Map([true, false].map((h) => [h, spansOf(h)]));

  const kept = routes.map(({ points, label, horizontal }, edge) => {
    const u = horizontal ? 'x' : 'y';
    const v = horizontal ? 'y' : 'x';
    const blocked = spans.get(horizontal)!;
    // Bends in a gap serve curves; here they would only add corners.
    const stops = points.filter(
      (p, i) => i === 0 || i === points.length - 1 || p === label || blocked.some(([a, b]) => p[u] > a && p[u] < b),
    );
    for (let i = 1; i < stops.length; i++) {
      const [point, next] = [stops[i - 1], stops[i]];
      if (Math.abs(point[v] - next[v]) < 1) continue;
      const [lo, hi] = [Math.min(point[u], next[u]), Math.max(point[u], next[u])];
      let gap: Span | undefined;
      let from = lo;
      for (const [a, b] of [...blocked, [Infinity, Infinity] as Span]) {
        const to = Math.min(hi, a);
        if (to - from > (gap ? gap[1] - gap[0] : 1)) gap = [from, to];
        from = Math.max(from, b);
      }
      turns.push({ point, next, gap: gap ?? [lo, hi], edge, at: 0, horizontal });
    }
    return stops;
  });

  // Turns whose gaps overlap compete for the same strip.
  const strips: (typeof turns)[] = [];
  for (const turn of [...turns].sort((a, b) => a.gap[0] - b.gap[0])) {
    const strip = strips.find(
      (s) => s[0].horizontal === turn.horizontal && s.some((t) => Math.min(t.gap[1], turn.gap[1]) - Math.max(t.gap[0], turn.gap[0]) > 1),
    );
    if (strip) strip.push(turn);
    else strips.push([turn]);
  }
  for (const strip of strips) {
    const [u, v] = strip[0].horizontal ? (['x', 'y'] as const) : (['y', 'x'] as const);
    // Lane before and after the turn, reading along the ranks.
    const lanes = new Map(strip.map((t) => [t, t.point[u] <= t.next[u] ? [t.point[v], t.next[v]] : [t.next[v], t.point[v]]]));
    // In this order, turns that go the same way do not cross each other.
    const ordered = [...strip].sort((a, b) => {
      const [a0, a1] = lanes.get(a)!;
      const [b0, b1] = lanes.get(b)!;
      const down = a1 > a0;
      return down !== b1 > b0 ? (down ? -1 : 1) : down ? b0 - a0 || b1 - a1 : a0 - b0 || a1 - b1;
    });
    const trackOf = new Map<(typeof strip)[number], number>();
    for (const turn of ordered) {
      const lane = lanes.get(turn)!;
      let track = 0;
      for (const [other, taken] of trackOf) {
        const o = lanes.get(other)!;
        if (Math.max(...o) + 6 >= Math.min(...lane) && Math.min(...o) - 6 <= Math.max(...lane)) track = Math.max(track, taken + 1);
      }
      trackOf.set(turn, track);
    }
    const count = Math.max(...trackOf.values()) + 1;
    for (const turn of strip) {
      const [from, to] = turn.gap;
      turn.at = from + ((to - from) * (trackOf.get(turn)! + 1)) / (count + 1);
    }
  }

  return kept.map((stops, edge) => {
    const { horizontal } = routes[edge];
    const mine = turns.filter((t) => t.edge === edge);
    const out = [stops[0]];
    for (let i = 1; i < stops.length; i++) {
      const turn = mine.find((t) => t.point === stops[i - 1] && t.next === stops[i]);
      if (turn) {
        out.push(horizontal ? { x: turn.at, y: turn.point.y } : { x: turn.point.x, y: turn.at });
        out.push(horizontal ? { x: turn.at, y: turn.next.y } : { x: turn.next.x, y: turn.at });
      }
      out.push(stops[i]);
    }
    return out;
  });
}

const polyline = (points: Point[]) => points.map((p, i) => `${i ? 'L' : 'M'} ${n(p.x)} ${n(p.y)}`).join(' ');

function squareLoop(req: RouteRequest): EdgeRoute {
  const loop = selfLoop(req);
  const [a, out, b] = loop.points;
  const corners = req.horizontal
    ? [a, { x: a.x, y: out.y }, { x: b.x, y: out.y }, b]
    : [a, { x: out.x, y: a.y }, { x: out.x, y: b.y }, b];
  return { ...loop, d: polyline(corners), points: corners };
}

/** Route all edges of a diagram together, since they share ports. Given
 *  `obstacles` (all node boxes), edges run at right angles between them. */
export function routeEdges(requests: (RouteRequest | undefined)[], obstacles?: BBox[]): (EdgeRoute | undefined)[] {
  const ports: Port[] = [];
  const plans = requests.map((req) => {
    if (!req || req.source.box === req.target.box) return null;
    const { source, target } = req;
    // Edges to a frame are laid out to a node inside it; cut that part off.
    let via = req.via;
    while (via.length && inside(source.box, via[0])) via = via.slice(1);
    while (via.length && inside(target.box, via[via.length - 1])) via = via.slice(0, -1);
    const next = via[0] ?? center(target.box);
    const prev = via[via.length - 1] ?? center(source.box);
    const start: Port = { end: source, side: sideTowards(source.box, next, req.horizontal), towards: next, point: next };
    const end: Port = { end: target, side: sideTowards(target.box, prev, req.horizontal), towards: prev, point: prev };
    ports.push(start, end);
    return { via, start, end };
  });
  placePorts(ports);

  const squared: { route: EdgeRoute; points: Point[]; label?: Point; horizontal: boolean }[] = [];
  const routes = requests.map((req, i): EdgeRoute | undefined => {
    if (!req) return undefined;
    const plan = plans[i];
    if (!plan) return obstacles ? squareLoop(req) : selfLoop(req);
    const axis = req.horizontal ? 'x' : 'y';
    const first = plan.start.point;
    const last = plan.end.point;
    const direction = Math.sign(last[axis] - first[axis]) || 1;

    // Keep only bends that move the edge forward by a visible amount.
    const points = [first];
    for (const p of plan.via) {
      const previous = points[points.length - 1];
      if (Math.abs(p[axis] - previous[axis]) >= 4 || Math.abs(p.x - previous.x) + Math.abs(p.y - previous.y) >= 24) points.push(p);
    }
    while (points.length > 1 && Math.abs(points[points.length - 1][axis] - last[axis]) < 4) points.pop();
    points.push(last);

    const alongAxis = (s: Side) => (s === 'L' || s === 'R') === req.horizontal;
    const steady =
      alongAxis(plan.start.side) &&
      alongAxis(plan.end.side) &&
      points.every((p, k) => k === 0 || (p[axis] - points[k - 1][axis]) * direction > 0);
    const middle = points.length > 2 ? points[Math.floor(points.length / 2)] : { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
    const route = {
      d: steady ? monotonePath(points, req.horizontal) : roundedPath(points),
      points,
      label: req.label ?? middle,
    };
    if (obstacles) {
      const label = req.label && points.find((p) => Math.hypot(p.x - req.label!.x, p.y - req.label!.y) < 2);
      squared.push({ route, points, label, horizontal: req.horizontal });
    }
    return route;
  });

  if (obstacles) {
    const labels = requests.flatMap((req) => {
      const size = req?.labelSize;
      if (!req?.label || !size?.width) return [];
      return [{ x: req.label.x - size.width / 2, y: req.label.y - size.height / 2, ...size }];
    });
    const paths = rightAngledPaths(squared, { boxes: obstacles, labels });
    squared.forEach(({ route }, i) => {
      route.points = paths[i];
      route.d = polyline(paths[i]);
    });
  }
  return routes;
}
