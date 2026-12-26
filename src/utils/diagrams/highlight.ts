// What `highlight` can name in each diagram type, and what stays strong when
// one of those is chosen. Everything else is wrapped in a faded group, which
// `applyLook` recolors.

import type { DiagramLook } from './look';
import type { DiagramIR, MindmapNode, SubgraphIR, XYChartIR } from './types';

interface Item {
  /** What builders ask about: an id, or the IR object itself. */
  key: unknown;
  /** The label, then other names it goes by. */
  names: string[];
  /** Key of what it is part of. Choosing that keeps this too. */
  parent?: unknown;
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
      return ir.participants.map((p) => ({ key: p.id, names: [p.label, p.id] }));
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
    case 'pie':
      return ir.slices.map((s) => ({ key: s, names: [s.label] }));
  }
}

/** Items by label; only if no label matches, by their other names. */
function choose(items: Item[], wanted: string): Item[] {
  for (const level of [0, 1]) {
    const found = items.filter((item) => item.names[level] !== undefined && same(item.names[level], wanted));
    if (found.length > 0) return found;
  }
  return [];
}

/** Labels that can be highlighted, for all types but XY charts. */
export function itemLabels(ir: Exclude<DiagramIR, XYChartIR>): string[] {
  return [...new Set(itemsOf(ir).flatMap((item) => (item.names.length > 0 ? [plain(item.names[0])] : [])))];
}

export function canHighlight(ir: Exclude<DiagramIR, XYChartIR>, wanted: string): boolean {
  return choose(itemsOf(ir), wanted).length > 0;
}

export interface Focus {
  /** Whether any of these stays strong. True for all if nothing is chosen. */
  keeps(...keys: unknown[]): boolean;
  /** `markup`, faded unless one of `keys` stays strong. */
  show(markup: string, ...keys: unknown[]): string;
}

export const faded = (markup: string) => (markup ? `<g class="faded">${markup}</g>` : '');

const EVERYTHING: Focus = { keeps: () => true, show: (markup) => markup };

export function focusOn(ir: Exclude<DiagramIR, XYChartIR>, { look, highlight }: { look?: DiagramLook; highlight?: string }): Focus {
  if (look !== 'presentation' || highlight === undefined) return EVERYTHING;
  const items = itemsOf(ir);
  const kept = new Set(choose(items, highlight).map((item) => item.key));
  if (kept.size === 0) return EVERYTHING;
  const children = new Map<unknown, unknown[]>();
  for (const { key, parent } of items) {
    if (parent === undefined) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(key);
  }
  // A set visits what is added on the way, each key once, so cycles end.
  for (const key of kept) for (const child of children.get(key) ?? []) kept.add(child);
  const keeps = (...keys: unknown[]) => keys.some((k) => kept.has(k));
  return { keeps, show: (markup, ...keys) => (keeps(...keys) ? markup : faded(markup)) };
}
