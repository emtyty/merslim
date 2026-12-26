// Mermaid flowchart syntax → FlowchartIR.
//
// The source is split into statements, and each statement is read left to
// right with a cursor: node group, link, node group, link, ... That is what
// makes chains (`A --> B --> C`), `&` groups and brackets inside labels work.
// Anything that cannot be read is reported through `warn`, never dropped
// silently.

import { decodeEntities, noWarn, quoteSource, stripQuotes, own, warnUnknown, type Warn } from './parserShared';
import type {
  EdgeArrow,
  EdgeIR,
  EdgeKind,
  FlowDirection,
  FlowchartIR,
  NodeIR,
  NodeKind,
  NodeShape,
  StyleIR,
  SubgraphIR,
} from './types';

// ── Statements ───────────────────────────────────────────────────────────

interface Statement {
  text: string;
  /** 0-based source line the statement starts on. */
  line: number;
}

/** Split on newlines and `;`, except inside quotes and brackets. A quoted
 *  label may span lines. Drops `%%` comments. */
function splitStatements(source: string): Statement[] {
  const out: Statement[] = [];
  const src = source.replace(/\r\n?/g, '\n');
  let line = 0;
  let startLine = 0;
  let text = '';
  let depth = 0;
  let inPipes = false;
  let started = false;

  const flush = () => {
    if (text.trim()) out.push({ text: text.trim(), line: startLine });
    text = '';
    depth = 0;
    inPipes = false;
    started = false;
  };

  // Next quote after each position is looked up once, so unbalanced quotes
  // cannot make this quadratic.
  let nextQuote = -2;
  const findQuote = (from: number) => {
    if (nextQuote !== -1 && nextQuote < from) nextQuote = src.indexOf('"', from);
    return nextQuote;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (!started && !/\s/.test(ch)) {
      started = true;
      startLine = line;
    }
    if (ch === '\n') {
      flush();
      line++;
    } else if (ch === ';' && depth === 0 && !inPipes) {
      flush();
    } else if (ch === '%' && src[i + 1] === '%' && depth === 0 && !inPipes) {
      const eol = src.indexOf('\n', i);
      i = (eol === -1 ? src.length : eol) - 1;
    } else if (ch === '"') {
      const close = findQuote(i + 1);
      const eol = src.indexOf('\n', i);
      const sameLine = close !== -1 && (eol === -1 || close < eol);
      // Across lines only when the quote clearly opens and closes a label.
      const multiLine =
        close !== -1 && /[[({|>/\\]\s*$/.test(text.slice(-20)) && /[\])}|/\\]/.test(src[close + 1] ?? '');
      if (sameLine || multiLine) {
        const quoted = src.slice(i, close + 1);
        const breaks = quoted.split('\n').length - 1;
        text += breaks ? quoted.replace(/\s*\n\s*/g, '<br/>') : quoted;
        line += breaks;
        i = close;
      } else {
        text += ch;
      }
    } else {
      if (ch === '[' || ch === '(' || ch === '{') depth++;
      else if (ch === ']' || ch === ')' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === '|') inPipes = !inPipes;
      text += ch;
    }
  }
  flush();
  return out;
}

// ── Cursor ───────────────────────────────────────────────────────────────

class Cursor {
  pos = 0;
  constructor(readonly text: string) {}
  get done(): boolean {
    return this.pos >= this.text.length;
  }
  get rest(): string {
    return this.text.slice(this.pos);
  }
  skipSpace(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
  }
  /** Consume a sticky regex at the current position. */
  take(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.pos;
    const m = re.exec(this.text);
    if (m) this.pos = re.lastIndex;
    return m;
  }
  takeText(text: string): boolean {
    if (!this.text.startsWith(text, this.pos)) return false;
    this.pos += text.length;
    return true;
  }
}

// ── Nodes ────────────────────────────────────────────────────────────────

interface NodeDecl {
  id: string;
  /** Undefined for a bare reference. */
  label?: string;
  kind: NodeKind;
  shape?: NodeShape;
  icon?: string;
  classes: string[];
}

