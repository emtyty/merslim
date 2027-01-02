// Mermaid syntax → DiagramIR adapter.
//
// Each diagram type has a focused parser of its own; none of them depends on
// mermaid. Lines a parser cannot use are reported as warnings on the
// ParseResult, so callers can tell a complete diagram from a partial one.
//
// Flowcharts live in ./flowchartParser.ts, XY charts in ./xyChartParser.ts and
// cycles and stage timelines in ./cycle.ts and ./stageTimeline.ts.

import { parseLook, type DiagramLook } from './look';
import { parseAccent } from './presentation';
import { parseFlowchart } from './flowchartParser';
import { parseCycle } from './cycle';
import { parseXYChart } from './xyChartParser';
import { findTarget, takesNotes } from './notes';
import { parseStageTimeline } from './stageTimeline';
import { commitNames } from './svgBuilders';
import { chartHas } from './xyChart';
import { decodeEntities, noWarn, quoteSource, stripQuotes, own, warnUnknown, type Warn } from './parserShared';
import type {
  ArchSide,
  ArchitectureEdge,
  ArchitectureIR,
  ArchitectureNode,
  C4Element,
  C4ElementKind,
  C4IR,
  C4Variant,
  ClassDiagramIR,
  ClassMember,
  ClassNode,
  ClassRelation,
  ClassRelationKind,
  ClassVisibility,
  DiagramIR,
  DiagramType,
  ERDiagramIR,
  FlowDirection,
  GanttDiagramIR,
  GanttItemStatus,
  GanttTask,
  GitGraphIR,
  GitGraphOp,
  JourneyIR,
  JourneySection,
  MindmapIR,
  MindmapNode,
  MindmapShape,
  ParseResult,
  ParseWarning,
  PieChartIR,
  QuadrantChartIR,
  QuadrantPoint,
  RecognizedDiagramType,
  SequenceActivation,
  SequenceArrow,
  SequenceBlockType,
  SequenceIR,
  SequenceMessage,
  SequenceNote,
  SequenceStep,
  StateDiagramIR,
  StateNode,
  TimelineIR,
} from './types';
import type { DbCardinality, DbColumn, DbRelation, DbTable, ParsedSchema } from './types';

// ── Type detection ───────────────────────────────────────────────────────

const HEADER_KEYWORDS: { re: RegExp; type: RecognizedDiagramType }[] = [
  { re: /^(flowchart|graph)\b/i, type: 'flowchart' },
  { re: /^(cycle|circuit-?breaker)\b/i, type: 'cycle' },
  { re: /^erdiagram\b/i, type: 'er' },
  { re: /^sequencediagram\b/i, type: 'sequence' },
  { re: /^classdiagram\b/i, type: 'class' },
  { re: /^statediagram(-v2)?\b/i, type: 'state' },
  { re: /^gantt\b/i, type: 'gantt' },
  { re: /^pie\b/i, type: 'pie' },
  { re: /^quadrantchart\b/i, type: 'quadrant' },
  { re: /^xychart(-beta)?\b/i, type: 'xychart' },
  { re: /^stage-?timeline\b/i, type: 'stagetimeline' },
  { re: /^mindmap\b/i, type: 'mindmap' },
  { re: /^gitgraph\b/i, type: 'gitgraph' },
  { re: /^timeline\b/i, type: 'timeline' },
  { re: /^journey\b/i, type: 'journey' },
  { re: /^c4(context|container|component|deployment)/i, type: 'c4' },
  { re: /^architecture(-beta)?\b/i, type: 'architecture' },
];

export async function detectDiagramType(source: string): Promise<RecognizedDiagramType | null> {
  // Strip BOM and leading directive lines (`%%{init: ...}%%`) before
  // looking at the first content line.
  const clean = blankPreamble(source).text;
  const firstLine = clean
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('%%'));
  if (!firstLine) return null;
  for (const { re, type } of HEADER_KEYWORDS) {
    if (re.test(firstLine)) return type;
  }
  return 'unsupported';
}

/** An entry of `notes:`, not yet split into its target and text. */
interface NoteLine {
  text: string;
  line: number;
}

/** Blank out the BOM, `--- frontmatter ---` and `%%{init}%%` blocks. Lines are
 *  emptied rather than removed so warnings keep their line numbers. */
