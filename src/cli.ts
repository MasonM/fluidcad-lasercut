#!/usr/bin/env node
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { exportFlatSvg, resolveEntry } from './export-svg.js';

export const USAGE = `Usage: fluidcad-lasercut [options]

Export a FluidCAD assembly (.assembly.js) or part (.part.js) as a flat 1:1 SVG for laser cutting.

Options:
  -w, --workspace <path>    Workspace directory (defaults to cwd)
  -e, --entry <file>        Entry model file: .part.js, .assembly.js or .fluid.js (auto-detected if only one exists)
  -o, --out <path>          Output file (defaults to <entry>-flat.svg in the current directory)
  --spacing <mm>            Gap between flattened panels in mm (default: 5)
  --stroke-width <mm>       Stroke width of visible edges in mm (default: 0.25)
  --margin <mm>             Blank margin around the drawing in mm (default: 5)
  -h, --help                Show this help message
`;

export interface ParsedCliOptions {
  help: boolean;
  workspace?: string;
  entry?: string;
  out?: string;
  spacing?: number;
  strokeWidth?: number;
  margin?: number;
}

export function parseLength(raw: string | undefined, flag: string, allowZero: boolean): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (trimmed === '' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(
      `Invalid ${flag} "${raw}". Expected a number of millimetres${allowZero ? ', 0 or more' : ' greater than 0'}.`,
    );
  }
  return value;
}

export function modelName(filePath: string): string {
  const base = basename(filePath)
    .replace(/\.(fluid|assembly|part)\.js$/i, '')
    .replace(/\.js$/i, '');
  return base || 'model';
}

export function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      workspace: { type: 'string', short: 'w' },
      entry: { type: 'string', short: 'e' },
      out: { type: 'string', short: 'o' },
      spacing: { type: 'string' },
      'stroke-width': { type: 'string' },
      margin: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument${positionals.length === 1 ? '' : 's'}: ${positionals.join(' ')}. Use --entry <file> (and --workspace <dir>).`,
    );
  }

  return {
    help: false,
    workspace: values.workspace,
    entry: values.entry,
    out: values.out,
    spacing: parseLength(values.spacing, '--spacing', true),
    strokeWidth: parseLength(values['stroke-width'], '--stroke-width', false),
    margin: parseLength(values.margin, '--margin', true),
  };
}

export async function runCli(argv: readonly string[]): Promise<void> {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const workspace = resolve(opts.workspace ?? process.cwd());
  const entryPath = resolveEntry(workspace, opts.entry);
  const outPath = opts.out
    ? resolve(opts.out)
    : resolve(process.cwd(), `${modelName(entryPath)}-flat.svg`);

  const outDir = dirname(outPath);
  if (!existsSync(outDir)) {
    throw new Error(`Output directory does not exist: ${outDir}`);
  }

  const result = await exportFlatSvg({
    workspace,
    entry: entryPath,
    spacing: opts.spacing,
    strokeWidth: opts.strokeWidth,
    margin: opts.margin,
  });

  writeFileSync(outPath, result.svg, 'utf8');
  console.log(`Wrote ${outPath} (${result.panels.length} panel${result.panels.length === 1 ? '' : 's'})`);
  for (const warning of result.warnings ?? []) {
    console.warn(`Warning: ${warning}`);
  }
}

function isDirectExecution(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exit(1);
  });
}
