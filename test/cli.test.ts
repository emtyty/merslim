// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseToIR, renderDiagram } from '../src/headless';

const dir = mkdtempSync(join(tmpdir(), 'merslim-'));
const cli = join(dir, 'cli.cjs');

beforeAll(async () => {
  await build({ entryPoints: ['src/cli.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: cli });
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
    [['render', '-', '-f', 'png'], GOOD, 2],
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

describe('merslim/headless', () => {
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
    expect(new Set(types).size).toBe(15);
  });

  it.each(blocks)('example is drawn without warnings: %s', async (source) => {
    expect(await renderDiagram(source)).toMatchObject({ ok: true, warnings: [] });
  });

  it('lists shapes and links that work', async () => {
    const shapes = text.match(/^Shapes: (.*)$/m)![1].match(/`[^`]+`/g)!.map((s, i) => `n${i}${s.slice(1, -1)}`);
    const links = text.match(/^Links: (.*)$/m)![1].match(/`[^`]+`/g)!.map((s) => `a ${s.slice(1, -1)} b`);
    const r = await parseToIR(['flowchart LR', ...shapes, ...links].join('\n'));
    expect(r).toMatchObject({ ok: true, warnings: [] });
  });
});