function blankPreamble(source: string, warn: Warn = noWarn): { text: string; title?: string; look?: DiagramLook; accent?: string; highlight?: string | string[]; noteWidth?: { value: number; line: number }; notes?: NoteLine[] } {
  let text = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const blank = (part: string) => part.replace(/[^\n]+/g, '');
  let title: string | undefined;
  let look: DiagramLook | undefined;
  const readLook = (name: string, line: number) => {
    const known = parseLook(name);
    if (known) look = known;
    else warn(line, `Look "${name}" is not supported and was ignored`);
  };

  let accent: string | undefined;
  let highlight: string | string[] | undefined;
  const readAccent = (color: string, line: number) => {
    const known = parseAccent(color);
    if (known) accent = known;
    else warn(line, `Accent "${color}" is not a color and was ignored`);
  };

  let noteWidth: { value: number; line: number } | undefined;
  const readNoteWidth = (text: string, line: number) => {
    const value = Number(text);
    if (Number.isInteger(value) && value >= 10 && value <= 500) noteWidth = { value, line };
    else warn(line, `Note width "${text}" is not a number of characters from 10 to 500 and was ignored`);
  };

  let notes: NoteLine[] | undefined;
  const readNotes = (entries: NoteLine[], line: number) => {
    if (entries.length > 0) notes = entries;
    else warn(line, 'No notes were read. Write each one as: - "Name: text"');
  };

  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first !== -1 && lines[first].trim() === '---') {
    const close = lines.findIndex((l, i) => i > first && l.trim() === '---');
    if (close !== -1) {
      warnFrontmatter(lines, first + 1, close, warn);
      for (let i = first; i <= close; i++) {
        const m = lines[i].match(/^title:\s*(\S.*)$/);
        if (m) title = stripQuotes(m[1].trim());
        const l = lines[i].match(/^\s*look:\s*["']?(\w+)/);
        if (l) readLook(l[1], i);
        // An unquoted `#` starts a comment in YAML, but the intent is clear.
        const a = lines[i].match(/^\s+accent:\s*(?:"([^"]*)"|'([^']*)'|(\S.*))/);
        if (a) readAccent((a[1] ?? a[2] ?? a[3]).trim(), i);
        const h = lines[i].match(/^\s+highlight:(?=\s|$)(.*)/);
        if (h) highlight = readHighlight(h[1], lines.slice(i + 1, close));
        const w = lines[i].match(/^\s+noteWidth:\s*["']?([^\s"'#]+)/);
        if (w) readNoteWidth(w[1], i);
        const n = lines[i].match(/^(\s+)notes:(?=\s|$)(.*)/);
        if (n) readNotes(noteLines(n[2].trim(), lines.slice(i + 1, close), i, n[1].length), i);
        lines[i] = '';
      }
      text = lines.join('\n');
    }
  }
  // Past the last `}%%` nothing can match, but the search would try anyway.
  const end = text.lastIndexOf('}%%') + 3;
  if (end > 2 && text.includes('%%{')) {
    let line = 0;
    let counted = 0;
    text = text.slice(0, end).replace(/%%\{[^]*?\}%%/g, (part, offset: number, whole: string) => {
      for (; counted < offset; counted++) if (whole[counted] === '\n') line++;
      warnDirective(part, line, warn);
      const l = part.match(/["']?\blook["']?\s*:\s*["'](\w+)/);
      if (l) readLook(l[1], line);
      const a = part.match(/["']?\baccent["']?\s*:\s*["']([^"'\n]*)/);
      if (a) readAccent(a[1].trim(), line);
      const h = part.match(/\bhighlight["']?\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|([\d.-]+)|\[)/);
      if (h) {
        const value = h[1] ?? h[2] ?? h[3];
        highlight = value === undefined ? listItems(part.slice(h.index! + h[0].length)) : value.trim() || undefined;
      }
      const w = part.match(/\bnoteWidth["']?\s*:\s*["']?([^\s"',}]+)/);
      if (w) readNoteWidth(w[1], line);
      const n = part.match(/["']?\bnotes["']?\s*:\s*(\[|"[^"\n]*"|'[^'\n]*')/);
      if (n) readNotes((n[1] === '[' ? listItems(part.slice(n.index! + n[0].length)) ?? [] : [stripQuotes(n[1])]).map((text) => ({ text, line })), line);
      return blank(part);
    }) + text.slice(end);
  }
  // The line patterns below backtrack over whitespace, so cap it. Indentation
  // is kept: it carries the levels of a mindmap.
  text = text.replace(/(?<=\S)[^\S\n]{9,}/g, ' ');
  return { text, title, look, accent, highlight, noteWidth, notes };
}

/** The entries of `notes:`, as a list in either notation, as `Name: text`
 *  lines or as one text. `below` are the lines after it. */
function noteLines(value: string, below: string[], line: number, indent: number): NoteLine[] {
  if (value.startsWith('[')) return (listItems([value.slice(1), ...below].join('\n')) ?? []).map((text) => ({ text, line }));
  const scalar = (text: string) => {
    const quoted = text.match(/^(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/);
    if (quoted) return quoted[1] ?? quoted[2];
    // `Name: "text"`, where either may be quoted.
    const pair = text.replace(/\s#.*$/, '').match(/^("[^"]*"|'[^']*'|[^"'].*?):\s+(.*)$/);
    return pair ? `${stripQuotes(pair[1])}: ${stripQuotes(pair[2].trim())}` : text;
  };
  if (value && !value.startsWith('#')) return [{ text: scalar(value), line }];
  const entries: NoteLine[] = [];
  for (const [i, l] of below.entries()) {
    const text = l.trim();
    if (!text || text.startsWith('#')) continue;
    const deeper = l.length - l.trimStart().length > indent;
    if (!deeper && !text.startsWith('- ')) break;
    entries.push({ text: scalar(text.replace(/^-\s+/, '')), line: line + 1 + i });
  }
  return entries;
}

/** Give the notes to the diagram, and report those with no place in it. */
function addNotes(ir: DiagramIR, entries: NoteLine[], warn: Warn): void {
  if (!takesNotes(ir)) {
    const hint = ir.type === 'sequence' ? '; write "Note over A: text" in the diagram instead' : '; only flowcharts, XY charts and git graphs take them';
    return warn(entries[0].line, `"notes" are not drawn in this diagram type${hint}`);
  }
  const items = ir.type === 'flowchart' ? ir.nodes.map((n): [string, string] => [n.label, n.id]) : ir.type === 'gitgraph' ? commitNames(ir) : [];
  const known = (name: string) => (ir.type === 'xychart' ? chartHas(ir, name) : findTarget(items, name).length > 0);
  for (const { text, line } of entries) {
    // Names may contain colons as well, so take the first one that fits.
    const splits = [...text.matchAll(/:\s+(?=\S)/g)].map((m) => ({ target: decodeEntities(text.slice(0, m.index).trim()), text: decodeEntities(text.slice(m.index + m[0].length).trim()) }));
    const note = splits.find((s) => s.target && known(s.target));
    if (note) (ir.notes ??= []).push(note);
    else if (splits.length === 0) warn(line, `A note needs a name and a text, such as "Name: text". Skipped: ${quoteSource(text)}`);
    else warn(line, `Note skipped: there is no "${splits[0].target}" here`);
  }
}

/** Entries of a `[a, "b"]` list, from past its opening bracket. */
function listItems(text: string): string[] | undefined {
  const items: string[] = [];
  for (const m of text.matchAll(/"([^"]*)"|'([^']*)'|\]|[^\s,\]"'][^,\]\n]*/g)) {
    if (m[0] === ']') break;
    items.push((m[1] ?? m[2] ?? m[0]).trim());
  }
  return items.length > 0 ? items : undefined;
}

/** A YAML value: one text, or a list in either notation. `below` are the lines after it. */
function readHighlight(value: string, below: string[]): string | string[] | undefined {
  const scalar = (text: string) => {
    // A message by its number. Unquoted, YAML takes it for a comment, but the
    // intent is clear.
    const number = text.trim().match(/^#\d+(?=$|\s+#)/);
    if (number) return number[0];
    const quoted = text.trim().match(/^(?:"([^"]*)"|'([^']*)')/);
    return (quoted ? quoted[1] ?? quoted[2] : text.replace(/(?:^|\s)#.*$/, '')).trim();
  };
  if (value.trim().startsWith('[')) return listItems([value.trim().slice(1), ...below].join('\n'));
  const one = scalar(value);
  if (one) return one;
  const items: string[] = [];
  for (const line of below) {
    const item = line.match(/^\s*-\s(.*)/);
    if (item) items.push(scalar(item[1]));
    else if (line.trim() && !line.trim().startsWith('#')) break;
  }
  const named = items.filter(Boolean);
  return named.length > 0 ? named : undefined;
}

function warnSetting(warn: Warn, line: number, name: string, value = ''): void {
  if (name === 'theme' && /^\s*["']?default\b/.test(value)) return;
  if (!['look', 'accent', 'highlight', 'noteWidth', 'notes'].includes(name)) warn(line, `Setting "${name}" is not supported and was ignored`);
}

/** Report the frontmatter settings that change nothing: every top-level key
 *  but `title`, and every direct child of `config` but those `warnSetting` knows. */
function warnFrontmatter(lines: string[], from: number, to: number, warn: Warn): void {
  let inConfig = false;
  let childIndent = 0;
  for (let i = from; i < to; i++) {
    const m = lines[i].match(/^( *)([\w-]+):(?=\s|$)(.*)/);
    if (!m) continue;
    const indent = m[1].length;
    if (indent === 0) {
      inConfig = m[2] === 'config';
      childIndent = 0;
      if (!inConfig && m[2] !== 'title') warnSetting(warn, i, m[2]);
    } else if (inConfig) {
      childIndent ||= indent;
      if (indent === childIndent) warnSetting(warn, i, m[2], m[3]);
    }
  }
}

/** The same for `%%{init: {...}}%%`: every key directly inside its object. */
function warnDirective(part: string, line: number, warn: Warn): void {
  const head = part.match(/^%%\{\s*(\w+)/)?.[1];
  if (!head) return;
  if (head !== 'init' && head !== 'initialize') return warnSetting(warn, line, head);
  let depth = 0;
  let key = '';
  for (const { 0: token, index } of part.matchAll(/"[^"\n]*"|'[^'\n]*'|[\w-]+|[{}[\]:,\n]/g)) {
    if (token === '\n') line++;
    else if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (depth !== 2) continue;
    else if (token === ':') {
      if (key) warnSetting(warn, line, key, part.slice(index + 1, index + 40));
      key = '';
    } else key = token === ',' ? '' : stripQuotes(token);
  }
}

// ── Public API ───────────────────────────────────────────────────────────

const PARSERS: { [T in DiagramType]: (source: string, warn: Warn) => Extract<DiagramIR, { type: T }> } = {
  flowchart: parseFlowchart,
  cycle: parseCycle,
  pie: parsePieChart,
  quadrant: parseQuadrantChart,
  xychart: parseXYChart,
  stagetimeline: parseStageTimeline,
  journey: parseJourney,
  sequence: parseSequence,
  class: parseClassDiagram,
  state: parseStateDiagram,
  er: parseMermaidERDiagram,
  gantt: parseGantt,
  timeline: parseTimeline,
  mindmap: parseMindmap,
  architecture: parseArchitecture,
  c4: parseC4,
  gitgraph: parseGitGraph,
};

function isEmptyIR(ir: DiagramIR): boolean {
  switch (ir.type) {
    case 'flowchart':
    case 'cycle':
      return ir.nodes.length === 0;
    case 'pie':
      return ir.slices.length === 0;
    case 'quadrant':
      return ir.points.length === 0 && !ir.quadrantLabels;
    case 'xychart':
      return ir.series.every((s) => s.values.every((v) => v === null));
    case 'stagetimeline':
      return ir.rows.every((r) => r.values.every((v) => v === null));
    case 'journey':
      return ir.sections.every((s) => s.tasks.length === 0);
    case 'sequence':
      return ir.participants.length === 0;
    case 'class':
      return ir.classes.length === 0;
    case 'state':
      return ir.states.length === 0;
    case 'er':
      return ir.schema.tables.length === 0;
    case 'gantt':
      return ir.tasks.length === 0;
    case 'timeline':
      return ir.events.length === 0;
    case 'mindmap':
      return ir.root.id === '__mm_empty';
    case 'architecture':
      return ir.nodes.length === 0;
    case 'c4':
      return ir.elements.length === 0;
    case 'gitgraph':
      return ir.ops.length === 0;
  }
}

export async function parseToIR(source: string): Promise<ParseResult> {
  const type = await detectDiagramType(source);
  if (type === null) {
    return { ok: false, source, error: 'Empty or whitespace-only source' };
  }
  if (type === 'unsupported') {
    return { ok: false, source, error: 'Unrecognized diagram type' };
  }
  try {
    const warnings: ParseWarning[] = [];
    const warn: Warn = (line, message) => warnings.push({ line: line + 1, message });
    const { text, title, look, accent, highlight, noteWidth, notes } = blankPreamble(source, warn);
    const ir: DiagramIR = PARSERS[type](text, warn);
    if (noteWidth) {
      if (ir.type === 'sequence' || takesNotes(ir)) ir.noteWidth = noteWidth.value;
      else warn(noteWidth.line, 'Setting "noteWidth" only applies to diagrams with notes and was ignored');
    }
    if (notes) addNotes(ir, notes, warn);
    if (isEmptyIR(ir)) warnings.push({ line: 1, message: 'The diagram is empty: nothing to draw was found' });
    warnings.sort((a, b) => a.line - b.line);

    const result: ParseResult = { ok: true, type, ir, warnings, ...(look && { look }), ...(accent && { accent }), ...(highlight && { highlight }) };
    if (title) {
      if (TITLED_TYPES.has(type)) (ir as { title?: string }).title ??= title;
      else result.title = title;
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      source,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const TITLED_TYPES = new Set<DiagramType>(['pie', 'quadrant', 'xychart', 'stagetimeline', 'journey', 'sequence', 'gantt', 'timeline', 'c4', 'gitgraph']);

export { parseFlowchart };

// ── Pie chart parser ─────────────────────────────────────────────────────
//   pie [showData]
//     title Some Title
//     "Slice A" : 42
//     "Slice B" : 17

const PIE_SLICE_RE = /^(?:"([^"]+)"|'([^']+)')\s*:\s*([\d.]+)/;

export function parsePieChart(source: string, warn: Warn = noWarn): PieChartIR {
  const lines = source.split('\n').map((l) => l.trim());
  const ir: PieChartIR = { type: 'pie', slices: [] };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.startsWith('%%')) continue;
    if (/^pie\b/i.test(line)) {
      // `pie showData title Pets` may all share the header line.
      const rest = line.slice(3).trim();
      const header = rest.match(/^(showData\b)?\s*(?:title\s+(.+))?$/i);
      if (header?.[1]) ir.showData = true;
      if (header?.[2]) ir.title = header[2].trim();
      if (!header) warnUnknown(warn, i, line);
      continue;
    }
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }
    const sliceMatch = line.match(PIE_SLICE_RE);
    if (sliceMatch) {
      const value = parseFloat(sliceMatch[3]);
      if (!isNaN(value)) ir.slices.push({ label: sliceMatch[1] ?? sliceMatch[2], value });
    } else warnUnknown(warn, i, line);
  }
  return ir;
}

// ── Quadrant chart parser ────────────────────────────────────────────────

const QUADRANT_POINT_RE = /^("[^"]*"|[^:]+?)(?:::[\w-]+)?\s*:\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/;

export function parseQuadrantChart(source: string, warn: Warn = noWarn): QuadrantChartIR {
  const lines = source.split('\n').map((l) => l.trim());
  const ir: QuadrantChartIR = { type: 'quadrant', points: [] };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.startsWith('%%')) continue;
    if (/^quadrantchart\b/i.test(line)) continue;
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }
    const xAxisMatch = line.match(/^x-axis\s+(.+?)\s*-->\s*(.+)$/i);
    if (xAxisMatch) {
      ir.xAxisLabel = { low: stripQuotes(xAxisMatch[1].trim()), high: stripQuotes(xAxisMatch[2].trim()) };
      continue;
    }
    const xAxisSingle = line.match(/^x-axis\s+(.+)$/i);
    if (xAxisSingle) {
      ir.xAxisLabel = { low: stripQuotes(xAxisSingle[1].trim()), high: '' };
      continue;
    }
    const yAxisMatch = line.match(/^y-axis\s+(.+?)\s*-->\s*(.+)$/i);
    if (yAxisMatch) {
      ir.yAxisLabel = { low: stripQuotes(yAxisMatch[1].trim()), high: stripQuotes(yAxisMatch[2].trim()) };
      continue;
    }
    const yAxisSingle = line.match(/^y-axis\s+(.+)$/i);
    if (yAxisSingle) {
      ir.yAxisLabel = { low: stripQuotes(yAxisSingle[1].trim()), high: '' };
      continue;
    }
    const qMatch = line.match(/^quadrant-([1-4])\s+(.+)$/i);
    if (qMatch) {
      ir.quadrantLabels = ir.quadrantLabels ?? {};
      ir.quadrantLabels[`q${qMatch[1]}` as 'q1' | 'q2' | 'q3' | 'q4'] = stripQuotes(qMatch[2].trim());
      continue;
    }
    const pt = line.match(QUADRANT_POINT_RE);
    if (pt) {
      const x = parseFloat(pt[2]);
      const y = parseFloat(pt[3]);
      if (!isNaN(x) && !isNaN(y)) {
        ir.points.push({ label: stripQuotes(pt[1].trim()), x, y } satisfies QuadrantPoint);
      }
    } else if (!/^classDef\b/.test(line)) warnUnknown(warn, i, line);
  }
  return ir;
}

// ── Journey parser ───────────────────────────────────────────────────────

const JOURNEY_TASK_RE = /^([^:]+?)\s*:\s*([\d.]+)\s*(?::\s*(.*))?$/;

export function parseJourney(source: string, warn: Warn = noWarn): JourneyIR {
  const lines = source.split('\n').map((l) => l.replace(/^\s+/, ''));
  const ir: JourneyIR = { type: 'journey', sections: [] };
  let currentSection: JourneySection | null = null;
  for (const [i, rawLine] of lines.entries()) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith('%%')) continue;
    if (/^journey\b/i.test(line)) continue;
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }
    const sectionMatch = line.match(/^section\s+(.+)$/i);
    if (sectionMatch) {
      currentSection = { title: sectionMatch[1].trim(), tasks: [] };
      ir.sections.push(currentSection);
      continue;
    }
    const taskMatch = line.match(JOURNEY_TASK_RE);
    if (taskMatch) {
      if (!currentSection) {
        currentSection = { title: '', tasks: [] };
        ir.sections.push(currentSection);
      }
      const score = parseFloat(taskMatch[2]);
      const actors = (taskMatch[3] ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
      currentSection.tasks.push({ label: taskMatch[1].trim(), score, actors });
    } else warnUnknown(warn, i, line);
  }
  return ir;
}

// ── Sequence parser ──────────────────────────────────────────────────────
//
// Covers participants (with aliases), messages, notes, activations,
// `autonumber`, and the block keywords loop / alt / opt / par / critical /
// break, which become `block-*` steps.
//
// Arrows are matched by SCANNING for the arrow token rather than via a strict
// id regex so participants with spaces in their name (`Order Service`) work
// even when the source uses the spaceful name as the id.

interface SequenceArrowToken {
  token: string;
  arrow: SequenceArrow;
  bidirectional?: boolean;
}

// At the same position the longest token wins, so `-->>` is not read as `->`.
const SEQ_ARROW_TOKENS: SequenceArrowToken[] = [
  { token: '<<-->>', arrow: 'reply', bidirectional: true },
  { token: '<<->>', arrow: 'sync', bidirectional: true },
  { token: '-->>', arrow: 'reply' },
  { token: '->>', arrow: 'sync' },
  { token: '-->', arrow: 'reply' },
  { token: '->', arrow: 'sync' },
];
// Only tried when none of the above occurs: `-x` may be part of a name.
const SEQ_LETTER_ARROW_TOKENS: SequenceArrowToken[] = [
  { token: '--x', arrow: 'cross' },
  { token: '-x', arrow: 'cross' },
  { token: '--)', arrow: 'async' },
  { token: '-)', arrow: 'async' },
];

interface SequenceArrowMatch {
  from: string;
  to: string;
  arrow: SequenceArrow;
  bidirectional?: boolean;
  label: string;
  activation?: '+' | '-';
}

function firstToken(text: string, tokens: SequenceArrowToken[]): { index: number; token: SequenceArrowToken } | null {
  let best: { index: number; token: SequenceArrowToken } | null = null;
  for (const token of tokens) {
    const index = text.indexOf(token.token);
    if (index === -1) continue;
    if (!best || index < best.index || (index === best.index && token.token.length > best.token.token.length)) {
      best = { index, token };
    }
  }
  return best;
}

function matchSequenceArrow(line: string): SequenceArrowMatch | null {
  const colon = line.indexOf(':');
  const head = colon === -1 ? line : line.slice(0, colon);
  const label = colon === -1 ? '' : line.slice(colon + 1).trim();
  const found = firstToken(head, SEQ_ARROW_TOKENS) ?? firstToken(head, SEQ_LETTER_ARROW_TOKENS);
  if (!found) return null;

  const from = stripQuotes(head.slice(0, found.index).trim());
  let to = head.slice(found.index + found.token.token.length).trim();
  let activation: '+' | '-' | undefined;
  if (to.startsWith('+') || to.startsWith('-')) {
    activation = to[0] as '+' | '-';
    to = to.slice(1).trim();
  }
  to = stripQuotes(to);
  if (!from || !to) return null;
  return {
    from,
    to,
    arrow: found.token.arrow,
    bidirectional: found.token.bidirectional,
    label: decodeEntities(label),
    activation,
  };
}

export function parseSequence(source: string, warn: Warn = noWarn): SequenceIR {
  const lines = source.split('\n').map((l) => l.trim());
  const ir: SequenceIR = { type: 'sequence', participants: [], steps: [] };
  const ensureParticipant = (id: string, label?: string) => {
    const existing = ir.participants.find((p) => p.id === id);
    if (existing) {
      if (label && existing.label === existing.id) existing.label = label;
      return;
    }
    ir.participants.push({ id, label: label ?? id });
  };

  // `box` and `rect` also end with `end`, but draw nothing.
  const openBlocks: { drawn: boolean; line: number }[] = [];
  const activations: SequenceActivation[] = [];
  const active: SequenceActivation[] = [];
  const lastStep = () => Math.max(0, ir.steps.length - 1);
  const activate = (participant: string) => {
    ensureParticipant(participant);
    const a: SequenceActivation = { participant, from: lastStep(), to: lastStep() };
    active.push(a);
    activations.push(a);
  };
  const deactivate = (participant: string, line: number) => {
    const index = active.map((a) => a.participant).lastIndexOf(participant);
    if (index === -1) {
      warn(line, `"${participant}" is deactivated but was not active`);
      return;
    }
    active[index].to = lastStep();
    active.splice(index, 1);
  };

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^sequencediagram\b/i.test(line)) continue;

    // A keyword directly followed by an arrow is a participant's name.
    const word = line.match(
      /^(loop|alt|opt|par|critical|break|else|and|option|rect|box|end|activate|deactivate|autonumber)\b(?!\s*(?:<<)?--?[>x)])\s*(.*)$/i,
    );
    if (word) {
      const kind = word[1].toLowerCase();
      const rest = word[2].trim();
      if (kind === 'end') {
        const block = openBlocks.pop();
        if (!block) warn(i, 'Ignored "end" without an open block');
        else if (block.drawn) ir.steps.push({ kind: 'block-end' });
      } else if (kind === 'else' || kind === 'and' || kind === 'option') {
        if (openBlocks[openBlocks.length - 1]?.drawn) ir.steps.push({ kind: 'block-branch', label: decodeEntities(rest) });
        else warn(i, `Ignored "${kind}" outside a block`);
      } else if (kind === 'rect' || kind === 'box') {
        warn(i, `"${kind}" backgrounds are not drawn`);
        openBlocks.push({ drawn: false, line: i });
      } else if (kind === 'activate') {
        activate(rest);
      } else if (kind === 'deactivate') {
        deactivate(rest, i);
      } else if (kind === 'autonumber') {
        if (!/^off$/i.test(rest)) ir.autonumber = true;
      } else {
        ir.steps.push({ kind: 'block-start', block: kind as SequenceBlockType, label: decodeEntities(rest) });
        openBlocks.push({ drawn: true, line: i });
      }
      continue;
    }

    const titleMatch = line.match(/^title(?:\s*:\s*|\s+)(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }

    // Participant: `participant ID` or `participant ID as Label` or
    //              `participant "Quoted Name"` or `actor User`.
    const partMatch = line.match(/^(create\s+)?(?:participant|actor)\s+(.+)$/i);
    if (partMatch) {
      if (partMatch[1]) warn(i, '"create" is not supported; the participant is shown from the start');
      const rest = partMatch[2].trim();
      const asMatch = rest.match(/^(.+?)\s+as\s+(.+)$/i);
      if (asMatch) {
        ensureParticipant(stripQuotes(asMatch[1].trim()), decodeEntities(stripQuotes(asMatch[2].trim())));
      } else {
        ensureParticipant(stripQuotes(rest));
      }
      continue;
    }
    if (/^destroy\s/i.test(line)) {
      warn(i, '"destroy" is not supported and was ignored');
      continue;
    }

    const noteMatch = line.match(/^note\s+(left of|right of|over)\s+([^:]+)\s*:\s*(.+)$/i);
    if (noteMatch) {
      const sideRaw = noteMatch[1].toLowerCase();
      const side = sideRaw.startsWith('left') ? 'left' : sideRaw.startsWith('right') ? 'right' : 'over';
      const participants = noteMatch[2]
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      participants.forEach((p) => ensureParticipant(p));
      const note: SequenceNote = { kind: 'note', side, participants, text: decodeEntities(noteMatch[3].trim()) };
      ir.steps.push(note);
      continue;
    }

    const arrowMatch = matchSequenceArrow(line);
    if (!arrowMatch) {
      warnUnknown(warn, i, line);
      continue;
    }
    const { from, to, arrow, label, bidirectional, activation } = arrowMatch;
    ensureParticipant(from);
    ensureParticipant(to);
    const msg: SequenceMessage = { kind: 'message', from, to, arrow, label };
    if (bidirectional) msg.bidirectional = true;
    ir.steps.push(msg);
    // `A->>+B` activates the receiver, `B-->>-A` deactivates the sender.
    if (activation === '+') activate(to);
    else if (activation === '-') deactivate(from, i);
  }

  while (openBlocks.length) {
    const block = openBlocks.pop()!;
    warn(block.line, 'Block is never closed with "end"');
    if (block.drawn) ir.steps.push({ kind: 'block-end' });
  }
  for (const a of active) a.to = lastStep();
  if (activations.length) ir.activations = activations;
  return ir;
}

// Re-export Step type for renderer convenience
export type { SequenceStep };

// ── Class diagram parser ─────────────────────────────────────────────────
//   classDiagram
//     Animal <|-- Duck
//     class Animal {
//       +int age
//       +String gender
//       +isMammal()
//     }

const CLASS_VISIBILITY: Record<string, ClassVisibility> = {
  '+': 'public',
  '-': 'private',
  '#': 'protected',
  '~': 'package',
};

// `Name`, `my-name`, `ns.Name`, `List~int~` or `` `Any text` ``
const CLASS_ID = '(?:`[^`]+`|[\\p{L}\\p{N}_.]+(?:-[\\p{L}\\p{N}_.]+)*(?:~[^~\\s]+~+)?)';
const CLASS_RELATION_RE = new RegExp(
  `^(${CLASS_ID})\\s*(?:"([^"]*)")?\\s*(<\\||[<*o])?(--|\\.\\.)(\\|>|[>*]|o(?=[\\s"]))?\\s*(?:"([^"]*)")?\\s*(${CLASS_ID})\\s*(?::\\s*(.*))?$`,
  'u',
);
const CLASS_DECL_RE = new RegExp(`^class\\s+(${CLASS_ID})\\s*(?:\\["([^"]*)"\\])?\\s*(?::::\\s*[\\w-]+)?\\s*(\\{.*)?$`, 'u');
const CLASS_MEMBER_RE = new RegExp(`^(${CLASS_ID})\\s*:\\s*(.+)$`, 'u');

/** `List~List~int~~` → `List<List<int>>` */
function expandGenerics(text: string): string {
  let out = text;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/([\w>])~([^~\s][^~]*)~/g, '$1<$2>');
    if (next === out) break;
    out = next;
  }
  return out;
}

export function parseClassDiagram(source: string, warn: Warn = noWarn): ClassDiagramIR {
  const lines = source.split('\n').map((l) => l.trim());
  const classes = new Map<string, ClassNode>();
  const relations: ClassRelation[] = [];
  let direction: ClassDiagramIR['direction'];

  const ensureClass = (rawId: string): ClassNode => {
    const name = rawId.replace(/`/g, '');
    // `Box~T~` and `Box` are the same class.
    const id = name.replace(/~.*$/, '');
    let cls = classes.get(id);
    if (!cls) {
      cls = { id, label: id, members: [] };
      classes.set(id, cls);
    }
    if (name !== id) cls.label = expandGenerics(name);
    return cls;
  };
  const addMember = (cls: ClassNode, text: string) => {
    const stereotype = matchStereotype(text);
    if (stereotype) {
      cls.stereotype = stereotype;
      return;
    }
    const member = parseClassMember(text);
    if (member) cls.members.push(member);
  };

  let body: { cls: ClassNode; line: number } | null = null;
  let namespaces = 0;
  let inNote = false;

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^classdiagram\b/i.test(line)) continue;
    if (inNote) {
      if (line.includes('"')) inNote = false;
      continue;
    }

    if (body) {
      if (/^\}\s*$/.test(line)) body = null;
      else addMember(body.cls, line);
      continue;
    }

    const decl = line.match(CLASS_DECL_RE);
    if (decl) {
      const cls = ensureClass(decl[1]);
      if (decl[2]) cls.label = decodeEntities(decl[2]);
      const block = decl[3]?.slice(1).trim();
      if (block === undefined) continue;
      const closed = block.endsWith('}');
      for (const part of (closed ? block.slice(0, -1) : block).split(';')) {
        if (part.trim()) addMember(cls, part.trim());
      }
      if (!closed) body = { cls, line: i };
      continue;
    }

    const dir = line.match(/^direction\s+(TB|TD|BT|LR|RL)$/i);
    if (dir) {
      const d = dir[1].toUpperCase();
      direction = (d === 'TD' ? 'TB' : d) as FlowDirection;
      continue;
    }
    if (/^namespace\s.*\{$/.test(line)) {
      warn(i, 'Namespace frames are not drawn; the classes inside are kept');
      namespaces++;
      continue;
    }
    if (line === '}' && namespaces > 0) {
      namespaces--;
      continue;
    }
    if (/^note\b/i.test(line)) {
      warn(i, 'Notes are not supported in class diagrams');
      inNote = (line.match(/"/g) ?? []).length === 1;
      continue;
    }
    const ignored = line.match(/^(classDef|style|cssClass|click|link|callback)\s/);
    if (ignored) {
      warn(i, `"${ignored[1]}" is not supported and was ignored`);
      continue;
    }
    // `<<interface>> Shape`
    const annotation = line.match(/^(<<[^>]+>>)\s*(\S+)$/);
    if (annotation) {
      ensureClass(annotation[2]).stereotype = matchStereotype(annotation[1]);
      continue;
    }

    const rel = line.match(CLASS_RELATION_RE);
    if (rel) {
      const [, left, leftCard, tail, stroke, head, rightCard, right, label] = rel;
      const a = ensureClass(left).id;
      const b = ensureClass(right).id;
      const relation = classRelation(a, b, tail, stroke === '..', head, leftCard, rightCard);
      if (label?.trim()) relation.label = decodeEntities(stripQuotes(label.trim()));
      if (tail && head) warn(i, 'Only one end of a two-way relation is drawn');
      relations.push(relation);
      continue;
    }

    // X : +member  /  X : <<interface>>  — mermaid-style shorthand
    const memberDecl = line.match(CLASS_MEMBER_RE);
    if (memberDecl) {
      addMember(ensureClass(memberDecl[1]), memberDecl[2].trim());
      continue;
    }
    warnUnknown(warn, i, line);
  }
  if (body) warn(body.line, `Class "${body.cls.id}" is never closed with "}"`);

  const ir: ClassDiagramIR = { type: 'class', classes: [...classes.values()], relations };
  if (direction) ir.direction = direction;
  return ir;
}

/** Orient a relation. Inheritance, realization and dependency point at the
 *  arrow head; composition and aggregation start at the diamond. */
function classRelation(
  a: string,
  b: string,
  tail: string | undefined,
  dotted: boolean,
  head: string | undefined,
  leftCard: string | undefined,
  rightCard: string | undefined,
): ClassRelation {
  const mark = tail ?? head;
  const onLeft = tail !== undefined;
  const isDiamond = mark === '*' || mark === 'o';
  // The marked end is the source for diamonds, the target for arrows.
  const flip = mark !== undefined && (isDiamond ? !onLeft : onLeft);

  let kind: ClassRelationKind;
  if (mark === '*') kind = 'composition';
  else if (mark === 'o') kind = 'aggregation';
  else if (mark === '<|' || mark === '|>') kind = dotted ? 'realization' : 'inheritance';
  else kind = dotted ? 'dependency' : 'association';

  const relation: ClassRelation = { source: flip ? b : a, target: flip ? a : b, kind };
  if (mark === '<' || mark === '>') relation.directed = true;
  const sourceCard = flip ? rightCard : leftCard;
  const targetCard = flip ? leftCard : rightCard;
  if (sourceCard) relation.sourceCardinality = sourceCard;
  if (targetCard) relation.targetCardinality = targetCard;
  return relation;
}

function matchStereotype(text: string): string | undefined {
  const m = text.trim().match(/^<<\s*([^>]+?)\s*>>$/);
  return m ? m[1] : undefined;
}

function parseClassMember(text: string): ClassMember | null {
  const t = text.trim();
  if (!t) return null;
  let visibility: ClassVisibility | undefined;
  let body = t;
  const first = body[0];
  if (first in CLASS_VISIBILITY) {
    visibility = CLASS_VISIBILITY[first];
    body = body.slice(1).trim();
  }
  body = expandGenerics(body);
  // Method: `name(params)`, then optionally `$`/`*` and a return type
  const methodMatch = body.match(/^([^\s()]+)\((.*)\)\s*[*$]?\s*:?\s*([^()]*?)\s*[*$]?$/);
  if (methodMatch) {
    return {
      kind: 'method',
      visibility,
      name: methodMatch[1],
      parameters: methodMatch[2] || undefined,
      returnType: methodMatch[3] || undefined,
    };
  }
  // Attribute: "Type name" OR "name : Type"
  const colonMatch = body.match(/^([\w-]+)\s*:\s*(\S.*)$/);
  if (colonMatch) {
    return { kind: 'attribute', visibility, name: colonMatch[1], returnType: colonMatch[2] };
  }
  const typeNameMatch = body.match(/^(\w[\w.]*(?:<.*>)?(?:\[\])*\??)\s+([\w-]+)[*$]?$/);
  if (typeNameMatch) {
    return { kind: 'attribute', visibility, name: typeNameMatch[2], returnType: typeNameMatch[1] };
  }
  // Bare name fallback
  return { kind: 'attribute', visibility, name: body };
}

// ── State diagram parser ─────────────────────────────────────────────────
//   stateDiagram-v2
//     [*] --> Still
//     Still --> Moving : start
//     Moving --> [*]

const STATE_ID = '[\\p{L}\\p{N}_.]+(?:-[\\p{L}\\p{N}_.]+)*';
const STATE_ARROW_RE = new RegExp(
  `^(\\[\\*\\]|${STATE_ID})(?::::[\\w-]+)?\\s*-->\\s*(\\[\\*\\]|${STATE_ID})(?::::[\\w-]+)?\\s*(?::\\s*(.*))?$`,
  'u',
);
const STATE_DECL_RE = new RegExp(
  `^state\\s+(?:"([^"]*)"\\s+as\\s+)?(${STATE_ID})\\s*(?:<<\\s*(\\w+)\\s*>>)?\\s*(\\{)?$`,
  'u',
);
const STATE_LABEL_RE = new RegExp(`^(${STATE_ID})\\s*:\\s*(.+)$`, 'u');
const STATE_BARE_RE = new RegExp(`^(${STATE_ID})(?::::[\\w-]+)?$`, 'u');

export function parseStateDiagram(source: string, warn: Warn = noWarn): StateDiagramIR {
  const lines = source.split('\n').map((l) => l.trim());
  const states = new Map<string, StateNode>();
  const transitions: StateDiagramIR['transitions'] = [];
  let direction: StateDiagramIR['direction'];
  // Stack of composite-state ids; top of stack is the current parent.
  const parentStack: { id: string; line: number }[] = [];
  let inNote = false;

  const currentParent = (): string | undefined => parentStack[parentStack.length - 1]?.id;

  // Markers are scoped per composite so each composite gets its own
  // start/end (otherwise [*] inside a composite collapses onto the global
  // start marker and the diagram's structure breaks).
  const markerId = (kind: 'start' | 'end', parent?: string) =>
    parent ? `__${kind}_${parent}` : `__${kind}`;

  const ensureMarker = (kind: 'start' | 'end'): StateNode => {
    const parent = currentParent();
    const id = markerId(kind, parent);
    let s = states.get(id);
    if (!s) {
      s = { id, label: '', kind, parent };
      states.set(id, s);
    }
    return s;
  };

  const ensureState = (id: string): StateNode => {
    let s = states.get(id);
    if (s) return s;
    s = { id, label: id, kind: 'state', parent: currentParent() };
    states.set(id, s);
    return s;
  };

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^statediagram(-v2)?\b/i.test(line)) continue;
    if (inNote) {
      if (/^end\s+note$/i.test(line)) inNote = false;
      continue;
    }

    const note = line.match(/^note\s+(?:left|right)\s+of\s+[^:]+(:)?/i);
    if (note) {
      warn(i, 'Notes are not supported in state diagrams');
      inNote = !note[1];
      continue;
    }

    // `state X {`, `state "Label" as X`, `state X <<choice>>`
    const decl = line.match(STATE_DECL_RE);
    if (decl) {
      const [, label, id, stereotype, brace] = decl;
      const s = ensureState(id);
      if (label) s.label = decodeEntities(label);
      if (stereotype) {
        const kind = stereotype.toLowerCase();
        if (kind === 'choice' || kind === 'fork' || kind === 'join') s.kind = kind;
        else warn(i, `State type <<${stereotype}>> is not supported, drawn as a plain state`);
      }
      if (brace) {
        s.kind = 'composite';
        parentStack.push({ id, line: i });
      }
      continue;
    }
    if (line === '}') {
      if (!parentStack.pop()) warn(i, 'Ignored "}" without an open state');
      continue;
    }
    if (line === '--') {
      warn(i, 'Concurrent regions are drawn together, without a divider');
      continue;
    }
    const dir = line.match(/^direction\s+(TB|TD|BT|LR|RL)$/i);
    if (dir) {
      const d = dir[1].toUpperCase();
      const parsed = (d === 'TD' ? 'TB' : d) as FlowDirection;
      if (parentStack.length === 0) direction = parsed;
      else if (parsed !== (direction ?? 'TB')) warn(i, `"${line}" inside a state is ignored; the whole diagram shares one direction`);
      continue;
    }
    const ignored = line.match(/^(classDef|class|style|click|hide|scale)\s/);
    if (ignored) {
      warn(i, `"${ignored[1]}" is not supported and was ignored`);
      continue;
    }

    const arrow = line.match(STATE_ARROW_RE);
    if (arrow) {
      const src = arrow[1] === '[*]' ? ensureMarker('start') : ensureState(arrow[1]);
      const tgt = arrow[2] === '[*]' ? ensureMarker('end') : ensureState(arrow[2]);
      transitions.push({
        source: src.id,
        target: tgt.id,
        label: arrow[3]?.trim() ? decodeEntities(arrow[3].trim()) : undefined,
        parent: currentParent(),
      });
      continue;
    }

    // State: stateName : description
    const stateLabel = line.match(STATE_LABEL_RE);
    if (stateLabel) {
      const s = ensureState(stateLabel[1]);
      s.label = decodeEntities(stateLabel[2].trim());
      continue;
    }

    // Bare state declaration
    const bare = line.match(STATE_BARE_RE);
    if (bare) ensureState(bare[1]);
    else warnUnknown(warn, i, line);
  }
  for (const { id, line } of parentStack) warn(line, `State "${id}" is never closed with "}"`);

  const ir: StateDiagramIR = { type: 'state', states: [...states.values()], transitions };
  if (direction) ir.direction = direction;
  return ir;
}

// ── Mermaid erDiagram parser → ParsedSchema ──────────────────────────────
//   erDiagram
//     CUSTOMER ||--o{ ORDER : places
//     CUSTOMER {
//       string name
//       string email PK
//     }

const ER_NAME = '(?:"[^"]+"|[\\p{L}\\p{N}_][\\p{L}\\p{N}_.-]*)';
const ER_BLOCK_RE = new RegExp(`^(${ER_NAME})\\s*(?:\\[([^\\]]+)\\])?\\s*(\\{.*)?$`, 'u');
const ER_RELATION_RE = new RegExp(
  `^(${ER_NAME})\\s*(\\|o|\\|\\||\\}o|\\}\\|)(--|\\.\\.)(o\\||\\|\\||o\\{|\\|\\{)\\s*(${ER_NAME})\\s*(?::\\s*(.*))?$`,
  'u',
);
const ER_CARDINALITY: Record<string, DbCardinality> = {
  '||': 'one', '|o': 'zero-or-one', 'o|': 'zero-or-one', '}|': 'one-or-many', '|{': 'one-or-many', '}o': 'zero-or-many', 'o{': 'zero-or-many',
};

function parseErColumn(line: string): DbColumn | null {
  // Column: `type name [PK, FK, UK] ["comment"]`
  const col = line.match(/^([\p{L}\p{N}_][^\s]*)\s+(\*?[\p{L}\p{N}_][\p{L}\p{N}_.-]*)(?:\s+(.+))?$/u);
  if (!col) return null;
  const flags = (col[3] ?? '').replace(/"[^"]*"?/g, '').toUpperCase();
  const name = col[2].replace(/^\*/, '');
  return {
    name,
    type: col[1],
    isPK: /\bPK\b/.test(flags) || name !== col[2],
    isFK: /\bFK\b/.test(flags),
    isNullable: !/\bNOT NULL\b/.test(flags),
    isUnique: /\bUK\b/.test(flags) || /\bUNIQUE\b/.test(flags),
  };
}

export function parseMermaidERDiagram(source: string, warn: Warn = noWarn): ERDiagramIR {
  const lines = source.split('\n').map((l) => l.trim());
  const tables = new Map<string, DbTable>();
  const aliases = new Map<string, string>();
  const relations: DbRelation[] = [];

  const ensureTable = (rawName: string): DbTable => {
    const name = stripQuotes(rawName);
    let t = tables.get(name);
    if (!t) {
      t = { name, columns: [] };
      tables.set(name, t);
    }
    return t;
  };

  let body: { table: DbTable; line: number } | null = null;

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^erdiagram\b/i.test(line)) continue;

    if (body) {
      const closed = line.endsWith('}');
      const content = (closed ? line.slice(0, -1) : line).trim();
      if (content) {
        const column = parseErColumn(content);
        if (column) body.table.columns.push(column);
        else warnUnknown(warn, i, line);
      }
      if (closed) body = null;
      continue;
    }

    const rel = line.match(ER_RELATION_RE);
    if (rel) {
      const [, from, fromCard, stroke, toCard, to, label] = rel;
      const fromTable = ensureTable(from).name;
      const toTable = ensureTable(to).name;
      // Use the relation label as the FK column name surrogate. Strip
      // surrounding quotes so `: "free text"` doesn't render with the
      // quotes visible in the SVG.
      const labelText = decodeEntities(stripQuotes((label ?? '').trim()));
      relations.push({
        fromTable,
        fromCol: labelText,
        toTable,
        toCol: labelText,
        nullable: fromCard.includes('o') || toCard.includes('o'),
        cardinality: { from: ER_CARDINALITY[fromCard], to: ER_CARDINALITY[toCard] },
        identifying: stroke === '--',
      });
      continue;
    }

    if (/^(direction|style|classDef|class)\s/.test(line)) {
      warn(i, `"${line.split(/\s/)[0]}" is not supported and was ignored`);
      continue;
    }

    // Table, alone or opening a block: `ORDER`, `ORDER {`, `o["Order"] {`
    const block = line.match(ER_BLOCK_RE);
    if (block) {
      const table = ensureTable(block[1]);
      if (block[2]) aliases.set(table.name, stripQuotes(block[2].trim()));
      const content = block[3]?.slice(1).trim();
      if (content === undefined) continue;
      if (!content) {
        body = { table, line: i };
        continue;
      }
      // One-line block: columns cannot be told apart reliably.
      if (content !== '}') warn(i, `Put each column of "${table.name}" on its own line`);
      if (!content.endsWith('}')) body = { table, line: i };
      continue;
    }
    warnUnknown(warn, i, line);
  }
  if (body) warn(body.line, `Table "${body.table.name}" is never closed with "}"`);

  // `o["Order"]`: show the alias, which is also what relations refer to.
  for (const [id, alias] of aliases) {
    if (tables.has(alias)) continue;
    tables.get(id)!.name = alias;
    for (const r of relations) {
      if (r.fromTable === id) r.fromTable = alias;
      if (r.toTable === id) r.toTable = alias;
    }
  }

  const schema: ParsedSchema = {
    tables: [...tables.values()],
    relations,
    inputFormat: 'unknown',
  };
  return { type: 'er', schema };
}

// ── Gantt parser ─────────────────────────────────────────────────────────
//   gantt
//     title A Gantt Diagram
//     dateFormat YYYY-MM-DD
//     section Section
//       Task A      :a1, 2026-01-01, 30d
//       Task B      :after a1, 20d
//       Done task   :done, des2, 2026-01-08, 5d
//       Active task :active, des3, after des2, 10d
//       Critical    :crit, des4, 2026-01-22, 2d
//       Milestone   :milestone, m1, 2026-02-01, 0d

const GANTT_TASK_LINE_RE = /^([^:]+?)\s*:\s*(.+)$/;

interface GanttIntermediate {
  id: string;
  label: string;
  status: GanttItemStatus;
  /** Either an ISO date or `after <id>`; resolved in pass 2. Without one the
   *  task starts when the previous task ends. */
  startSpec?: string;
  /** `<n>d`, `<n>h`, or an ISO date marking the end. */
  durationOrEnd: string;
  section?: string;
  line: number;
}

const STATUS_TOKENS: Record<string, GanttItemStatus> = {
  done: 'done',
  active: 'active',
  crit: 'crit',
  milestone: 'milestone',
};

export function parseGantt(source: string, warn: Warn = noWarn): GanttDiagramIR {
  const lines = source.split('\n').map((l) => l.trim());
  const ir: GanttDiagramIR = { type: 'gantt', tasks: [] };
  const intermediates: GanttIntermediate[] = [];
  let currentSection: string | undefined;
  let anonCounter = 0;

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^gantt\b/i.test(line)) continue;
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }
    const dateMatch = line.match(/^dateFormat\s+(.+)$/i);
    if (dateMatch) {
      ir.dateFormat = dateMatch[1].trim();
      if (!ir.dateFormat.startsWith('YYYY-MM-DD')) {
        warn(i, `dateFormat ${ir.dateFormat} is not supported; write dates as YYYY-MM-DD`);
      }
      continue;
    }
    const axisMatch = line.match(/^axisFormat\s+(.+)$/i);
    if (axisMatch) {
      ir.axisFormat = axisMatch[1].trim();
      continue;
    }
    const sectionMatch = line.match(/^section\s+(.+)$/i);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }
    // Skip directives we don't model
    const directive = line.match(/^(excludes|includes|todayMarker|click|tickInterval|weekday|weekend|topAxis|inclusiveEndDates)\b/i);
    if (directive) {
      warn(i, `"${directive[1]}" is not supported and was ignored`);
      continue;
    }

    const taskMatch = line.match(GANTT_TASK_LINE_RE);
    if (!taskMatch) {
      warnUnknown(warn, i, line);
      continue;
    }
    const label = taskMatch[1].trim();
    const parts = taskMatch[2].split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) continue;

    let status: GanttItemStatus = 'default';
    let id: string | undefined;
    let startSpec: string | undefined;
    let durationOrEnd: string | undefined;

    for (const part of parts) {
      const lower = part.toLowerCase();
      if (Object.hasOwn(STATUS_TOKENS, lower)) {
        status = STATUS_TOKENS[lower];
        continue;
      }
      if (id === undefined && /^[\w-]+$/.test(part) && !isDateLike(part) && !/^\d/.test(part)) {
        id = part;
        continue;
      }
      if (startSpec === undefined) {
        startSpec = part;
        continue;
      }
      if (durationOrEnd === undefined) {
        durationOrEnd = part;
        continue;
      }
    }
    // `Task :5d` / `Task :id, 5d` give only a duration.
    if (startSpec && !durationOrEnd && !isDateLike(startSpec) && !/^after\s/i.test(startSpec)) {
      durationOrEnd = startSpec;
      startSpec = undefined;
    }
    if (!durationOrEnd) {
      if (status !== 'milestone' || !startSpec) {
        warn(i, `Skipped task without a duration: ${quoteSource(line)}`);
        continue;
      }
      durationOrEnd = '0d';
    }
    intermediates.push({
      id: id ?? `__gantt_${anonCounter++}`,
      label,
      status,
      startSpec,
      durationOrEnd,
      section: currentSection,
      line: i,
    });
  }

  // Pass 2: resolve `after <id>` and durations into ISO start/end.
  const byId = new Map<string, GanttTask>();
  for (const it of intermediates) {
    const previous = ir.tasks[ir.tasks.length - 1];
    const start = it.startSpec
      ? resolveGanttDate(it.startSpec, byId)
      : previous
        ? new Date(previous.end)
        : null;
    if (!start) {
      warn(it.line, it.startSpec
        ? `Skipped task ${quoteSource(it.label)}: cannot resolve its start "${it.startSpec}"`
        : `Skipped task ${quoteSource(it.label)}: the first task needs a start date`);
      continue;
    }
    let end = resolveGanttDate(it.durationOrEnd, byId);
    if (!end) {
      end = applyGanttDuration(start, it.durationOrEnd);
    }
    if (!end) {
      warn(it.line, `Skipped task ${quoteSource(it.label)}: cannot read its duration "${it.durationOrEnd}"`);
      continue;
    }
    if (it.status === 'milestone') end = start;
    const task: GanttTask = {
      id: it.id,
      label: it.label,
      start: toIsoDay(start),
      end: toIsoDay(end),
      status: it.status,
      section: it.section,
    };
    ir.tasks.push(task);
    byId.set(it.id, task);
  }
  return ir;
}