// `-`, `.` and `/` only join id characters, so `A-->B` and `A-.->B` end at A.
const ID_RE = /[\p{L}\p{N}\p{M}_]+(?:[-./][\p{L}\p{N}\p{M}_]+)*/uy;

interface ShapeSyntax {
  open: string;
  closers: { close: string; kind: NodeKind; shape?: NodeShape }[];
}

// Longest opener first. If the closer does not match, the next one is tried,
// so `A[/api/users]` still reads as a rectangle.
const SHAPES: ShapeSyntax[] = [
  { open: '(((', closers: [{ close: ')))', kind: 'user', shape: 'double-circle' }] },
  { open: '((', closers: [{ close: '))', kind: 'user' }] },
  { open: '([', closers: [{ close: '])', kind: 'service', shape: 'stadium' }] },
  { open: '[(', closers: [{ close: ')]', kind: 'database' }] },
  { open: '[[', closers: [{ close: ']]', kind: 'queue' }] },
  {
    open: '[/',
    closers: [
      { close: '/]', kind: 'process', shape: 'parallelogram' },
      { close: '\\]', kind: 'process', shape: 'trapezoid' },
    ],
  },
  {
    open: '[\\',
    closers: [
      { close: '\\]', kind: 'process', shape: 'parallelogram-alt' },
      { close: '/]', kind: 'process', shape: 'trapezoid-alt' },
    ],
  },
  { open: '{{', closers: [{ close: '}}', kind: 'process', shape: 'hexagon' }] },
  { open: '{', closers: [{ close: '}', kind: 'decision' }] },
  { open: '(', closers: [{ close: ')', kind: 'service' }] },
  { open: '[', closers: [{ close: ']', kind: 'process' }] },
  { open: '>', closers: [{ close: ']', kind: 'plain', shape: 'flag' }] },
];

// `A@{ shape: cyl }` names, mapped to the closest outline we draw.
const NAMED_SHAPES: Record<string, { kind: NodeKind; shape?: NodeShape }> = {};
const named = (names: string, kind: NodeKind, shape?: NodeShape) => {
  for (const n of names.split(' ')) NAMED_SHAPES[n] = { kind, shape };
};
named('rect rectangle proc process', 'process');
named('rounded event', 'service');
named('stadium pill terminal', 'service', 'stadium');
named('cyl cylinder database db h-cyl das horizontal-cylinder lin-cyl disk', 'database');
named('subproc subprocess subroutine framed-rectangle fr-rect', 'queue');
named('diam diamond decision question', 'decision');
named('hex hexagon prepare', 'process', 'hexagon');
named('lean-r lean-right in-out', 'process', 'parallelogram');
named('lean-l lean-left out-in', 'process', 'parallelogram-alt');
named('trap-b trapezoid trapezoid-bottom priority', 'process', 'trapezoid');
named('trap-t inv-trapezoid trapezoid-top manual', 'process', 'trapezoid-alt');
named('circle circ', 'user');
named('dbl-circ double-circle', 'user', 'double-circle');
named('odd', 'plain', 'flag');

function cleanLabel(raw: string): string {
  let label = stripQuotes(raw.trim());
  // "`markdown`" strings
  if (label.length > 1 && label.startsWith('`') && label.endsWith('`')) {
    label = label.slice(1, -1).replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1');
  }
  label = label
    .replace(/<\/?(?:b|i|u|em|strong|small|code|span|center)(?:\s[^<>]*)?>/gi, '')
    .replace(/\bfa[bsrl]?:fa-[\w-]+\s*/g, '')
    .replace(/\\n/g, '<br/>');
  return decodeEntities(label).trim();
}

