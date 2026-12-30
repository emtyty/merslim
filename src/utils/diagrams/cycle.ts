// Cycles: states on a ring, joined by arcs. `circuitBreaker` is a cycle whose
// Closed, Open and Half-open states are colored by what they mean.
//
// The source is flowchart syntax, so shapes, `style` and `classDef` work too.

import { parseFlowchart } from './flowchartParser';
import { focusOn } from './highlight';
import { applyLook } from './look';
import { withShadow } from './presentation';
import { noWarn, type Warn } from './parserShared';
import { edgeLabelSize, type EdgeRoute, type Point } from './layout/edgeRouting';
import { FLOW_WRAP, estimateTextWidth, flowchartNodeSize, wrapText, type BBox } from './layout/flowchartGeometry';
import {
  EDGE_DASH,
  FLOW_MARKER,
  applyStyle,
  arrowDef,
  buildFlowNode,
  canvasBounds,
  drawEdges,
  flowMarkers,
  palette,
  svgOpen,
  tspans,
  type BuildOptions,
} from './svgBuilders';
import type { CycleIR, CycleNodeIR, CycleTone, EdgeIR, NodeKind } from './types';

// ── Parser ───────────────────────────────────────────────────────────────

const HEADER_RE = /^([ \t]*)(cycle|circuit-?breaker)(-beta)?\b([^\n]*)/im;

/** Drawn for a `circuitBreaker` without any states of its own. */
const CIRCUIT_BREAKER = `flowchart
HalfOpen[Half-open] -->|Success| Closed
Closed -->|Too many failures| Open
Open -->|Timeout elapsed| HalfOpen
HalfOpen -.->|Failure| Open`;

function breakerTone({ id, label }: { id: string; label: string }): CycleTone | undefined {
  for (const name of [label, id]) {
    const key = name.toLowerCase().replace(/[^a-z]/g, '');
    if (key === 'closed') return 'good';
    if (key === 'open') return 'bad';
    if (key === 'halfopen' || key === 'probe') return 'warn';
  }
  return undefined;
}

export function parseCycle(source: string, warn: Warn = noWarn): CycleIR {
  const header = source.match(HEADER_RE);
  const breaker = header !== null && header[2].toLowerCase() !== 'cycle';
  const text = source.replace(HEADER_RE, (_, indent: string, __, ___, rest: string) => `${indent}flowchart${rest}`);
  const line = header ? source.slice(0, header.index).split('\n').length - 1 : 0;
  if (header && /^\s+(TB|TD|BT|LR|RL)\b/i.test(header[4])) warn(line, 'A cycle has no direction; it runs clockwise from the top');

  let flow = parseFlowchart(text, warn);
  if (breaker && flow.nodes.length === 0) flow = parseFlowchart(CIRCUIT_BREAKER);
  if (flow.subgraphs?.length) warn(line, 'Subgraphs are not drawn in a cycle');

  const nodes: CycleNodeIR[] = flow.nodes.map(({ subgraph: _, ...node }) => {
    const tone = breaker ? breakerTone(node) : undefined;
    return tone ? { ...node, tone } : node;
  });
  const toneOf = new Map(nodes.map((n) => [n.id, n.tone]));
  const ids = new Set(toneOf.keys());
  const edges = flow.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    // A failed probe is the one transition of a breaker that is bad news.
    .map((e) => (toneOf.get(e.source) === 'warn' && toneOf.get(e.target) === 'bad' ? { ...e, tone: 'bad' as const } : e));
  return { type: 'cycle', nodes, edges };
}

// ── Layout ───────────────────────────────────────────────────────────────

const FONT_SIZE = 15;
const LINE_HEIGHT = 19;
const RADIUS = 16;

/** Whether this is a plain or rounded box, rather than a shape with a meaning. */
const isPlain = (node: CycleNodeIR) => !node.shape && ['plain', 'process', 'service'].includes(node.kind);

function nodeSize(node: CycleNodeIR): { width: number; height: number } {
  if (!isPlain(node)) return flowchartNodeSize(node);
  const lines = wrapText(node.label, FLOW_WRAP.rect);
  return {
    // Some room to spare, as looks may set the label in bold.
    width: Math.max(96, Math.ceil(Math.max(...lines.map((l) => estimateTextWidth(l, FONT_SIZE))) * 1.08) + 40),
    height: 54 + (lines.length - 1) * LINE_HEIGHT,
  };
}

/** Order around the ring: follow the edges, so that the main loop runs
 *  clockwise however the source is written. */