function isDateLike(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}/.test(s);
}

function resolveGanttDate(spec: string, byId: Map<string, GanttTask>): Date | null {
  if (isDateLike(spec)) {
    const d = new Date(spec);
    return isNaN(d.getTime()) ? null : d;
  }
  const after = spec.match(/^after\s+(.+)$/i);
  if (after) {
    const refIds = after[1].split(/\s+/);
    let max: Date | null = null;
    for (const refId of refIds) {
      const ref = byId.get(refId);
      if (!ref) continue;
      const d = new Date(ref.end);
      if (!max || d.getTime() > max.getTime()) max = d;
    }
    return max;
  }
  return null;
}

function applyGanttDuration(start: Date, dur: string): Date | null {
  const m = dur.match(/^(\d+(?:\.\d+)?)\s*(ms|[smhdwMy])$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  // Months and years follow the calendar, the rest are fixed lengths.
  const result = new Date(start);
  if (m[2] === 'M') result.setMonth(result.getMonth() + n);
  else if (m[2] === 'y') result.setFullYear(result.getFullYear() + n);
  else result.setTime(result.getTime() + n * GANTT_UNIT_MS[m[2]]);
  return result;
}

// As in mermaid, `m` is minutes and `M` is months.
const GANTT_UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
};

function toIsoDay(d: Date): string {
  return d.toISOString();
}