const OPEN_FOR: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** Read a label up to one of the closers, starting right after the opener. */
function readLabel(text: string, from: number, syntax: ShapeSyntax): { end: number; label: string; closer: ShapeSyntax['closers'][number] } | null {
  let start = from;
  while (start < text.length && /\s/.test(text[start])) start++;

  if (text[start] === '"') {
    const quote = text.indexOf('"', start + 1);
    if (quote !== -1) {
      let after = quote + 1;
      while (after < text.length && /\s/.test(text[after])) after++;
      const closer = syntax.closers.find((c) => text.startsWith(c.close, after));
      if (closer) return { end: after + closer.close.length, label: text.slice(start, quote + 1), closer };
    }
  }

  // Unquoted: brackets of the closer's own type must balance.
  const depth: Record<string, number> = {};
  const tracked = new Set([...syntax.closers.map((c) => c.close).join('')].filter((c) => c in OPEN_FOR));
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    const open = OPEN_FOR[ch];
    if (!(open && depth[open] > 0)) {
      const closer = syntax.closers.find((c) => text.startsWith(c.close, i));
      if (closer) return { end: i + closer.close.length, label: text.slice(from, i), closer };
    }
    if (open && tracked.has(ch)) {
      if (!depth[open]) return null;
      depth[open]--;
    } else if ((ch === '(' && tracked.has(')')) || (ch === '[' && tracked.has(']')) || (ch === '{' && tracked.has('}'))) {
      depth[ch] = (depth[ch] ?? 0) + 1;
    }
  }
  return null;
}

function parseNode(c: Cursor, warn: (message: string) => void): NodeDecl | null {
  c.skipSpace();
  const id = c.take(ID_RE)?.[0];
  if (!id) return null;
  const decl: NodeDecl = { id, kind: 'plain', classes: [] };

  if (c.takeText('@{')) {
    const close = c.text.indexOf('}', c.pos);
    const body = c.text.slice(c.pos, close === -1 ? undefined : close);
    c.pos = close === -1 ? c.text.length : close + 1;
    for (const m of body.matchAll(/([\w-]+)\s*:\s*("[^"]*"|'[^']*'|[^,"']+)/g)) {
      const value = stripQuotes(m[2].trim());
      if (m[1] === 'label') decl.label = cleanLabel(value);
      else if (m[1] === 'icon') decl.icon = value;
      else if (m[1] === 'shape') {
        const known = own(NAMED_SHAPES, value);
        decl.kind = known?.kind ?? 'process';
        decl.shape = known?.shape;
        if (!known) warn(`Shape "${value}" is not supported, drawn as a rectangle`);
      }
    }
  } else {
    // `A [text]` is accepted like `A[text]`
    const gap = c.pos;
    c.skipSpace();
    let matched = false;
    for (const syntax of SHAPES) {
      if (!c.text.startsWith(syntax.open, c.pos)) continue;
      const found = readLabel(c.text, c.pos + syntax.open.length, syntax);
      if (!found) continue;
      decl.label = cleanLabel(found.label) || id;
      decl.kind = found.closer.kind;
      decl.shape = found.closer.shape;
      c.pos = found.end;
      matched = true;
      break;
    }
    if (!matched) c.pos = gap;
  }

  while (c.takeText(':::')) {
    c.skipSpace();
    const icon = c.take(/icon\s*=\s*([\w:-]+)/y);
    if (icon) decl.icon = icon[1];
    else {
      const names = c.take(/[\w-]+(?:,[\w-]+)*/y);
      if (names) decl.classes.push(...names[0].split(','));
    }
  }
  return decl;
}

// ── Links ────────────────────────────────────────────────────────────────

interface Link {
  /** The `e1` of `A e1@--> B`. */
  id?: string;
  kind: EdgeKind;
  label?: string;
  source?: EdgeArrow;
  target: EdgeArrow;
  minLength: number;
}

const HEADS: Record<string, EdgeArrow> = { '>': 'arrow', x: 'cross', o: 'circle' };

function run(text: string, from: number, ch: string): number {
  let i = from;
  while (text[i] === ch) i++;
  return i - from;
}

/** Arrow head at `i`. `x` and `o` only count when no word follows, so
 *  `A---oB` links to a node called `oB`. */
function headAt(text: string, i: number): EdgeArrow | null {
  const head = HEADS[text[i]];
  if (!head) return null;
  if (head !== 'arrow' && !/^(?:[\s|]|$)/.test(text.slice(i + 1, i + 2))) return null;
  return head;
}

/** A finished link (`-->`, `---`, `-.->`, `==x`) starting at `i`. */
function closedLink(text: string, i: number): { end: number; kind: EdgeKind; target: EdgeArrow; minLength: number } | null {
  const ch = text[i];
  if (ch === '-' || ch === '=') {
    const kind: EdgeKind = ch === '-' ? 'solid' : 'thick';
    const n = run(text, i, ch);
    if (n >= 2) {
      const head = headAt(text, i + n);
      if (head) return { end: i + n + 1, kind, target: head, minLength: n - 1 };
      if (n >= 3) return { end: i + n, kind, target: 'none', minLength: n - 2 };
    }
  }
  if (ch === '-' && text[i + 1] === '.') {
    const dots = run(text, i + 1, '.');
    const dashes = run(text, i + 1 + dots, '-');
    if (dashes > 0) {
      const end = i + 1 + dots + dashes;
      const head = headAt(text, end);
      return { end: head ? end + 1 : end, kind: 'dashed', target: head ?? 'none', minLength: dots };
    }
  }
  return null;
}

/** Find the end of `-- text -->`, `== text ==>` or `-. text .->`. */
function findLinkEnd(text: string, from: number, kind: EdgeKind): { start: number; end: number; target: EdgeArrow; minLength: number } | null {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] === '"') {
    const quote = text.indexOf('"', i + 1);
    if (quote !== -1) i = quote + 1;
  }
  const ch = kind === 'thick' ? '=' : '-';
  while (i < text.length) {
    if (kind === 'dashed') {
      const dots = run(text, i, '.');
      if (!dots) {
        i++;
        continue;
      }
      const dashes = run(text, i + dots, '-');
      if (dashes) {
        const end = i + dots + dashes;
        const head = headAt(text, end);
        return { start: i, end: head ? end + 1 : end, target: head ?? 'none', minLength: dots };
      }
      i += dots;
      continue;
    }
    const n = run(text, i, ch);
    if (!n) {
      i++;
      continue;
    }
    const head = headAt(text, i + n);
    // A single dash is only accepted as `->`: `re-order` is plain text.
    if (head === 'arrow' || (head && n >= 2)) return { start: i, end: i + n + 1, target: head, minLength: Math.max(1, n - 1) };
    if (n >= 3) return { start: i, end: i + n, target: 'none', minLength: n - 2 };
    i += n;
  }
  return null;
}