function ringOrder(ir: CycleIR): string[] {
  const order = new Set<string>();
  for (const { id } of ir.nodes) {
    for (let at: string | undefined = id; at !== undefined && !order.has(at); ) {
      order.add(at);
      at = ir.edges.find((e) => e.source === at && e.kind !== 'invisible' && !order.has(e.target))?.target;
    }
  }
  return [...order];
}

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const on = (angle: number, r: number): Point => ({ x: r * Math.cos(angle), y: r * Math.sin(angle) });

/** Distance from the middle of a box to its side, going in direction `d`. */
function reach({ width, height }: { width: number; height: number }, d: Point): number {
  const length = Math.hypot(d.x, d.y) || 1;
  return Math.min(width / 2 / (Math.abs(d.x) / length || 1e-9), height / 2 / (Math.abs(d.y) / length || 1e-9));
}

function isInside(p: Point, node: CycleNodeIR, b: BBox): boolean {
  const x = Math.abs(p.x - b.x - b.width / 2);
  const y = Math.abs(p.y - b.y - b.height / 2);
  const [w, h] = [b.width / 2, b.height / 2];
  if (node.kind === 'decision') return x / w + y / h <= 1;
  if (node.kind === 'user' || node.kind === 'start' || node.kind === 'end') return Math.hypot(x, y) <= Math.min(w, h);
  const r = isPlain(node) ? RADIUS : node.shape === 'stadium' ? h : 0;
  const [qx, qy] = [x - w + r, y - h + r];
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) <= r;
}

type Curve = (t: number) => Point;