// ── Timeline parser ──────────────────────────────────────────────────────
//   timeline
//     title History of Web
//     section Pre-2000
//       1989 : Tim Berners-Lee invents the Web
//       1993 : Mosaic browser
//     section 2000s
//       2003 : MySpace
//       2004 : Facebook : Gmail

export function parseTimeline(source: string, warn: Warn = noWarn): TimelineIR {
  const lines = source.split('\n');
  const ir: TimelineIR = { type: 'timeline', events: [] };
  let currentSection: string | undefined;
  let counter = 0;
  let lastPeriod: string | undefined;

  for (const [i, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    if (/^timeline\b/i.test(line)) continue;
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      ir.title = titleMatch[1].trim();
      continue;
    }
    const sectionMatch = line.match(/^section\s+(.+)$/i);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }
    // `period : event [: event2 : event3]`; a line starting with `:` adds
    // events to the previous period.
    const parts = line.split(/:(?=\s|$)/).map((p) => p.trim());
    const period = parts.shift() || lastPeriod;
    const texts = parts.filter(Boolean);
    if (!period || texts.length === 0) {
      warnUnknown(warn, i, line);
      continue;
    }
    lastPeriod = period;
    for (const text of texts) {
      ir.events.push({ id: `__tl_${counter++}`, period, text, section: currentSection });
    }
  }
  return ir;
}

