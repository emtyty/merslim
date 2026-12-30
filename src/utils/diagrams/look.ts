// Drawing modes. A look restyles a finished SVG, so every diagram type gets
// it for free. Edge routing, chart shades and the brand colors of
// `presentation` are decided earlier, in the builders.

import type { Emphasis } from './highlight';
import { novaColor, novaRoles } from './nova';

/**
 * - `default`: soft colors, rounded corners, curved edges.
 * - `modern`: pastel fills, strong outlines and bold labels, after D2.
 * - `nova`: gray layers, thin lines and one purple accent, after Nova's apps.
 * - `sketch`: hand-drawn lines and lettering, for drafts.
 * - `technical`: grayscale, square corners, right-angled edges, for print.
 * - `presentation`: solid shapes in one brand color, for slides.
 */
export type DiagramLook = 'default' | 'modern' | 'nova' | 'sketch' | 'technical' | 'presentation';

export const DIAGRAM_LOOKS: readonly DiagramLook[] = ['default', 'modern', 'nova', 'sketch', 'technical', 'presentation'];

/** Whether edges run horizontally and vertically instead of in curves. */
export const isRightAngled = (look?: DiagramLook) => look === 'technical' || look === 'presentation' || look === 'nova';

/** Our names, plus mermaid's own `classic` and `handDrawn`. */
export function parseLook(name: string): DiagramLook | undefined {
  const key = name.toLowerCase();
  if (key === 'classic') return 'default';
  if (key === 'handdrawn') return 'sketch';
  return DIAGRAM_LOOKS.find((l) => l === key);
}

/** `authored` is for diagrams whose colors come from the palette or from the
 *  author, who may have picked any: those are kept as they are. */
export function applyLook(svg: string, look: DiagramLook = 'default', authored = false): string {
  if (look === 'default' && !/<g class="(?:faded|strong|onpath)">/.test(svg)) return svg;
  const canvas = parseColor(svg.match(/<rect\b[^>]*\bfill="([^"]*)"/)?.[1] ?? '');
  const dark = canvas !== null && luminance(canvas) < 0.5;
  const restyle = { default: () => null, modern: modernTag, nova: novaTag, sketch: sketchTag, technical: technicalTag, presentation: presentationTag }[look];
  let inDefs = false;
  // The emphasis in force in each open group.
  const groups: (Emphasis | undefined)[] = [];
  const emphasized = emphasis(look, canvas ?? LIGHT_CANVAS, dark);
  // Builders escape `<` and `>` in text and attributes, so tags are safe to match.
  const styled = svg.replace(TAG, (tag, closing: string, name: string, rest: string, selfClosed: string) => {
    if (name === 'defs') inDefs = !closing;
    if (closing) {
      if (name === 'g') groups.pop();
      return tag;
    }
    const attrs = readAttrs(rest);
    if (name === 'g') {
      const own = EMPHASES.find((e) => e === attrs.get('class'));
      if (!selfClosed) groups.push(own ?? groups[groups.length - 1]);
      return own ? '<g>' : tag;
    }
    // The colored edge of a flowchart box follows its outline exactly; the
    // other looks change that outline.
    if (look !== 'default' && attrs.get('class') === 'accent') return '';
    const group = groups[groups.length - 1];
    const drawn = restyle(name, attrs, { dark, inDefs, authored, faded: group === 'faded', selfClosed: selfClosed !== '' }) ?? tag;
    // Last, on the colors of the look. It may have drawn a shape in two parts.
    return group ? drawn.replace(TAG, (_, __, n: string, r: string, s: string) => writeTag(n, emphasized.tag(n, readAttrs(r), group), s !== '')) : drawn;
  });
  const recolored = (['faded', 'strong'] as const).filter((e) => styled.includes(`-${e})`));
  if (recolored.length === 0) return styled;
  // Recolored lines need arrowheads in their own color.
  return styled.replace(/<defs>(.*?)<\/defs>/s, (_, defs: string) => {
    const copies = recolored.map((e) =>
      defs
        .replace(/(\s(?:fill|stroke)=")([^"]*)"/g, (all, key: string, color: string) => {
          const c = parseColor(color);
          return c ? `${key}${formatColor(emphasized.line(c, e))}"` : all;
        })
        .replace(/<marker id="([^"]*)"/g, `<marker id="$1-${e}"`),
    );
    return `<defs>${defs}${copies.join('')}</defs>`;
  });
}