const overlaps = (a: BBox, b: BBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Positions on a ring, first node at the top, and an arc for every edge. */
export function layoutCycle(ir: CycleIR): { boxes: Map<string, BBox>; routes: (EdgeRoute | undefined)[] } {
  const order = ringOrder(ir);
  const n = order.length;
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const sizes = new Map(ir.nodes.map((node) => [node.id, nodeSize(node)]));
  const at = new Map(order.map((id, i) => [id, i]));
  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n;

  // Which gap of the ring an edge runs along: `i` is from node i to the next.
  const spans = ir.edges.map((e) => {
    const [from, to] = [at.get(e.source)!, at.get(e.target)!];
    if (from === to || e.kind === 'invisible') return undefined;
    if ((from + 1) % n === to) return { gap: from, forward: true };
    if ((to + 1) % n === from) return { gap: to, forward: false };
    return undefined;
  });

  // Wide enough for both nodes, the label and some line in every gap.
  let radius = n < 2 ? 0 : 100;
  for (let i = 0; i < n && n > 1; i++) {
    const along = sub(on(angle(i + 1), 1), on(angle(i), 1));
    const label = Math.max(0, ...ir.edges.map((e, k) => (spans[k]?.gap === i && e.label ? reach(edgeLabelSize(e.label), along) * 2 : 0)));
    const need = reach(sizes.get(order[i])!, along) + reach(sizes.get(order[(i + 1) % n])!, along) + label + 56;
    radius = Math.max(radius, need / (2 * Math.sin(Math.PI / n)));
  }

  const boxes = new Map<string, BBox>();
  order.forEach((id, i) => {
    const c = on(angle(i), radius);
    const size = sizes.get(id)!;
    boxes.set(id, { x: c.x - size.width / 2, y: c.y - size.height / 2, ...size });
  });

  // ── Edges ──
  const ringTaken = new Set<number>();
  // How far out the outermost edge of each gap runs.
  const outer = new Map<number, number>();
  const chords = new Map<string, number>();
  const loops = new Map<string, number>();
  const ringEdge = (gap: number) => ir.edges.findIndex((_, k) => spans[k]?.gap === gap && spans[k]!.forward);

  const curves = ir.edges.map((e, k): Curve | undefined => {
    if (e.kind === 'invisible') return undefined;
    const [from, to] = [at.get(e.source)!, at.get(e.target)!];
    const span = spans[k];
    if (span) {
      const [a, b] = span.forward ? [angle(span.gap), angle(span.gap + 1)] : [angle(span.gap + 1), angle(span.gap)];
      if (span.forward && !ringTaken.has(span.gap)) {
        ringTaken.add(span.gap);
        return (t) => on(a + (b - a) * t, radius);
      }
      // Outside of the ring, clear of the label there.
      const out = on((a + b) / 2, 1);
      const label = (edge: EdgeIR | undefined) => (edge?.label ? reach(edgeLabelSize(edge.label), out) + 10 : 0);
      const inner = outer.get(span.gap) ?? 0;
      const bump = inner + Math.max(44, label(e), inner ? 0 : label(ir.edges[ringEdge(span.gap)]));
      outer.set(span.gap, bump);
      return (t) => on(a + (b - a) * t, radius + bump * Math.sin(Math.PI * t) ** 0.6);
    }
    if (from === to) {
      const count = loops.get(e.source) ?? 0;
      loops.set(e.source, count + 1);
      const out = angle(from);
      const r = 22 + count * 12;
      // From just inside the outline, wherever the shape has it.
      const node = byId.get(e.source)!;
      let edge = 0;
      while (isInside(on(out, radius + edge + 1), node, boxes.get(e.source)!)) edge++;
      const center = on(out, radius + edge + r - 10);
      return (t) => {
        const p = on(out + Math.PI + t * 2 * Math.PI, r);
        return { x: center.x + p.x, y: center.y + p.y };
      };
    }
    // Across the ring; the two directions bend to different sides.
    const key = `${from} ${to}`;
    const count = chords.get(key) ?? 0;
    chords.set(key, count + 1);
    const [p, q] = [on(angle(from), radius), on(angle(to), radius)];
    const d = sub(q, p);
    const side = (28 + count * 36) / Math.hypot(d.x, d.y);
    const c = { x: (p.x + q.x) * 0.3 - d.y * side, y: (p.y + q.y) * 0.3 + d.x * side };
    return (t) => ({
      x: (1 - t) ** 2 * p.x + 2 * t * (1 - t) * c.x + t * t * q.x,
      y: (1 - t) ** 2 * p.y + 2 * t * (1 - t) * c.y + t * t * q.y,
    });
  });

  // Cut each curve off where it leaves one node and enters the other.
  const cut = ir.edges.map((e, k): Curve | undefined => {
    const curve = curves[k];
    if (!curve) return undefined;
    const border = (id: string, from: number, step: number): number | undefined => {
      const inside = (t: number) => isInside(curve(t), byId.get(id)!, boxes.get(id)!);
      let t = from;
      while (inside(t)) {
        t += step;
        if (t < 0 || t > 1) return undefined;
      }
      let [lo, hi] = [t - step, t];
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (inside(mid)) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    const start = border(e.source, 0, 1 / 200);
    const end = border(e.target, 1, -1 / 200);
    return start === undefined || end === undefined || start >= end ? undefined : (t) => curve(start + (end - start) * t);
  });

  const STEPS = 12;
  const points = cut.map((c) => c && Array.from({ length: STEPS + 1 }, (_, i) => c(i / STEPS)));
  const dense = cut.map((c) => c && Array.from({ length: 61 }, (_, i) => c(i / 60)));

  // Labels sit half way, or near there if something else is in the way.
  const placed: BBox[] = [];
  const labels = cut.map((c, k): Point => {
    if (!c) return { x: 0, y: 0 };
    const size = edgeLabelSize(ir.edges[k].label);
    if (!size.width) return c(0.5);
    const loop = ir.edges[k].source === ir.edges[k].target;
    const place = (t: number): Point => {
      const p = c(t);
      if (!loop) return p;
      const out = on(angle(at.get(ir.edges[k].source)!), 1);
      const by = reach(size, out) + 4;
      return { x: p.x + out.x * by, y: p.y + out.y * by };
    };
    const boxAt = (p: Point): BBox => ({ x: p.x - size.width / 2 - 3, y: p.y - size.height / 2 - 3, width: size.width + 6, height: size.height + 6 });
    const tries = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74].map(place);
    const clear = tries.filter((p) => ![...boxes.values(), ...placed].some((b) => overlaps(boxAt(p), b)));
    const offLines = clear.find((p) => {
      const b = boxAt(p);
      return !dense.some((line, j) => j !== k && line?.some((q) => overlaps(b, { ...q, width: 0.01, height: 0.01 })));
    });
    const best = offLines ?? clear[0] ?? tries[0];
    placed.push(boxAt(best));
    return best;
  });

  const f = (v: number) => Math.round(v * 100) / 100;
  const routes = cut.map((c, k): EdgeRoute | undefined => {
    if (!c) return undefined;
    // Cubics with the true direction of the curve at every point.
    const slope = (i: number) => {
      const [lo, hi] = [Math.max(0, i / STEPS - 1e-3), Math.min(1, i / STEPS + 1e-3)];
      const d = sub(c(hi), c(lo));
      const by = 1 / STEPS / 3 / (hi - lo);
      return { x: d.x * by, y: d.y * by };
    };
    const ps = points[k]!;
    let d = `M ${f(ps[0].x)} ${f(ps[0].y)}`;
    for (let i = 1; i <= STEPS; i++) {
      const [p, q, s, e] = [ps[i - 1], ps[i], slope(i - 1), slope(i)];
      d += ` C ${f(p.x + s.x)} ${f(p.y + s.y)}, ${f(q.x - e.x)} ${f(q.y - e.y)}, ${f(q.x)} ${f(q.y)}`;
    }
    return { d, points: ps, label: labels[k] };
  });
  return { boxes, routes };
}

// ── Drawing ──────────────────────────────────────────────────────────────

/** Kinds whose colors carry the meaning, in every palette. */
const TONE_KIND: Record<CycleTone, NodeKind> = { good: 'service', bad: 'queue', warn: 'database' };

const NOVA_TONE = { good: 'success', bad: 'danger', warn: 'warning' } as const;

export function cycleToSvg(ir: CycleIR, options: BuildOptions = {}): string {
  const { common, byKind, brand, nova } = palette(options);
  if (ir.nodes.length === 0) return svgOpen(0, 0, 100, 100, common.canvasBg) + '</svg>';
  const focus = focusOn(ir, options);
  const dark = options.dark ?? false;
  const { boxes, routes } = layoutCycle(ir);
  const { minX, minY, width, height } = canvasBounds([...boxes.values()], routes, ir.edges, options.padding ?? 40);

  const solid = brand && {
    good: brand.tints[0],
    bad: brand.danger,
    warn: brand.highlight,
  };
  const colorsOf = (node: CycleNodeIR) => {
    const base = byKind[node.tone ? TONE_KIND[node.tone] : isPlain(node) ? 'process' : node.kind];
    if (!node.tone) return base;
    if (nova) {
      const { fill, text } = nova[NOVA_TONE[node.tone]];
      return { ...base, border: text, accent: text, bodyBg: fill, text };
    }
    const s = solid?.[node.tone];
    return s ? { border: s.fill, headerBg: s.fill, accent: s.fill, bodyBg: s.fill, text: s.text, detail: s.detail } : { ...base, bodyBg: base.headerBg };
  };
  const bad = solid ? { line: solid.bad.fill, text: solid.bad.fill } : nova ? { line: nova.danger.text, text: nova.danger.text } : { line: byKind.queue.accent, text: byKind.queue.text };

  const parts = [
    svgOpen(minX, minY, width, height, common.canvasBg, 'Cycle diagram'),
    `<defs>${flowMarkers(common)}${ir.edges.some((e) => e.tone) ? arrowDef('arr-bad', bad.line) : ''}</defs>`,
    drawEdges(
      ir.edges.map((e, i) => {
        const mark = (id: string | undefined) => (e.tone && id === 'arr' ? 'arr-bad' : id);
        return {
          route: routes[i],
          label: e.label,
          dash: EDGE_DASH[e.kind ?? 'solid'],
          width: e.kind === 'thick' ? 2.5 : 1.5,
          start: mark(FLOW_MARKER[e.arrow?.source ?? 'none']),
          end: mark(FLOW_MARKER[e.arrow?.target ?? 'arrow']),
          emphasis: focus.line(i, e.source, e.target),
          color: e.tone && bad,
        };
      }),
      common,
    ),
  ];

  for (const node of ir.nodes) {
    const box = boxes.get(node.id)!;
    const c = applyStyle(colorsOf(node), node.style);
    let shape: string;
    if (isPlain(node)) {
      const lines = wrapText(node.label, FLOW_WRAP.rect);
      const cx = box.x + box.width / 2;
      const y = box.y + box.height / 2 + 5 - ((lines.length - 1) * LINE_HEIGHT) / 2;
      // `buildFlowNode` for the outline keeps `style` working in one place.
      const outline = buildFlowNode({ ...node, shape: 'stadium' }, box, c, node.style).match(/^<rect[^>]*>/)![0];
      shape =
        outline.replace(/ rx="[^"]*"/, ` rx="${RADIUS}"`) +
        `<text x="${cx}" y="${y}" text-anchor="middle" font-size="${FONT_SIZE}" font-weight="600" fill="${c.text}">${tspans(lines, cx, LINE_HEIGHT)}</text>`;
    } else {
      shape = buildFlowNode(node, box, c, node.style);
    }
    parts.push(focus.show(brand ? withShadow(shape, dark) : shape, node.id));
  }
  parts.push('</svg>');
  return applyLook(parts.join(''), options.look, true);
}
