// `merslim/png`: SVG string → PNG bytes in Node, without a browser.
//
// A separate entry, so that bundles of `merslim` and `merslim/headless` never
// see the native rasterizer.

import { statSync } from 'node:fs';
import type { ResvgRenderOptions } from '@resvg/resvg-js';

export interface NodePngOptions {
  /** Resolution multiplier. Default: 2. */
  scale?: number;
  /** Background color. Pass `null` for transparent. Default: `'#ffffff'`. */
  background?: string | null;
  /** Font files or folders to use instead of the fonts of the system. */
  fonts?: string[];
}

// The rasterizer maps generic families to whichever font it finds first, so
// they are replaced by fonts that Windows, macOS and Linux really have.
const GENERIC = /^(ui-.*|system-ui|-apple-system|sans-serif|serif|monospace|cursive)$/;
const SANS = ['Segoe UI', 'Helvetica Neue', 'Arial', 'Liberation Sans', 'Noto Sans', 'DejaVu Sans', 'Ubuntu', 'Roboto'];
const MONO = ['Consolas', 'Liberation Mono', 'Noto Sans Mono', 'DejaVu Sans Mono', 'Ubuntu Mono', 'Courier New'];

function concreteFamilies(svg: string): string {
  return svg.replace(/font-family=(["'])(.*?)\1/g, (_, _quote, list: string) => {
    const names = list.split(',').map((n) => n.trim().replace(/^["']|["']$/g, ''));
    const fallback = names.includes('monospace') ? MONO : SANS;
    return `font-family="${[...names.filter((n) => !GENERIC.test(n)), ...fallback].join(', ')}"`;
  });
}

// The rasterizer does not know `auto-start-reverse` and leaves such markers
// unrotated. `auto` does the same at the end of a line; its start gets a copy
// that is turned around.
function plainMarkers(svg: string): string {
  const turned = new Set<string>();
  return svg
    .replace(/<marker id="([^"]+)"([^>]*) orient="auto-start-reverse"([^>]*)>(.*?)<\/marker>/gs, (_, id, before, after, body) => {
      turned.add(id);
      const attrs = `${before}${after}`.replace(/ overflow="[^"]*"/, '') + ' orient="auto" overflow="visible"';
      const ref = (axis: string) => before.match(new RegExp(`\\bref${axis}="([^"]+)"`))?.[1] ?? 0;
      return (
        `<marker id="${id}"${attrs}>${body}</marker>` +
        `<marker id="${id}--start"${attrs}><g transform="rotate(180 ${ref('X')} ${ref('Y')})">${body}</g></marker>`
      );
    })
    .replace(/marker-start="url\(#([^)]+)\)"/g, (all, id) => (turned.has(id) ? `marker-start="url(#${id}--start)"` : all));
}

async function loadResvg() {
  try {
    return (await import('@resvg/resvg-js')).Resvg;
  } catch (err) {
    throw new Error('PNG output needs @resvg/resvg-js. Install it with: npm install @resvg/resvg-js', { cause: err });
  }
}

/** Convert an SVG string to PNG bytes. Throws if there is no font to draw text with. */
export async function svgToPng(svg: string, options: NodePngOptions = {}): Promise<Uint8Array> {
  const { scale = 2, background = '#ffffff', fonts = [] } = options;
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError(`Invalid scale ${scale}, expected a number above 0`);

  const font: ResvgRenderOptions['font'] = { loadSystemFonts: fonts.length === 0, fontFiles: [], fontDirs: [] };
  for (const path of fonts) (statSync(path).isDirectory() ? font.fontDirs! : font.fontFiles!).push(path);

  const Resvg = await loadResvg();
  // Without fonts the rasterizer leaves out all text and reports nothing.
  const probe = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><text y="15">A</text></svg>';
  if (/<text\b/.test(svg) && !new Resvg(probe, { font }).getBBox()) {
    throw new Error(
      fonts.length
        ? `No usable font in ${fonts.join(', ')}`
        : 'No fonts found, so the PNG would have no text. Install some (Debian/Ubuntu: apt-get install fonts-dejavu-core) or name a font file',
    );
  }

  return new Resvg(plainMarkers(concreteFamilies(svg)), {
    fitTo: { mode: 'zoom', value: scale },
    background: background ?? undefined,
    font,
  })
    .render()
    .asPng();
}