const TAG = /<(\/?)([a-zA-Z]+)([^<>]*?)(\/?)>/g;

interface TagContext {
  dark: boolean;
  inDefs: boolean;
  authored: boolean;
  faded: boolean;
  selfClosed: boolean;
}
type Attrs = Map<string, string>;

function readAttrs(text: string): Attrs {
  const attrs: Attrs = new Map();
  for (const m of text.matchAll(/([\w:-]+)=(?:"([^"]*)"|'([^']*)')/g)) attrs.set(m[1], m[2] ?? m[3]);
  return attrs;
}

function writeTag(name: string, attrs: Attrs, selfClosed: boolean): string {
  let out = `<${name}`;
  for (const [key, value] of attrs) out += value.includes('"') ? ` ${key}='${value}'` : ` ${key}="${value}"`;
  return `${out}${selfClosed ? '/' : ''}>`;
}

// ── Colors ───────────────────────────────────────────────────────────────

export type Rgba = [r: number, g: number, b: number, a: number];

/** Names people use in `style` and `classDef`; others keep their color. */
const NAMED: Record<string, string> = {
  black: '#000', white: '#fff', gray: '#808080', grey: '#808080', silver: '#c0c0c0', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
  red: '#f00', green: '#008000', blue: '#00f', yellow: '#ff0', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb',
  brown: '#a52a2a', cyan: '#0ff', magenta: '#f0f', lime: '#0f0', teal: '#008080', navy: '#000080', maroon: '#800000',
  olive: '#808000', gold: '#ffd700', lightblue: '#add8e6', lightgreen: '#90ee90', lightyellow: '#ffffe0', lightpink: '#ffb6c1',
};

export function parseColor(color: string): Rgba | null {
  const name = color.trim().toLowerCase();
  const text = Object.hasOwn(NAMED, name) ? NAMED[name] : color.trim();
  const hex = text.match(/^#([\da-f]{3,8})$/i)?.[1];
  if (hex && hex.length !== 5 && hex.length !== 7) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    const [r, g, b, a] = [0, 2, 4, 6].map((i) => parseInt(full.slice(i, i + 2) || 'ff', 16));
    return [r, g, b, a / 255];
  }
  const rgb = text.match(/^rgba?\(([^)]*)\)$/i)?.[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (rgb && (rgb.length === 3 || rgb.length === 4) && rgb.every(Number.isFinite)) return [rgb[0], rgb[1], rgb[2], rgb[3] ?? 1];
  return null;
}

export function formatColor([r, g, b, a]: Rgba): string {
  const c = [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))));
  return a < 1 ? `rgba(${c.join(',')},${Math.round(a * 100) / 100})` : `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance as in WCAG, 0 to 1. */
function luminance([r, g, b]: Rgba): number {
  const lin = [r, g, b].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
}

/** Contrast ratio as in WCAG, 1 to 21. */
export function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05];
  return Math.max(x, y) / Math.min(x, y);
}

/** The gray of equal luminance, which leaves every text contrast as it was. */
function gray(c: Rgba): Rgba {
  const y = luminance(c);
  const v = 255 * (y <= 0.0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - 0.055);
  return [v, v, v, c[3]];
}

/** Move a line color away from the canvas. Lines in the canvas color itself
 *  (gaps between pie slices) stay. */
function strengthen(c: Rgba, dark: boolean, amount: number): Rgba {
  const y = luminance(c);
  if (dark ? y < 0.012 : y > 0.97) return c;
  const [r, g, b] = c.slice(0, 3).map((v) => (dark ? 255 - (255 - v) * amount : v * amount));
  return [r, g, b, c[3]];
}

function mapColor(attrs: Attrs, key: string, fn: (c: Rgba) => Rgba): void {
  const color = parseColor(attrs.get(key) ?? '');
  if (color) attrs.set(key, formatColor(fn(color)));
}

// ── Highlighting ─────────────────────────────────────────────────────────

const EMPHASES: Emphasis[] = ['faded', 'strong', 'onpath'];

/** Redraws the parts that step back or stand out, on top of a look. */
function emphasis(look: DiagramLook, canvas: Rgba, dark: boolean) {
  const presentation = look === 'presentation';
  const nova = look === 'nova' ? novaRoles(dark) : undefined;
  const paper = look === 'technical' ? gray(canvas) : canvas;
  const fade = (c: Rgba, by: number): Rgba => {
    const [r, g, b] = mix(c, paper, by);
    return [r, g, b, c[3]];
  };
  // Thin outlines are all that is left of an unfilled shape, so they fade less.
  const isGray = (c: Rgba) => c[0] === c[1] && c[1] === c[2];
  const line = (c: Rgba, e: 'faded' | 'strong'): Rgba => {
    // Grays take the accent; data and the author's colors stay what they are.
    if (nova && e === 'strong') return isGray(c) && contrast(c, paper) >= 1.1 ? parseColor(nova.accentLine)! : c;
    // See-through lines would vanish if they moved to the canvas as well.
    if (nova && c[3] < 1) return [c[0], c[1], c[2], c[3] * 0.6];
    return e === 'faded' ? fade(c, presentation ? 0.65 : 0.5) : strengthen(c, dark, 0.6);
  };
  const text = nova ? nova.fgTertiary : look === 'technical' ? (dark ? '#a3a3a3' : '#525252') : dark ? '#94a3b8' : '#475569';

  const tag = (name: string, attrs: Attrs, e: Emphasis): Attrs => {
    if (name === 'text' || name === 'tspan') {
      // Stays readable, on faded shapes as well as on the canvas.
      if (e === 'faded' && attrs.has('fill')) attrs.set('fill', text);
      return attrs;
    }
    if (e !== 'faded') {
      // Dots have no outline to color.
      if (nova && name === 'circle') mapColor(attrs, 'fill', (c) => (isGray(c) && contrast(c, paper) >= 3 ? parseColor(nova.accent)! : c));
      // Not the separators within a shape, nor gaps in the canvas color.
      const width = Number(attrs.get('stroke-width'));
      const stroke = parseColor(attrs.get('stroke') ?? '');
      if (!width || !stroke || contrast(stroke, paper) < 1.1) return attrs;
      attrs.set('stroke-width', String(Math.round(Math.max(2, width * 1.6) * 100) / 100));
      // In the brand color, a line is dark enough.
      if (presentation) return attrs;
    }
    const as = e === 'faded' ? 'faded' : 'strong';
    if (as === 'faded') mapColor(attrs, 'fill', (c) => fade(c, 0.65));
    mapColor(attrs, 'stroke', (c) => line(c, as));
    for (const key of ['marker-start', 'marker-end']) {
      const id = attrs.get(key)?.match(/^url\((#.*)\)$/)?.[1];
      if (id) attrs.set(key, `url(${id}-${as})`);
    }
    return attrs;
  };
  return { line, tag };
}

// ── Modern ───────────────────────────────────────────────────────────────

const MODERN_FONT = '"Source Sans 3", "Source Sans Pro", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** Slate, which the builders use for all that has no color of its own, as
 *  indigo. Colored nodes come from the palette. */
const INDIGO_LIGHT: Record<string, string | undefined> = {
  '#f8fafc': '#f7f7fe', '#f1f5f9': '#efeefb', '#e2e8f0': '#dfddf4', '#cbd5e1': '#9f9bcb', '#94a3b8': '#605b98',
  '#64748b': '#5d588f', '#475569': '#393666', '#334155': '#393666', '#1e293b': '#25224a', '#0f172a': '#25224a',
};
const INDIGO_DARK: Record<string, string | undefined> = {
  '#1e293b': '#282652', '#334155': '#3a3770', '#475569': '#7a75bd', '#64748b': '#9893d6', '#94a3b8': '#b4b0e8',
  '#cbd5e1': '#d6d3f7', '#e2e8f0': '#eceaff',
};

function modernTag(name: string, attrs: Attrs, { dark, inDefs, selfClosed }: TagContext): string {
  const indigo = dark ? INDIGO_DARK : INDIGO_LIGHT;
  if (name === 'svg') attrs.set('font-family', MODERN_FONT);
  const [fill, stroke] = [attrs.get('fill')?.toLowerCase(), attrs.get('stroke')?.toLowerCase()];
  if (name === 'text') {
    if (Number(attrs.get('font-weight')) >= 600 || Number(attrs.get('font-size')) >= 13) attrs.set('font-weight', '700');
  } else if (!inDefs && fill && stroke && stroke !== 'none' && fill !== 'none') {
    // A shape: tinted if it was white, with a firm outline.
    if (!dark && fill === '#ffffff' && (stroke === '#cbd5e1' || stroke === '#64748b')) {
      attrs.set('fill', '#edebfc');
      attrs.set('stroke', '#605b98');
    }
    const r = Number(attrs.get('rx') ?? 0);
    if (name === 'rect' && r >= 6 && r < 16) attrs.set('rx', String(Math.min(16, Number(attrs.get('height')) / 2)));
  }
  // The gray of borders is also that of grid lines, which should stay light.
  const border = dark ? '#475569' : '#cbd5e1';
  if (!inDefs && stroke === border) {
    const dashed = attrs.has('stroke-dasharray');
    attrs.set('stroke', name !== 'line' ? (dark ? '#9893d6' : '#605b98') : dashed ? (dark ? '#7a75bd' : '#9f9bcb') : dark ? '#3a3770' : '#d3d0ec');
  }
  for (const key of ['fill', 'stroke']) {
    const color = attrs.get(key)?.toLowerCase() ?? '';
    const mapped = Object.hasOwn(indigo, color) ? indigo[color] : undefined;
    if (mapped) attrs.set(key, mapped);
  }
  const width = Number(attrs.get('stroke-width'));
  if (!inDefs && name !== 'line' && width >= 1 && width < 2) attrs.set('stroke-width', '2');
  return writeTag(name, attrs, selfClosed);
}

// ── Nova ─────────────────────────────────────────────────────────────────

const NOVA_FONT = '"Manrope", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

function novaTag(name: string, attrs: Attrs, { dark, inDefs, authored, selfClosed }: TagContext): string {
  const roles = novaRoles(dark);
  if (name === 'svg') attrs.set('font-family', NOVA_FONT);
  const isText = name === 'text' || name === 'tspan';
  if (!authored) {
    for (const key of ['fill', 'stroke'] as const) {
      const c = parseColor(attrs.get(key) ?? '');
      if (!c) continue;
      const solid = formatColor([c[0], c[1], c[2], 1]);
      const mapped = novaColor(solid, isText ? 'text' : key, dark);
      if (mapped !== solid) attrs.set(key, mapped);
    }
  }
  // Text steps back by its color, never by fading.
  if (isText && attrs.delete('opacity') && attrs.get('fill') === roles.fg) attrs.set('fill', roles.fgSecondary);
  if (!inDefs) {
    const stroke = attrs.get('stroke');
    if ((stroke === roles.line || stroke === roles.lineSubtle) && Number(attrs.get('stroke-width')) > 1) attrs.set('stroke-width', '1');
    // Groups keep a wider radius than what is in them, pills their shape.
    const r = Number(attrs.get('rx') ?? 0);
    if (name === 'rect' && r > 8 && r < 14 && attrs.get('class') !== 'subgraph') attrs.set('rx', '8');
  }
  return writeTag(name, attrs, selfClosed);
}

// ── Presentation ─────────────────────────────────────────────────────────

export const LIGHT_CANVAS: Rgba = [255, 255, 255, 1];
export const DARK_CANVAS: Rgba = [15, 23, 42, 1];

export function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
}

/** Colors come from the palette; only titles are left. */
function presentationTag(name: string, attrs: Attrs, { faded, selfClosed }: TagContext): string | null {
  if (faded || name !== 'text' || Number(attrs.get('font-size')) < 15) return null;
  attrs.set('font-weight', '700');
  return writeTag(name, attrs, selfClosed);
}

// ── Technical ────────────────────────────────────────────────────────────

function technicalTag(name: string, attrs: Attrs, { dark, inDefs, selfClosed }: TagContext): string {
  const line = (c: Rgba) => strengthen(gray(c), dark, dark ? 0.6 : 0.5);
  // Arrowheads are filled shapes that belong to a line.
  mapColor(attrs, 'fill', inDefs ? line : gray);
  mapColor(attrs, 'stroke', line);
  // Pills and state boxes keep their shape: there it carries meaning.
  if (name === 'rect' && Number(attrs.get('rx') ?? 0) < 14) {
    attrs.delete('rx');
    attrs.delete('ry');
  }
  return writeTag(name, attrs, selfClosed);
}

/** Shades for neighbouring pie slices, far apart from each other. */
export const TECHNICAL_SHADES = ['#404040', '#a3a3a3', '#6b6b6b', '#d4d4d4', '#525252', '#bdbdbd', '#878787', '#e5e5e5'];

/** Gantt bars, whose colors would otherwise turn into the same gray. */
export const TECHNICAL_TASKS: Record<string, { fill: string; stroke: string } | undefined> = {
  done: { fill: '#f0f0f0', stroke: '#a3a3a3' },
  active: { fill: '#a3a3a3', stroke: '#a3a3a3' },
  crit: { fill: '#525252', stroke: '#a3a3a3' },
};

// ── Sketch ───────────────────────────────────────────────────────────────

const HAND_FONT = '"Comic Neue", "Chalkboard SE", "Comic Sans MS", "Comic Relief", ui-rounded, "Segoe UI", sans-serif';

function sketchTag(name: string, attrs: Attrs, { dark, inDefs, selfClosed }: TagContext): string | null {
  if (attrs.has('font-family')) attrs.set('font-family', HAND_FONT);
  mapColor(attrs, 'stroke', (c) => strengthen(c, dark, dark ? 0.85 : 0.72));
  if (inDefs) {
    mapColor(attrs, 'fill', (c) => strengthen(c, dark, dark ? 0.85 : 0.72));
    // Arrowheads: uneven, and free to lean out of their box a little.
    if (name === 'marker') attrs.set('overflow', 'visible');
    const head = name === 'path' ? parsePath(attrs.get('d') ?? '') : null;
    if (head) attrs.set('d', wobble(head, seeded([...attrs].join()), 0.7) + (isClosed(head) ? 'Z' : ''));
    return writeTag(name, attrs, selfClosed);
  }
  const stroke = attrs.get('stroke');
  const outline = stroke && stroke !== 'none' ? outlineOf(name, attrs) : null;
  if (!outline) return writeTag(name, attrs, selfClosed);

  const fill = attrs.get('fill');
  const filled = name !== 'line' && fill !== undefined && fill !== 'none';
  // Lines and dashes are drawn once; the outline of a shape twice, like a pen
  // going around again. Seeding by position keeps the output reproducible.
  const single = attrs.has('stroke-dasharray') || attrs.has('marker-end') || attrs.has('marker-start') || !isClosed(outline);
  const random = seeded(`${name}${[...attrs].join()}`);
  // Small shapes (chart points, state dots) get a steadier hand.
  const slip = Math.min(2, sizeOf(outline) * 0.045);
  const d = single ? wobble(outline, random, 0) : wobble(outline, random, slip, true) + wobble(outline, random, slip, true);

  const pen: Attrs = new Map([['d', d], ['fill', 'none'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]);
  for (const [key, value] of attrs) if (/^(stroke|marker|opacity|transform)/.test(key)) pen.set(key, value);
  if (!filled) return writeTag('path', pen, true);
  for (const key of [...attrs.keys()]) if (key.startsWith('stroke')) attrs.delete(key);
  return writeTag(name, attrs, true) + writeTag('path', pen, true);
}

interface Pt {
  x: number;
  y: number;
}
/** A subpath: start point, then cubic segments (straight ones flagged). */
interface Stroke {
  start: Pt;
  segments: { c1: Pt; c2: Pt; to: Pt; straight: boolean }[];
}

const same = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
const isClosed = (strokes: Stroke[]) =>
  strokes.length > 0 && strokes.every((s) => s.segments.length > 1 && same(s.start, s.segments[s.segments.length - 1].to));

function seeded(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) + 0x6d2b79f5;
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  };
}

/** The longer side of the box around the end points of all segments. */
function sizeOf(strokes: Stroke[]): number {
  const points = strokes.flatMap((s) => [s.start, ...s.segments.map((g) => g.to)]);
  const extent = (v: number[]) => Math.max(...v) - Math.min(...v);
  return Math.max(extent(points.map((p) => p.x)), extent(points.map((p) => p.y)));
}

/** Redraw by hand. `slip` is how far points may miss their place; 0 keeps
 *  them there, so arrows still touch their node. With `lift`, the pen leaves
 *  the paper at sharp corners and runs a little past them. */
function wobble(strokes: Stroke[], random: () => number, slip: number, lift = false): string {
  const n = (v: number) => Math.round(v * 10) / 10;
  const off = (p: Pt, by: number) => `${n(p.x + (random() * 2 - 1) * by)} ${n(p.y + (random() * 2 - 1) * by)}`;
  let d = '';
  for (const { start, segments } of strokes) {
    d += `M ${off(start, slip)}`;
    let from = start;
    segments.forEach((s, i) => {
      const length = Math.hypot(s.to.x - from.x, s.to.y - from.y);
      const bend = Math.min(s.straight ? 4.5 : 3, length * 0.045);
      const corner = lift && s.straight && length > 0 && (segments[i + 1] ?? segments[0]).straight;
      const past = corner ? (random() * slip * 1.5) / length : 0;
      const to = { x: s.to.x + (s.to.x - from.x) * past, y: s.to.y + (s.to.y - from.y) * past };
      d += ` C ${off(s.c1, bend)}, ${off(s.c2, bend)}, ${off(to, slip)}`;
      if (corner && i < segments.length - 1) d += ` M ${off(s.to, slip)}`;
      from = s.to;
    });
    d += ' ';
  }
  return d;
}

function straightTo(from: Pt, to: Pt): Stroke['segments'][number] {
  const at = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  return { c1: at(1 / 3), c2: at(2 / 3), to, straight: true };
}

function outlineOf(name: string, attrs: Attrs): Stroke[] | null {
  const num = (key: string) => Number(attrs.get(key) ?? 0);
  switch (name) {
    case 'line':
      return parsePath(`M ${num('x1')} ${num('y1')} L ${num('x2')} ${num('y2')}`);
    case 'polygon':
      return parsePath(`M ${attrs.get('points')} Z`);
    case 'polyline':
      return parsePath(`M ${attrs.get('points')}`);
    case 'path':
      return parsePath(attrs.get('d') ?? '');
    case 'circle':
    case 'ellipse': {
      const [cx, cy] = [num('cx'), num('cy')];
      const rx = num(name === 'circle' ? 'r' : 'rx');
      const ry = num(name === 'circle' ? 'r' : 'ry');
      return parsePath(`M ${cx - rx} ${cy} A ${rx} ${ry} 0 0 1 ${cx + rx} ${cy} A ${rx} ${ry} 0 0 1 ${cx - rx} ${cy} Z`);
    }
    case 'rect': {
      const [x, y, w, h] = [num('x'), num('y'), num('width'), num('height')];
      const r = Math.min(num('rx'), w / 2, h / 2);
      if (!r) return parsePath(`M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`);
      const arc = (tx: number, ty: number) => `A ${r} ${r} 0 0 1 ${tx} ${ty}`;
      return parsePath(
        `M ${x + r} ${y} H ${x + w - r} ${arc(x + w, y + r)} V ${y + h - r} ${arc(x + w - r, y + h)} H ${x + r} ${arc(x, y + h - r)} V ${y + r} ${arc(x + r, y)} Z`,
      );
    }
    default:
      return null;
  }
}

/** The path commands our builders emit: M L H V C Q A Z, either case. */
function parsePath(d: string): Stroke[] | null {
  const strokes: Stroke[] = [];
  let at: Pt = { x: 0, y: 0 };
  for (const [, command, args] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const v = (args.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    const relative = command !== command.toUpperCase();
    const pt = (x: number, y: number): Pt => (relative ? { x: at.x + x, y: at.y + y } : { x, y });
    const add = (segment: Stroke['segments'][number]) => {
      if (!same(at, segment.to)) strokes[strokes.length - 1].segments.push(segment);
      at = segment.to;
    };
    const kind = command.toUpperCase();
    if (kind !== 'M' && strokes.length === 0) return null;
    switch (kind) {
      case 'M':
        at = pt(v[0], v[1]);
        strokes.push({ start: at, segments: [] });
        for (let i = 2; i + 1 < v.length; i += 2) add(straightTo(at, pt(v[i], v[i + 1])));
        break;
      case 'L':
        for (let i = 0; i + 1 < v.length; i += 2) add(straightTo(at, pt(v[i], v[i + 1])));
        break;
      case 'H':
        for (const x of v) add(straightTo(at, { x: relative ? at.x + x : x, y: at.y }));
        break;
      case 'V':
        for (const y of v) add(straightTo(at, { x: at.x, y: relative ? at.y + y : y }));
        break;
      case 'C':
        for (let i = 0; i + 5 < v.length; i += 6) {
          add({ c1: pt(v[i], v[i + 1]), c2: pt(v[i + 2], v[i + 3]), to: pt(v[i + 4], v[i + 5]), straight: false });
        }
        break;
      case 'Q':
        for (let i = 0; i + 3 < v.length; i += 4) {
          const q = pt(v[i], v[i + 1]);
          const to = pt(v[i + 2], v[i + 3]);
          const towards = (p: Pt) => ({ x: p.x + ((q.x - p.x) * 2) / 3, y: p.y + ((q.y - p.y) * 2) / 3 });
          add({ c1: towards(at), c2: towards(to), to, straight: false });
        }
        break;
      case 'A':
        for (let i = 0; i + 6 < v.length; i += 7) {
          for (const s of arcTo(at, v[i], v[i + 1], v[i + 3] !== 0, v[i + 4] !== 0, pt(v[i + 5], v[i + 6]))) add(s);
        }
        break;
      case 'Z':
        add(straightTo(at, strokes[strokes.length - 1].start));
        break;
      default:
        return null;
    }
  }
  return strokes;
}

/** Elliptical arc (unrotated) as cubics of at most a quarter turn each. */
function arcTo(from: Pt, rx: number, ry: number, large: boolean, sweep: boolean, to: Pt): Stroke['segments'] {
  if (!rx || !ry || same(from, to)) return [straightTo(from, to)];
  // Solve on the unit circle, half way between the two points.
  const hx = (from.x - to.x) / 2 / rx;
  const hy = (from.y - to.y) / 2 / ry;
  const dist = Math.hypot(hx, hy);
  const scale = Math.max(1, dist);
  const [a, b] = [rx * scale, ry * scale];
  const [ux, uy] = [hx / scale, hy / scale];
  const len = Math.hypot(ux, uy);
  const h = Math.sqrt(Math.max(0, 1 - len * len)) * (large === sweep ? -1 : 1);
  const center = { x: (h * uy) / len, y: (-h * ux) / len };
  const start = Math.atan2(uy - center.y, ux - center.x);
  let turn = Math.atan2(-uy - center.y, -ux - center.x) - start;
  if (sweep && turn < 0) turn += Math.PI * 2;
  if (!sweep && turn > 0) turn -= Math.PI * 2;
  const mid = { x: (from.x + to.x) / 2 + center.x * a, y: (from.y + to.y) / 2 + center.y * b };
  const steps = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-6));
  const step = turn / steps;
  const k = (4 / 3) * Math.tan(step / 4);
  const on = (t: number, along: number): Pt => ({
    x: mid.x + a * (Math.cos(t) - along * Math.sin(t)),
    y: mid.y + b * (Math.sin(t) + along * Math.cos(t)),
  });
  return Array.from({ length: steps }, (_, i) => {
    const t0 = start + i * step;
    const t1 = t0 + step;
    return { c1: on(t0, k), c2: on(t1, -k), to: i === steps - 1 ? to : on(t1, 0), straight: false };
  });
}
