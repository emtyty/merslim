// Colors of the `nova` look: the roles of the Nova style guide, copied by name
// from https://github.com/novapizza/nova-design (STYLEGUIDE.md, Colour).
//
// Everything is grayscale but the accent, which marks what is selected, and
// the status colors, which mean just that. Data keeps colors of its own.

interface Status {
  fill: string;
  text: string;
}

export interface NovaRoles {
  /** The canvas, then two layers above it. */
  content: string;
  toolbar: string;
  elevated: string;
  /** One step on from `toolbar` and `elevated`. */
  toolbarHover: string;
  elevatedHover: string;
  /** See-through, so that they blend with the fill under them. */
  lineSubtle: string;
  line: string;
  lineStrong: string;
  fg: string;
  fgSecondary: string;
  fgTertiary: string;
  accent: string;
  /** The accent as a thin line; in dark it needs the lighter step. */
  accentLine: string;
  onAccent: string;
  danger: Status;
  warning: Status;
  success: Status;
}

const LIGHT: NovaRoles = {
  content: '#f0f0f0',
  toolbar: '#f7f7f7',
  elevated: '#ffffff',
  toolbarHover: '#ececec',
  elevatedHover: '#f4f4f4',
  lineSubtle: 'rgba(0,0,0,0.1)',
  line: 'rgba(0,0,0,0.14)',
  lineStrong: 'rgba(0,0,0,0.22)',
  fg: '#1d1d1d',
  fgSecondary: '#575757',
  fgTertiary: '#6a6a6a',
  accent: '#7440d5',
  accentLine: '#7440d5',
  onAccent: '#ffffff',
  danger: { fill: '#ffecea', text: '#c21725' },
  warning: { fill: '#ffead9', text: '#b95a00' },
  success: { fill: '#e0f9e7', text: '#007742' },
};

const DARK: NovaRoles = {
  content: '#0e0e0e',
  toolbar: '#151515',
  elevated: '#1d1d1d',
  toolbarHover: '#212121',
  elevatedHover: '#282828',
  lineSubtle: 'rgba(255,255,255,0.07)',
  line: 'rgba(255,255,255,0.12)',
  lineStrong: 'rgba(255,255,255,0.22)',
  fg: '#e7e7e7',
  fgSecondary: '#b4b4b4',
  fgTertiary: '#888888',
  accent: '#7440d5',
  accentLine: '#956cf8', // oklch(.64 .2 293.5)
  onAccent: '#ffffff',
  danger: { fill: '#371210', text: '#e84b50' },
  warning: { fill: '#421e00', text: '#e67a2a' },
  success: { fill: '#002712', text: '#6dd797' },
};

export const novaRoles = (dark: boolean): NovaRoles => (dark ? DARK : LIGHT);

/** Data series: gray first, and no purple, which is kept for the accent. All
 *  carry white text, and stand out by 3:1 on both canvases. */
export const NOVA_SERIES = ['#6b6b6b', '#2563eb', '#b45309', '#0f766e', '#be185d', '#4d7c0f', '#0e7490', '#8a5a3c'];

/** The grays of the builders, by the role they play as a fill or as text. */
const fills = (n: NovaRoles, dark: boolean): Record<string, string | undefined> =>
  dark
    ? {
        '#0f172a': n.toolbar, '#1e293b': n.elevated, '#334155': n.elevatedHover, '#64748b': n.fgTertiary,
        '#94a3b8': n.fgTertiary, '#cbd5e1': n.fgSecondary, '#e2e8f0': n.fg, '#f8fafc': n.fg,
      }
    : {
        '#f8fafc': n.toolbar, '#f1f5f9': n.toolbar, '#e2e8f0': n.toolbarHover, '#94a3b8': n.fgTertiary, '#64748b': n.fgTertiary,
        '#475569': n.fgSecondary, '#334155': n.fgSecondary, '#1e293b': n.fg, '#0f172a': n.fg,
      };

const strokes = (n: NovaRoles, dark: boolean): Record<string, string | undefined> =>
  dark
    ? { '#1e293b': n.lineSubtle, '#64748b': n.fgTertiary, '#94a3b8': n.fgTertiary, '#e2e8f0': n.fg }
    : { '#f1f5f9': n.lineSubtle, '#94a3b8': n.fgTertiary, '#64748b': n.fgTertiary, '#0f172a': n.fg };

/** The Nova color for an opaque hex `color` of a builder. Tints that only tell
 *  kinds apart turn gray; shape and text already do that. */
export function novaColor(color: string, as: 'fill' | 'stroke' | 'text', dark: boolean): string {
  const n = novaRoles(dark);
  const [, r, g, b] = color.match(/^#(..)(..)(..)$/) ?? [];
  const own = [n.accent, n.accentLine, n.danger.fill, n.danger.text, n.warning.fill, n.warning.text, n.success.fill, n.success.text, ...NOVA_SERIES];
  if ((r === g && g === b) || own.includes(color)) return color;
  const known = (as === 'stroke' ? strokes : fills)(n, dark);
  if (Object.hasOwn(known, color)) return known[color]!;
  return as === 'text' ? n.fg : as === 'stroke' ? n.line : n.elevated;
}
