// What `highlight` can name in each diagram type, and what stays strong when
// some of those are chosen. Everything is wrapped in groups by emphasis, which
// `applyLook` redraws.

import type { DiagramLook } from './look';
import type { DiagramIR, MindmapNode, SubgraphIR, XYChartIR } from './types';

interface Item {
  /** What builders ask about: an id, or the IR object itself. */
  key: unknown;
  /** The label, then other names it goes by. */
  names: string[];
  /** Key of what it is part of. Choosing that keeps this too. */
  parent?: unknown;
  /** Only looked at if nothing else has the name. */
  last?: boolean;
}

/** Key of a section, which has no object of its own. */
export const sectionKey = (name: string | undefined) => `section:${name ?? ''}`;

const plain = (label: string) => label.replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
const same = (a: string, b: string) => plain(a).toLowerCase() === plain(b).toLowerCase();

/** Positions of the label to highlight. Empty when there is none like it. */
export function findLabel(names: string[], wanted: string): number[] {
  return names.flatMap((n, i) => (same(n, wanted) ? [i] : []));
}

function sections(names: (string | undefined)[]): Item[] {
  return [...new Set(names)].flatMap((s) => (s ? [{ key: sectionKey(s), names: [s] }] : []));
}

/** Bars and slices are not listed: charts color those themselves. */
function itemsOf(ir: Exclude<DiagramIR, XYChartIR>): Item[] {
  switch (ir.type) {
    case 'flowchart': {
      const groups = (list: SubgraphIR[] | undefined, parent?: string): Item[] =>
        (list ?? []).flatMap((g) => [{ key: g.id, names: [g.label, g.id], parent }, ...groups(g.subgraphs, g.id)]);
      return [...ir.nodes.map((n) => ({ key: n.id, names: [n.label, n.id], parent: n.subgraph })), ...groups(ir.subgraphs)];
    }
    case 'cycle':
      return ir.nodes.map((n) => ({ key: n.id, names: [n.label, n.id] }));
    case 'state':
      return ir.states.map((s) => ({ key: s.id, names: s.kind === 'state' || s.kind === 'composite' ? [s.label || s.id, s.id] : [], parent: s.parent }));
    case 'architecture':
    case 'c4':
      return (ir.type === 'c4' ? ir.elements : ir.nodes).map((n) => ({ key: n.id, names: [n.label, n.id], parent: n.parent }));
    case 'class':
      return ir.classes.map((c) => ({ key: c.id, names: [c.label, c.id] }));
    case 'er':
      return ir.schema.tables.map((t) => ({ key: t.name, names: [t.name] }));
    case 'sequence':
      return [
        ...ir.participants.map((p) => ({ key: p.id, names: [p.label, p.id] })),
        // Numbered as `autonumber` does.
        ...ir.steps.filter((s) => s.kind === 'message').map((m, i) => ({ key: m, names: [m.label, `#${i + 1}`], last: true })),
      ];
    case 'mindmap': {
      // The root is part of every branch, so it is not a choice of its own.
      const walk = (node: MindmapNode, parent?: string): Item[] => [
        { key: node.id, names: parent === undefined ? [] : [node.label], parent },
        ...node.children.flatMap((c) => walk(c, node.id)),
      ];
      return walk(ir.root);
    }
    case 'gantt':
      return [...ir.tasks.map((t) => ({ key: t, names: [t.label], parent: sectionKey(t.section) })), ...sections(ir.tasks.map((t) => t.section))];
    case 'timeline':
      return [...ir.events.map((e) => ({ key: e, names: [e.text, e.period], parent: sectionKey(e.section) })), ...sections(ir.events.map((e) => e.section))];
    case 'journey':
      return [
        ...ir.sections.flatMap((s) => s.tasks.map((t) => ({ key: t, names: [t.label], parent: sectionKey(s.title) }))),
        ...sections(ir.sections.map((s) => s.title)),
      ];
    case 'quadrant':
      return ir.points.map((p) => ({ key: p, names: [p.label] }));
    case 'gitgraph':
      return ['main', ...ir.ops.flatMap((op) => (op.kind === 'branch' || op.kind === 'checkout' ? [op.name] : []))]
        .filter((name, i, all) => all.indexOf(name) === i)
        .map((name) => ({ key: name, names: [name] }));
    case 'stagetimeline':
      return [...ir.rows.map((r) => ({ key: r, names: [r.name] })), ...sections(ir.stages)];
    case 'pie':
      return ir.slices.map((s) => ({ key: s, names: [s.label] }));
  }
}

