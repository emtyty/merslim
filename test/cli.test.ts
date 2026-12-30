// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIAGRAM_LOOKS, parseToIR, renderDiagram, sourceToSvg } from '../src/headless';
import { svgToPng } from '../src/png';

// Inside node_modules, so that the bundle finds the native rasterizer.
const dir = mkdtempSync(resolve('node_modules', '.merslim-'));
const cli = join(dir, 'cli.cjs');

beforeAll(async () => {
  await build({ entryPoints: ['src/cli.ts'], bundle: true, platform: 'node', format: 'cjs', external: ['@resvg/resvg-js'], outfile: cli });
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (args: string[], input = '') => spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', cwd: dir });
const GOOD = 'flowchart LR\nA --> B\n';
const BAD = 'flowchart LR\nA --> B\nnot valid here\n';

describe('merslim command', () => {
  it('renders stdin to stdout', () => {
    const r = run(['render', '-'], GOOD);
    expect(r).toMatchObject({ status: 0, stderr: '' });
    expect(r.stdout).toMatch(/^<svg[\s\S]*<\/svg>\n$/);
  });

  it('writes files, picking ascii for .txt', () => {
    writeFileSync(join(dir, 'in.mmd'), GOOD);
    expect(run(['render', 'in.mmd', '-o', 'out.svg']).status).toBe(0);
    expect(run(['render', 'in.mmd', '-o', 'out.txt']).status).toBe(0);
    expect(readFileSync(join(dir, 'out.svg'), 'utf8')).toContain('<svg');
    expect(readFileSync(join(dir, 'out.txt'), 'utf8')).toContain('┌');
  });

  it('writes a real PNG for .png, at the chosen scale', () => {
    const width = (args: string[]) => {
      expect(run(['render', '-', '-o', 'out.png', ...args], GOOD).status).toBe(0);
      const png = readFileSync(join(dir, 'out.png'));
      expect(png.subarray(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
      return png.readUInt32BE(16);
    };
    expect(width([])).toBe(2 * width(['--scale', '1']));
  });

  it('writes PNG bytes to stdout unchanged', () => {
    run(['render', '-', '-o', 'same.png'], GOOD);
    const r = spawnSync(process.execPath, [cli, 'render', '-', '-f', 'png'], { input: GOOD });
    expect(r.stdout.equals(readFileSync(join(dir, 'same.png')))).toBe(true);
  });

  it('draws but warns with the line number', () => {
    const r = run(['render', '-'], BAD);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/^stdin:3: warning: /);
    expect(r.stdout).toContain('<svg');
  });

  it('--strict writes nothing when there are warnings', () => {
    const r = run(['render', '-', '--strict', '-o', 'strict.svg'], BAD);
    expect(r.status).toBe(3);
    expect(existsSync(join(dir, 'strict.svg'))).toBe(false);
  });

  it.each([
    [['check', '-'], GOOD, 0],
    [['check', '-'], BAD, 3],
    [['check', '-'], 'nonsense', 1],
    [['render', 'missing.mmd'], '', 1],
    [['render'], '', 2],
    [['draw', '-'], GOOD, 2],
    [['render', '-', '-f', 'png'], GOOD, 0],
    [['render', '-', '-f', 'gif'], GOOD, 2],
    [['render', '-', '-f', 'png', '--scale', '0'], GOOD, 2],
    [['render', '-', '--scale', '3'], GOOD, 2],
    [['render', '-', '-f', 'png', '--font', 'missing.ttf'], GOOD, 1],
    [['render', '-', '--nope'], GOOD, 2],
    [['render', '-', '--look', 'technical'], GOOD, 0],
    [['render', '-', '--look', 'neon'], GOOD, 2],
    [['render', '-', '--look', 'presentation', '--accent', '#0f4c81'], GOOD, 0],
    [['render', '-', '--accent', 'nope'], GOOD, 2],
    [['render', '-', '--look', 'presentation', '--highlight', 'b'], 'pie\n"a": 1\n"b": 2', 0],
    [['render', '-', '--look', 'presentation', '--highlight', 'c', '--strict'], 'pie\n"a": 1\n"b": 2', 3],
    [['render', '-', '--highlight', 'A --> B', '--highlight', 'C', '--strict'], 'flowchart LR\nA --> B --> C', 0],
    [['render', '-', '--highlight', 'A --> B', '--highlight', 'X', '--strict'], 'flowchart LR\nA --> B --> C', 3],
    [['--help'], '', 0],
  ])('%j exits as documented', (args, input, status) => {
    expect(run(args, input).status).toBe(status);
  });
});

describe('merslim/png', () => {
  const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40">${inner}</svg>`;

  it('refuses to draw text without a font, instead of leaving it out', async () => {
    mkdirSync(join(dir, 'no-fonts'));
    const fonts = [join(dir, 'no-fonts')];
    await expect(svgToPng(svg('<text y="20">A</text>'), { fonts })).rejects.toThrow('No usable font');
    await expect(svgToPng(svg('<rect width="9" height="9"/>'), { fonts })).resolves.toBeInstanceOf(Uint8Array);
  });

  it('draws both halves of an arrowhead that points down', async () => {
    const arrow =
      svg(
        `<marker id="m" viewBox="0 0 12 12" refX="11" refY="6" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse">` +
          '<path d="M 2 1 L 11 6 L 2 11" fill="none" stroke="#000" stroke-width="1.5"/></marker><path d="M 50 2 V 30" stroke="#000" marker-end="url(#m)"/>',
      );
    const { Resvg } = await import('@resvg/resvg-js');
    const image = new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><image width="200" height="40" href="data:image/png;base64,${Buffer.from(await svgToPng(arrow, { scale: 1 })).toString('base64')}"/></svg>`,
    ).render();
    const dark = (x: number) => Array.from({ length: 40 }, (_, y) => image.pixels[(y * image.width + x) * 4]).some((v) => v < 160);
    expect([dark(46), dark(53)]).toEqual([true, true]);
  });

  it('keeps bold text bold with the font list of the diagrams', async () => {
    const family = `font-family='"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'`;
    const draw = (weight: number) => svgToPng(svg(`<g ${family}><text y="20" font-weight="${weight}">Label</text></g>`));
    expect(await draw(700)).not.toEqual(await draw(400));
  });
});

describe('merslim/headless', () => {
  it('does not pull in the PNG rasterizer', async () => {
    for (const entry of ['src/headless.ts', 'src/index.ts']) {
      const { metafile } = await build({ entryPoints: [entry], bundle: true, write: false, metafile: true, packages: 'external' });
      expect(JSON.stringify(metafile)).not.toContain('resvg');
    }
  });

  it('does not pull in React', async () => {
    const { metafile } = await build({ entryPoints: ['src/headless.ts'], bundle: true, write: false, metafile: true });
    expect(Object.keys(metafile.inputs).filter((f) => /node_modules\/react/.test(f))).toEqual([]);
  });
});

describe('skill', () => {
  const text = readFileSync('skills/merslim/SKILL.md', 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);

  it('shows every diagram type', async () => {
    const types = await Promise.all(blocks.map(async (b) => ((r) => r.ok && r.type)(await parseToIR(b))));
    expect(new Set(types).size).toBe(16);
  });

  it.each(blocks)('example is drawn without warnings: %s', async (source) => {
    expect(await renderDiagram(source)).toMatchObject({ ok: true, warnings: [] });
  });

  it.each(DIAGRAM_LOOKS)('examples can all be drawn as PNG in the %s look', async (look) => {
    for (const source of blocks) {
      const svg = await sourceToSvg(source, { look });
      expect((await svgToPng(svg!, { scale: 1 })).length).toBeGreaterThan(1000);
    }
  }, 60_000);

  it.each(['skills/merslim/SKILL.md', 'README.md'])('%s downloads the current version', (file) => {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    const urls = readFileSync(file, 'utf8').match(/https:\S+\.tgz/g)!;
    const current = `https://github.com/emtyty/merslim/releases/download/v${version}/merslim-${version}.tgz`;
    expect(new Set(urls)).toEqual(new Set([current]));
    expect(JSON.parse(readFileSync('.claude-plugin/plugin.json', 'utf8')).version).toBe(version);
  });

  it('lists shapes and links that work', async () => {
    const shapes = text.match(/^Shapes: (.*)$/m)![1].match(/`[^`]+`/g)!.map((s, i) => `n${i}${s.slice(1, -1)}`);
    const links = text.match(/^Links: (.*)$/m)![1].match(/`[^`]+`/g)!.map((s) => `a ${s.slice(1, -1)} b`);
    const r = await parseToIR(['flowchart LR', ...shapes, ...links].join('\n'));
    expect(r).toMatchObject({ ok: true, warnings: [] });
  });
});