// ── Mindmap parser ───────────────────────────────────────────────────────
//   mindmap
//   root((Mindmap))
//     Origins
//       Long history
//       Popularisation
//         British popular psychology author Tony Buzan
//     Research
//       On effectiveness<br/>and features
//       On Automatic creation
//
// Uses leading-whitespace indentation to determine parent/child links.

const MINDMAP_SHAPE_PATTERNS: { re: RegExp; shape: MindmapShape }[] = [
  { re: /^([\w-]*)\(\((.*)\)\)$/, shape: 'circle' }, // ((text))
  { re: /^([\w-]*)\)\)(.*)\(\($/, shape: 'bang' }, // ))text(( bang
  { re: /^([\w-]*)\)(.*)\($/, shape: 'cloud' }, // )text( cloud
  { re: /^([\w-]*)\{\{(.*)\}\}$/, shape: 'hexagon' }, // {{text}}
  { re: /^([\w-]*)\((.*)\)$/, shape: 'rounded' }, // (text)
  { re: /^([\w-]*)\[(.*)\]$/, shape: 'square' }, // [text]
];

interface RawMindmapLine {
  indent: number;
  raw: string;
  line: number;
}

export function parseMindmap(source: string, warn: Warn = noWarn): MindmapIR {
  const rawLines = source.split('\n');
  const stripped: RawMindmapLine[] = [];

  let inHeader = true;
  for (const [i, line] of rawLines.entries()) {
    if (line.trim().length === 0) continue;
    if (inHeader && /^\s*mindmap\b/i.test(line)) {
      inHeader = false;
      continue;
    }
    inHeader = false;
    if (line.trim().startsWith('%%')) continue;
    const indent = (line.match(/^\s*/)?.[0]?.length ?? 0);
    stripped.push({ indent, raw: line.trim(), line: i });
  }

  if (stripped.length === 0) {
    return {
      type: 'mindmap',
      root: { id: '__mm_empty', label: 'Mindmap', shape: 'default', children: [] },
    };
  }

  let counter = 0;
  const makeNode = (raw: string): MindmapNode => {
    let label = raw;
    let shape: MindmapShape = 'default';
    let icon: string | undefined;

    // Strip `::icon(...)` suffix (mermaid icon syntax)
    const iconMatch = label.match(/^(.*?)\s*::icon\(([^)]+)\)\s*$/);
    if (iconMatch) {
      label = iconMatch[1].trim();
      icon = iconMatch[2].trim();
    }

    for (const { re, shape: s } of MINDMAP_SHAPE_PATTERNS) {
      const m = label.match(re);
      if (m) {
        label = stripQuotes(m[2].trim()) || m[1].trim();
        shape = s;
        break;
      }
    }
    const node: MindmapNode = {
      id: `__mm_${counter++}`,
      label,
      shape,
      children: [],
    };
    if (icon) node.icon = icon;
    return node;
  };

  // Build tree using indent levels. Root = first line's indent.
  const rootEntry = stripped[0];
  const root = makeNode(rootEntry.raw);
  const stack: { indent: number; node: MindmapNode }[] = [{ indent: rootEntry.indent, node: root }];

  for (let i = 1; i < stripped.length; i++) {
    const { indent, raw, line } = stripped[i];
    // On a line of their own, these decorate the node above.
    const icon = raw.match(/^::icon\(([^)]+)\)$/);
    if (icon) {
      stack[stack.length - 1].node.icon = icon[1].trim();
      continue;
    }
    if (raw.startsWith(':::')) {
      warn(line, `Class ${quoteSource(raw)} is not supported and was ignored`);
      continue;
    }
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length === 0) warn(line, `A mindmap has one root; ${quoteSource(raw)} was placed under it`);
    const parent = stack.length > 0 ? stack[stack.length - 1].node : root;
    const node = makeNode(raw);
    parent.children.push(node);
    stack.push({ indent, node });
  }

  return { type: 'mindmap', root };
}