/** Items by label; only if no label matches, by their other names. */
function choose(items: Item[], wanted: string): Item[] {
  for (const last of [false, true]) {
    for (const level of [0, 1]) {
      const found = items.filter((item) => !!item.last === last && item.names[level] && same(item.names[level], wanted));
      if (found.length > 0) return found;
    }
  }
  return [];
}

/** Labels that can be highlighted, for all types but XY charts. */
export function itemLabels(ir: Exclude<DiagramIR, XYChartIR>): string[] {
  return [...new Set(itemsOf(ir).flatMap((item) => (item.names[0] ? [plain(item.names[0])] : [])))];
}

// ── Paths ────────────────────────────────────────────────────────────────

type Link = { source: string; target: string } | undefined;

/** Lines a path can follow, by their position in the IR; undefined for types without. */
function linksOf(ir: DiagramIR): Link[] | undefined {
  switch (ir.type) {
    case 'flowchart':
    case 'cycle':
      return ir.edges.map((e) => (e.kind === 'invisible' ? undefined : e));
    case 'state':
      return ir.transitions;
    case 'class':
    case 'c4':
      return ir.relations;
    case 'er':
      return ir.schema.relations.map((r) => ({ source: r.fromTable, target: r.toTable }));
    case 'architecture':
      return ir.edges;
    default:
      return undefined;
  }
}

const ARROW = /-\.->|={2,3}>|-{1,3}>|→/;

/** Whether this is written as a path: `A --> B`. */
export const isPath = (wanted: string) => ARROW.test(wanted);

/** Shortest way from any of `from` to any of `to`, as the nodes along it. */
function route(links: Link[], from: string[], to: string[], bothWays: boolean): string[] | undefined {
  const next = new Map<string, string[]>();
  const add = (a: string, b: string) => (next.get(a) ?? next.set(a, []).get(a)!).push(b);
  for (const l of links) {
    if (!l) continue;
    add(l.source, l.target);
    if (bothWays) add(l.target, l.source);
  }
  const goal = new Set(to);
  const cameFrom = new Map<string, string | undefined>(from.map((id) => [id, undefined]));
  // A map visits what is added on the way, so this is breadth first.
  for (const [at] of cameFrom) {
    if (goal.has(at)) {
      const nodes = [];
      for (let id: string | undefined = at; id !== undefined; id = cameFrom.get(id)) nodes.unshift(id);
      return nodes;
    }
    for (const id of next.get(at) ?? []) if (!cameFrom.has(id)) cameFrom.set(id, at);
  }
  return undefined;
}

// ── What is chosen ───────────────────────────────────────────────────────

/** One label, id or path (`A --> B --> C`), or several. */
export type Highlight = string | string[];

/** The entries, or undefined if nothing was asked for. */
export function highlightList(highlight: Highlight | undefined): string[] | undefined {
  const list = typeof highlight === 'string' ? [highlight] : highlight;
  return list?.length ? list : undefined;
}

/** `none` turns highlighting off, unless something has that name. */
export const isNone = (wanted: string) => wanted.trim().toLowerCase() === 'none';

export const notFound = (wanted: string) => `Highlight "${wanted}" does not name anything that can be highlighted here`;
export const noPaths = (wanted: string) => `Highlight "${wanted}" is a path, which this diagram type does not support`;

interface Chosen {
  /** Named on their own: their lines stay strong too. */
  items: Set<unknown>;
  /** On a path, where only the lines of the path do. */
  stops: Set<unknown>;
  links: Set<number>;
  problems: string[];
}