function parseLink(c: Cursor): Link | null {
  const start = c.pos;
  c.skipSpace();
  const id = c.take(/([\w-]+)@(?=[<xo]?(?:--|==|-\.))/y)?.[1];
  const link = parseLinkBody(c);
  if (!link) c.pos = start;
  else if (id) link.id = id;
  return link;
}

function parseLinkBody(c: Cursor): Link | null {
  const text = c.text;

  const invisible = run(text, c.pos, '~');
  if (invisible >= 3) {
    c.pos += invisible;
    return { kind: 'invisible', target: 'none', minLength: invisible - 2 };
  }

  let source: EdgeArrow | undefined;
  const tail = c.take(/[<xo](?=--|==|-\.)/y);
  if (tail) source = tail[0] === '<' ? 'arrow' : HEADS[tail[0]];

  const closed = closedLink(text, c.pos);
  if (closed) {
    c.pos = closed.end;
    const link: Link = { kind: closed.kind, source, target: closed.target, minLength: closed.minLength };
    const pipe = c.take(/\s*\|\s*("[^"]*"|[^|]*)\|/y);
    if (pipe) link.label = cleanLabel(pipe[1]) || undefined;
    return link;
  }

  const opener = c.take(/--|==|-\./y);
  if (!opener) return null;
  const kind: EdgeKind = opener[0] === '--' ? 'solid' : opener[0] === '==' ? 'thick' : 'dashed';
  const end = findLinkEnd(text, c.pos, kind);
  if (end) {
    const label = cleanLabel(text.slice(c.pos, end.start));
    c.pos = end.end;
    return { kind, source, target: end.target, minLength: end.minLength, label: label || undefined };
  }
  // `A -- B`: not valid mermaid, but the intent is clear.
  if (kind !== 'dashed') return { kind, source, target: 'none', minLength: 1 };
  return null;
}

// ── Styles ───────────────────────────────────────────────────────────────

const STYLE_PROPS: Record<string, keyof StyleIR> = {
  fill: 'fill',
  background: 'fill',
  stroke: 'stroke',
  color: 'color',
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
};

/** Parse `fill:#f9f,stroke:#333`. Only plain colors and numbers get through,
 *  since the values end up in SVG attributes. */
function parseStyle(text: string): StyleIR {
  const style: StyleIR = {};
  for (const part of text.split(/,(?![^(]*\))/)) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = own(STYLE_PROPS, part.slice(0, colon).trim().toLowerCase());
    const value = part.slice(colon + 1).replace(/!important/i, '').trim();
    if (prop && /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d\s.,%/]+\)|[\d.\s]+(?:px)?)$/i.test(value)) style[prop] = value;
  }
  return style;
}