// ── Architecture-beta parser ─────────────────────────────────────────────
//   architecture-beta
//     group api(cloud)[API]
//     service db(database)[Postgres] in api
//     service web(server)[Web]
//     db:L --> R:web

const ARCH_DECL_RE =
  /^(group|service)\s+([\w-]+)\s*(?:\(([^)]+)\))?\s*(?:\[([^\]]+)\])?\s*(?:in\s+([\w-]+))?\s*$/i;
// `db:L -- R:web`, `db{group}:B --> T:web`, `db:R -[label]- L:web`
const ARCH_EDGE_RE =
  /^([\w-]+?)(?:\{group\})?(?::([LRTB]))?\s*(<?-(?:\[([^\]]*)\])?->?|<-|->)\s*(?:([LRTB]):)?([\w-]+)(?:\{group\})?(?:\s*\[([^\]]+)\])?$/i;

export function parseArchitecture(source: string, warn: Warn = noWarn): ArchitectureIR {
  const lines = source.split('\n').map((l) => l.trim());
  const nodes: ArchitectureNode[] = [];
  const edges: ArchitectureEdge[] = [];
  const edgeLines = new Map<ArchitectureEdge, number>();

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^architecture(-beta)?\b/i.test(line)) continue;
    if (/^title\b/i.test(line)) continue;

    const decl = line.match(ARCH_DECL_RE);
    if (decl) {
      const [, kind, id, icon, label, parent] = decl;
      nodes.push({
        id,
        kind: kind.toLowerCase() === 'group' ? 'group' : 'service',
        label: stripQuotes(label?.trim() ?? '') || id,
        icon: icon?.trim() || undefined,
        parent: parent?.trim() || undefined,
      });
      continue;
    }
    const edge = line.match(ARCH_EDGE_RE);
    if (edge) {
      const [, source, sourceSide, link, inlineLabel, targetSide, target, label] = edge;
      const parsed: ArchitectureEdge = {
        source,
        target,
        sourceSide: (sourceSide?.toUpperCase() as ArchSide | undefined) ?? undefined,
        targetSide: (targetSide?.toUpperCase() as ArchSide | undefined) ?? undefined,
        label: (inlineLabel ?? label)?.trim() || undefined,
        arrow: link.startsWith('<') ? (link.endsWith('>') ? 'both' : 'source') : link.endsWith('>') ? 'target' : 'none',
      };
      edges.push(parsed);
      edgeLines.set(parsed, i);
    } else warnUnknown(warn, i, line);
  }
  const known = new Set(nodes.map((n) => n.id));
  for (const e of edges) {
    for (const id of [e.source, e.target]) {
      if (!known.has(id)) warn(edgeLines.get(e)!, `Edge not drawn: "${id}" is not declared as a service or group`);
    }
  }
  return { type: 'architecture', nodes, edges };
}