export function resolveHighlight(ir: Exclude<DiagramIR, XYChartIR>, wanted: string[]): Chosen {
  const all = itemsOf(ir);
  const links = linksOf(ir);
  const chosen: Chosen = { items: new Set(), stops: new Set(), links: new Set(), problems: [] };
  for (const entry of wanted) {
    const found = choose(all, entry);
    for (const item of found) chosen.items.add(item.key);
    if (found.length > 0 || isNone(entry)) continue;
    if (!isPath(entry)) chosen.problems.push(notFound(entry));
    else if (!links) chosen.problems.push(noPaths(entry));
    else {
      const problem = followPath(entry, all, links, chosen);
      if (problem) chosen.problems.push(problem);
    }
  }
  // A message keeps its two ends, but not what else they send.
  if (ir.type === 'sequence') {
    for (const step of ir.steps) {
      if (step.kind === 'message' && chosen.items.has(step)) chosen.stops.add(step.from).add(step.to);
    }
  }
  // Choosing a group keeps what is in it. A set visits what is added on the
  // way, each key once, so cycles end.
  const children = new Map<unknown, unknown[]>();
  for (const { key, parent } of all) {
    if (parent === undefined) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(key);
  }
  for (const set of [chosen.items, chosen.stops]) {
    for (const key of set) for (const child of children.get(key) ?? []) set.add(child);
  }
  return chosen;
}

/** Add the path to `chosen`, or say why it can't be followed. */
function followPath(entry: string, items: Item[], links: Link[], chosen: Chosen): string | undefined {
  const names = entry.split(ARROW).map((name) => name.trim());
  const steps = names.map((name) => choose(items, name).map((item) => item.key as string));
  const unknown = steps.findIndex((s) => s.length === 0);
  if (unknown !== -1) return `Highlight "${entry}": there is no "${names[unknown]}" here`;

  const hops = new Set<string>();
  const hop = (a: string, b: string) => JSON.stringify([a, b]);
  let at = steps[0];
  const stops = new Set<string>();
  for (let i = 1; i < steps.length; i++) {
    // Along the arrows if possible, else against them.
    const along = route(links, at, steps[i], false);
    const nodes = along ?? route(links, at, steps[i], true);
    if (!nodes) return `Highlight "${entry}": nothing connects "${names[i - 1]}" to "${names[i]}"`;
    nodes.forEach((id, n) => {
      stops.add(id);
      // A step back to itself is a loop.
      const before = n > 0 ? nodes[n - 1] : nodes.length === 1 ? id : undefined;
      if (before === undefined) return;
      hops.add(hop(before, id));
      if (!along) hops.add(hop(id, before));
    });
    at = [nodes[nodes.length - 1]];
  }
  for (const id of stops) chosen.stops.add(id);
  links.forEach((l, i) => {
    if (l && hops.has(hop(l.source, l.target))) chosen.links.add(i);
  });
  return undefined;
}

// ── Drawing ──────────────────────────────────────────────────────────────

/** How `applyLook` redraws a group: stepping back, standing out, or as a line
 *  of a highlighted path. */
export type Emphasis = 'faded' | 'strong' | 'onpath';

export const emphasize = (markup: string, emphasis: Emphasis | undefined) => (markup && emphasis ? `<g class="${emphasis}">${markup}</g>` : markup);
export const faded = (markup: string) => emphasize(markup, 'faded');

export interface Focus {
  /** Whether any of these stays strong. True for all if nothing is chosen. */
  keeps(...keys: unknown[]): boolean;
  /** `markup`, faded unless one of `keys` stays strong. */
  show(markup: string, ...keys: unknown[]): string;
  /** For the `index`-th line of the diagram, between these two. */
  line(index: number, source: string, target: string): Emphasis | undefined;
}

const EVERYTHING: Focus = { keeps: () => true, show: (markup) => markup, line: () => undefined };

export function focusOn(ir: Exclude<DiagramIR, XYChartIR>, { look, highlight }: { look?: DiagramLook; highlight?: Highlight }): Focus {
  const wanted = highlightList(highlight);
  if (!wanted) return EVERYTHING;
  const { items, stops, links } = resolveHighlight(ir, wanted);
  if (items.size + stops.size === 0) return EVERYTHING;
  // Solid brand colors stand out as they are; outlines need some help.
  const kept = look === 'presentation' ? undefined : 'strong';
  const keeps = (...keys: unknown[]) => keys.some((k) => items.has(k) || stops.has(k));
  return {
    keeps,
    show: (markup, ...keys) => emphasize(markup, keeps(...keys) ? kept : 'faded'),
    line: (index, source, target) => (links.has(index) ? 'onpath' : items.has(source) || items.has(target) ? kept : 'faded'),
  };
}