// ── Subgraphs ────────────────────────────────────────────────────────────

/** Parse what follows `subgraph`: `id [Title]`, `id["Title"]`, `"Title"` or a
 *  plain title. Without a separate id, the title doubles as the id. */
function parseSubgraphHeader(text: string): { id: string; label: string } {
  // Plain string operations: a regex here backtracks badly on long whitespace.
  const open = text.indexOf('[');
  if (open > 0 && text.endsWith(']')) {
    const id = text.slice(0, open).trim();
    const label = cleanLabel(text.slice(open + 1, -1));
    if (id && label && !/["\]]/.test(id)) return { id, label };
  }
  const title = cleanLabel(text);
  return { id: title, label: title };
}

// ── Parser ───────────────────────────────────────────────────────────────

const HEADER_RE = /^(?:flowchart|graph)(?:-elk)?(?![\w-])\s*(?:(TB|TD|BT|LR|RL)\b|([<>^v])(?=\s|$))?/i;
const DIRECTIONS: Record<string, FlowDirection> = {
  TB: 'TB', TD: 'TB', BT: 'BT', LR: 'LR', RL: 'RL', '>': 'LR', '<': 'RL', '^': 'BT', V: 'TB',
};

/** A leading keyword, unless it is used as a node id (`style --> B`). */
function keyword(text: string): string | null {
  const m = text.match(/^(subgraph|end|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)(?=[\s:{]|$)/);
  if (!m) return null;
  const rest = text.slice(m[0].length).trimStart();
  return /^(?:<?--|<?==|<?-\.|~~~|&)/.test(rest) ? null : m[1];
}

export function parseFlowchart(source: string, warn: Warn = noWarn): FlowchartIR {
  let direction: FlowDirection = 'TB';
  const nodes = new Map<string, NodeIR>();
  const edges: EdgeIR[] = [];
  const subgraphs: SubgraphIR[] = [];
  const subgraphStack: { sg: SubgraphIR; line: number }[] = [];
  const subgraphById = new Map<string, SubgraphIR>();
  // Nodes declared with their own label, as opposed to a bare id reference.
  const labelled = new Set<string>();
  const classDefs = new Map<string, StyleIR>();
  const classesOf = new Map<string, string[]>();
  const styleOf = new Map<string, StyleIR>();
  const edgeIds = new Set<string>();
  const declaredAt = new Map<SubgraphIR, number>();

  const addClasses = (id: string, names: string[]) => {
    if (names.length) classesOf.set(id, [...(classesOf.get(id) ?? []), ...names]);
  };

  const ensureNode = (decl: NodeDecl): void => {
    const current = subgraphStack[subgraphStack.length - 1]?.sg;
    if (decl.label !== undefined && decl.label !== decl.id) labelled.add(decl.id);
    addClasses(decl.id, decl.classes);
    let node = nodes.get(decl.id);
    if (node) {
      // `A --> B` first and `subgraph X / A / end` later still puts A in X.
      // The innermost subgraph wins; a node never moves between siblings.
      if (current && (!node.subgraph || subgraphStack.some(({ sg }) => sg.id === node!.subgraph))) {
        node.subgraph = current.id;
      }
    } else {
      node = { id: decl.id, label: decl.id, kind: 'plain' };
      if (current) node.subgraph = current.id;
      nodes.set(decl.id, node);
    }
    // A later declaration with more detail wins over a bare reference.
    if (decl.label !== undefined) node.label = decl.label;
    if (decl.kind !== 'plain' || decl.shape) {
      node.kind = decl.kind;
      if (decl.shape) node.shape = decl.shape;
      else delete node.shape;
    }
    if (decl.icon) {
      node.icon = decl.icon;
      node.kind = 'icon';
    }
  };

  const statements = splitStatements(source);
  const header = statements[0]?.text.replace(/^\ufeff/, '').match(HEADER_RE);
  if (header) {
    const dir = header[1] ?? header[2];
    if (dir) direction = DIRECTIONS[dir.toUpperCase()];
    const rest = statements[0].text.replace(/^\ufeff/, '').slice(header[0].length).trim();
    if (rest) statements[0].text = rest;
    else statements.shift();
  }

  for (const { text, line } of statements) {
    const word = keyword(text) ?? (/^(?:subgraph|end)$/i.test(text) ? text.toLowerCase() : null);
    const args = word ? text.slice(word.length).trim() : '';

    if (word === 'subgraph') {
      const { id: baseId, label } = parseSubgraphHeader(args);
      // Two layers may share a title; keep them as separate subgraphs.
      let id = baseId || 'subgraph';
      for (let n = 2; subgraphById.has(id); n++) id = `${baseId || 'subgraph'}#${n}`;
      const sg: SubgraphIR = { id, label };
      declaredAt.set(sg, line);
      subgraphById.set(id, sg);
      const parent = subgraphStack[subgraphStack.length - 1]?.sg;
      if (parent) (parent.subgraphs ??= []).push(sg);
      else subgraphs.push(sg);
      subgraphStack.push({ sg, line });
      continue;
    }
    if (word === 'end' && !args) {
      if (!subgraphStack.pop()) warn(line, 'Ignored "end" without an open subgraph');
      continue;
    }
    if (word === 'direction') {
      const dir = DIRECTIONS[args.toUpperCase()];
      if (!dir) warnUnknown(warn, line, text);
      else if (subgraphStack.length === 0) direction = dir;
      else if (dir !== direction) warn(line, `"direction ${args}" inside a subgraph is ignored; the whole chart uses ${direction}`);
      continue;
    }
    if (word === 'classDef') {
      const m = args.match(/^([\w,-]+)\s+(.+)$/);
      if (m) for (const name of m[1].split(',')) classDefs.set(name, { ...classDefs.get(name), ...parseStyle(m[2]) });
      else warnUnknown(warn, line, text);
      continue;
    }
    if (word === 'class') {
      const names = args.split(/[\s,]+/);
      const className = names.pop();
      if (className && names.length) for (const id of names) addClasses(id, [className]);
      else warnUnknown(warn, line, text);
      continue;
    }
    if (word === 'style') {
      const m = args.match(/^(\S+)\s+(.+)$/);
      if (m) for (const id of m[1].split(',')) styleOf.set(id, { ...styleOf.get(id), ...parseStyle(m[2]) });
      else warnUnknown(warn, line, text);
      continue;
    }
    if (word === 'linkStyle' || word === 'click') {
      warn(line, `"${word}" is not supported and was ignored`);
      continue;
    }
    if (word === 'accTitle' || word === 'accDescr') continue;

    // `e1@{ animate: true }` configures an edge; it does not declare a node.
    const edgeId = text.match(/^([\w-]+)@\{/)?.[1];
    if (edgeId && edgeIds.has(edgeId)) {
      warn(line, `Settings of edge "${edgeId}" are not supported and were ignored`);
      continue;
    }

    // node (& node)* (link node (& node)*)*
    const c = new Cursor(text);
    const warnHere = (message: string) => warn(line, message);
    const readGroup = (): NodeDecl[] | null => {
      const group: NodeDecl[] = [];
      do {
        const node = parseNode(c, warnHere);
        if (!node) return group.length ? group : null;
        group.push(node);
        c.skipSpace();
      } while (c.takeText('&'));
      return group;
    };

    let from = readGroup();
    if (!from) {
      warnUnknown(warn, line, text);
      continue;
    }
    // `this is not a node`: reject before it leaves a stray node behind.
    if (!c.done && !parseLink(new Cursor(c.rest))) {
      warnUnknown(warn, line, text);
      continue;
    }
    from.forEach(ensureNode);
    while (!c.done) {
      const at = c.pos;
      const link = parseLink(c);
      const to = link && readGroup();
      if (!link || !to) {
        warn(line, `Could not read the rest of this line: ${quoteSource(text.slice(at))}`);
        break;
      }
      to.forEach(ensureNode);
      if (link.id) edgeIds.add(link.id);
      for (const f of from) {
        for (const t of to) {
          const e: EdgeIR = { source: f.id, target: t.id, kind: link.kind };
          if (link.label) e.label = link.label;
          if (link.source || link.target !== 'arrow') {
            e.arrow = { target: link.target };
            if (link.source) e.arrow.source = link.source;
          }
          if (link.minLength > 1) e.minLength = Math.min(link.minLength, 10);
          edges.push(e);
        }
      }
      from = to;
      c.skipSpace();
    }
  }

  for (const { sg, line } of subgraphStack) warn(line, `Subgraph ${quoteSource(sg.label)} is never closed with "end"`);

  // Nested subgraphs come after their parent, so walk backwards.
  const filled = new Set([...nodes.values()].filter((n) => !subgraphById.has(n.id) || labelled.has(n.id)).map((n) => n.subgraph));
  for (const sg of [...subgraphById.values()].reverse()) {
    if (sg.subgraphs?.some((child) => filled.has(child.id))) filled.add(sg.id);
    if (!filled.has(sg.id)) warn(declaredAt.get(sg)!, `Subgraph ${quoteSource(sg.label)} is empty and is not drawn, nor are edges to it`);
  }

  // Styles: classDef default, then classes in order, then `style`.
  const applyStyle = (target: { id: string; style?: StyleIR }, isNode: boolean) => {
    const style: StyleIR = { ...(isNode ? classDefs.get('default') : undefined) };
    for (const name of classesOf.get(target.id) ?? []) Object.assign(style, classDefs.get(name));
    Object.assign(style, styleOf.get(target.id));
    if (Object.keys(style).length) target.style = style;
  };
  for (const node of nodes.values()) applyStyle(node, true);
  for (const sg of subgraphById.values()) applyStyle(sg, false);

  // When a flowchart references a subgraph name as an edge endpoint
  // (`A --> SettlementLayer` where SettlementLayer is also `subgraph
  // SettlementLayer [...]`), the loop above will have created a node with
  // the cluster's id. Drop those duplicates — the edge still carries the
  // id, and the layout pass redirects it to a representative child.
  // A node with a label of its own is a real node that happens to share the
  // name (`subgraph API` holding `API[Gateway]`): rename the subgraph instead.
  const usedIds = new Set(subgraphById.keys());
  for (const sg of subgraphById.values()) {
    if (labelled.has(sg.id)) {
      let id = `${sg.id}#group`;
      for (let n = 2; usedIds.has(id); n++) id = `${sg.id}#group${n}`;
      usedIds.add(id);
      for (const node of nodes.values()) if (node.subgraph === sg.id) node.subgraph = id;
      sg.id = id;
    } else {
      nodes.delete(sg.id);
    }
  }

  return { type: 'flowchart', direction, nodes: [...nodes.values()], edges, subgraphs };
}