// ── C4 parser ────────────────────────────────────────────────────────────
//   C4Context  /  C4Container  /  C4Component  /  C4Deployment
//     title System Context Diagram
//     Person(user, "User", "End user")
//     System(app, "App", "Main app")
//     System_Ext(ext, "External", "3rd party")
//     Rel(user, app, "Uses", "HTTPS")
//     System_Boundary(b1, "Org") { ... }

const C4_VARIANT_RE = /^C4(Context|Container|Component|Deployment)\b/i;
const C4_CALL_RE = /^([A-Za-z]\w*)\s*\((.*)\)\s*(\{?)\s*$/;
const C4_REL_NAMES = /^(?:Bi)?Rel(?:_(?:Back|Up|Down|Left|Right|U|D|L|R|Neighbor|Back_Neighbor))?$/i;

/** Split call arguments on commas outside quotes. `$tags="x"` style named
 *  arguments are dropped, quotes removed. */
function c4Args(text: string): string[] {
  return (text.match(/(?:"[^"]*"|[^,"])+/g) ?? [])
    .map((a) => a.trim())
    .filter((a) => !a.startsWith('$'))
    .map(stripQuotes);
}

const C4_KIND_MAP: Record<string, C4ElementKind> = {
  Person: 'person',
  Person_Ext: 'person-external',
  System: 'system',
  System_Ext: 'system-external',
  SystemDb: 'system-db',
  SystemDb_Ext: 'system-db',
  SystemQueue: 'system-queue',
  SystemQueue_Ext: 'system-queue',
  Container: 'container',
  Container_Ext: 'container-external',
  ContainerDb: 'container-db',
  ContainerDb_Ext: 'container-db',
  ContainerQueue: 'container-queue',
  Component: 'component',
  Component_Ext: 'component-external',
  ComponentDb: 'component-db',
  ComponentQueue: 'component-queue',
  Boundary: 'boundary',
  System_Boundary: 'system-boundary',
  Container_Boundary: 'container-boundary',
  Enterprise_Boundary: 'enterprise-boundary',
  Node: 'node',
  Deployment_Node: 'node',
  Node_L: 'node',
  Node_R: 'node',
  ContainerQueue_Ext: 'container-queue',
  ComponentDb_Ext: 'component-db',
  ComponentQueue_Ext: 'component-queue',
};

