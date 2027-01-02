#!/usr/bin/env node
// Command line: mermaid source in, SVG, PNG or text out, warnings on stderr.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { version } from '../package.json';
import { svgToPng } from './png';
import { renderDiagram } from './utils/diagrams/convenience';
import { DIAGRAM_LOOKS, parseLook } from './utils/diagrams/look';
import { parseAccent } from './utils/diagrams/presentation';

const HELP = `merslim ${version}: draw mermaid diagrams without a browser

Usage:
  merslim render <file | -> [-o <out>] [options]
  merslim check  <file | ->

Commands:
  render   Draw a diagram. Writes to -o, or to stdout.
  check    Only report what merslim cannot read.

Options:
  -o, --output <file>   Output file. A .txt extension selects ascii,
                        .png selects png.
  -f, --format <name>   svg (default), png or ascii
      --dark            Dark colors
  -l, --look <name>     default, modern (pastel fills, strong outlines),
                        nova (gray layers, one purple accent), sketch
                        (hand-drawn), technical (grayscale, right angles) or
                        presentation (solid brand colors)
      --accent <color>  Brand color for presentation, such as "#0f4c81"
      --highlight <label>
                        What to highlight, by its label, or a path such as
                        "A --> B --> C". In a sequence, also a message, by
                        its text or as "#4". Repeat it for more. The rest fades.
                        none turns off the automatic one in presentation
      --scale <number>  Resolution of a png. Default: 2
      --font <path>     Font file or folder for a png, instead of the system's
                        fonts. Repeat it for more
      --strict          Fail, and write nothing, if there are warnings
  -h, --help            Show this help
  -v, --version         Show the version

Exit codes:
  0  drawn or checked; warnings, if any, are on stderr
  1  could not read, parse or write
  2  wrong usage
  3  there are warnings (check, or render --strict)
`;

class UsageError extends Error {}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        format: { type: 'string', short: 'f' },
        dark: { type: 'boolean' },
        look: { type: 'string', short: 'l' },
        accent: { type: 'string' },
        highlight: { type: 'string', multiple: true },
        scale: { type: 'string' },
        font: { type: 'string', multiple: true },
        strict: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parse(argv);
  if (values.version) {
    console.log(version);
    return 0;
  }
  if (values.help || argv.length === 0) {
    process.stdout.write(HELP);
    return 0;
  }

  const [command, input, ...extra] = positionals;
  if (command !== 'render' && command !== 'check') throw new UsageError(`Unknown command "${command ?? ''}"`);
  if (!input) throw new UsageError('Missing input file (use - for stdin)');
  if (extra.length) throw new UsageError(`Unexpected argument "${extra[0]}"`);
  const extension = values.output?.toLowerCase().match(/\.(txt|png)$/)?.[1];
  const format = values.format ?? (extension === 'txt' ? 'ascii' : (extension ?? 'svg'));
  if (format !== 'svg' && format !== 'png' && format !== 'ascii') {
    throw new UsageError(`Unknown format "${format}", expected svg, png or ascii`);
  }
  if (format !== 'png' && (values.scale !== undefined || values.font)) throw new UsageError('--scale and --font are for png only');
  const scale = values.scale === undefined ? undefined : Number(values.scale);
  if (scale !== undefined && !(scale > 0 && scale <= 10)) {
    throw new UsageError(`Unknown scale "${values.scale}", expected a number above 0, up to 10`);
  }
  if (command === 'render' && format === 'png' && !values.output && process.stdout.isTTY) {
    throw new UsageError('A png cannot be shown in the terminal, name a file with -o');
  }
  const look = values.look === undefined ? undefined : parseLook(values.look);
  if (values.look !== undefined && !look) {
    throw new UsageError(`Unknown look "${values.look}", expected ${DIAGRAM_LOOKS.join(', ')}`);
  }
  if (values.accent !== undefined && !parseAccent(values.accent)) {
    throw new UsageError(`Unknown accent "${values.accent}", expected a color such as #0f4c81`);
  }

  const source = readFileSync(input === '-' ? 0 : input, 'utf8');
  const name = input === '-' ? 'stdin' : input;
  const result = await renderDiagram(source, { format: format === 'ascii' ? 'ascii' : 'svg', dark: values.dark, look, accent: values.accent, highlight: values.highlight });
  if (!result.ok) {
    console.error(`${name}: error: ${result.error}`);
    return 1;
  }
  for (const w of result.warnings) console.error(`${name}:${w.line}: warning: ${w.message}`);

  const blocked = result.warnings.length > 0 && (command === 'check' || values.strict);
  if (blocked) return 3;
  if (command === 'check') {
    console.log(`${name}: ok (${result.type})`);
    return 0;
  }
  const text = result.output.endsWith('\n') ? result.output : `${result.output}\n`;
  const output = format === 'png' ? await svgToPng(result.output, { scale, fonts: values.font }) : text;
  if (values.output) {
    writeFileSync(values.output, output);
    console.error(`Wrote ${values.output} (${result.type})`);
  } else {
    process.stdout.write(output);
  }
  return 0;
}

// Setting exitCode, unlike process.exit(), lets piped output drain first.
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    const usage = err instanceof UsageError;
    console.error(`merslim: ${err instanceof Error ? err.message : String(err)}`);
    if (usage) console.error('Run "merslim --help" for usage.');
    process.exitCode = usage ? 2 : 1;
  },
);