export function parseC4(source: string, warn: Warn = noWarn): C4IR {
  const lines = source.split('\n').map((l) => l.trim());
  const elements: C4Element[] = [];
  const relations: C4IR['relations'] = [];
  let variant: C4Variant = 'context';
  let title: string | undefined;
  const boundaryStack: string[] = [];

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    const v = line.match(C4_VARIANT_RE);
    if (v) {
      const t = v[1].toLowerCase();
      variant = (t === 'context' ? 'context'
        : t === 'container' ? 'container'
        : t === 'component' ? 'component'
        : 'deployment');
      continue;
    }
    const titleMatch = line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim();
      continue;
    }

    // Boundary close
    if (line === '}') {
      boundaryStack.pop();
      continue;
    }

    const call = line.match(C4_CALL_RE);
    if (!call) {
      warnUnknown(warn, i, line);
      continue;
    }
    const [, name, argText, brace] = call;
    const [id, ...args] = c4Args(argText);

    if (C4_REL_NAMES.test(name)) {
      const [target, label, technology] = args;
      const back = /^Rel_Back/i.test(name);
      relations.push({ source: back ? target : id, target: back ? id : target, label, technology });
      continue;
    }

    const kind = own(C4_KIND_MAP, name);
    if (!kind) {
      if (/^Update/.test(name)) warn(i, `"${name}" is not supported and was ignored`);
      else warnUnknown(warn, i, line);
      if (brace) boundaryStack.push(boundaryStack[boundaryStack.length - 1] ?? '');
      continue;
    }
    // Containers and components carry a technology before the description;
    // people and systems do not. Boundaries only have a label.
    const isBoundary = kind.endsWith('boundary') || kind === 'node';
    const hasTechnology = /^(?:container|component)/.test(kind) && !isBoundary;
    elements.push({
      id,
      kind,
      label: (args[0] ?? id).trim(),
      technology: (hasTechnology && args[1]?.trim()) || undefined,
      description: (isBoundary || hasTechnology ? args[2] : args[1])?.trim() || undefined,
      parent: boundaryStack[boundaryStack.length - 1] || undefined,
    });
    if (brace) boundaryStack.push(id);
  }
  return { type: 'c4', variant, title, elements, relations };
}

// ── GitGraph parser ──────────────────────────────────────────────────────
//   gitGraph
//     commit
//     branch develop
//     checkout develop
//     commit id: "fix"
//     commit tag: "v1.0"
//     checkout main
//     merge develop

export function parseGitGraph(source: string, warn: Warn = noWarn): GitGraphIR {
  const lines = source.split('\n').map((l) => l.trim());
  const ops: GitGraphOp[] = [];
  let title: string | undefined;

  for (const [i, line] of lines.entries()) {
    if (!line || line.startsWith('%%')) continue;
    if (/^gitgraph\b/i.test(line) || /^---/.test(line)) continue;
    const titleMatch = line.match(/^title:\s*(.+)$/i) || line.match(/^title\s+(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim();
      continue;
    }

    // commit [id: "x"] [tag: "y"] [type: HIGHLIGHT|REVERSE|NORMAL]
    const commit = line.match(/^commit\b(.*)$/i);
    if (commit) {
      const rest = commit[1];
      const idMatch = rest.match(/id:\s*"([^"]+)"/);
      const tagMatch = rest.match(/tag:\s*"([^"]+)"/);
      const typeMatch = rest.match(/type:\s*(HIGHLIGHT|REVERSE|NORMAL)/);
      ops.push({
        kind: 'commit',
        id: idMatch?.[1],
        tag: tagMatch?.[1],
        type: typeMatch ? (typeMatch[1] as 'NORMAL' | 'REVERSE' | 'HIGHLIGHT') : 'NORMAL',
      });
      continue;
    }
    const branch = line.match(/^branch\s+"?([\w./-]+)/i);
    if (branch) {
      ops.push({ kind: 'branch', name: branch[1] });
      continue;
    }
    const checkout = line.match(/^(?:checkout|switch)\s+"?([\w./-]+)/i);
    if (checkout) {
      ops.push({ kind: 'checkout', name: checkout[1] });
      continue;
    }
    const merge = line.match(/^merge\s+"?([\w./-]+)"?(?:.*?\btag:\s*"([^"]+)")?/i);
    if (merge) {
      ops.push({ kind: 'merge', from: merge[1], tag: merge[2] });
      continue;
    }
    const cherry = line.match(/^cherry-pick\b.*?\bid:\s*"([^"]+)"/i);
    if (cherry) {
      ops.push({ kind: 'cherry-pick', commitId: cherry[1] });
    } else warnUnknown(warn, i, line);
  }
  return { type: 'gitgraph', title, ops };
}
