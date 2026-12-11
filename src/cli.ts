#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { exportFlatSvg, resolveEntry } from './export-svg.js';

const USAGE = `Usage: fluidcad-lasercut [options]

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

function parseLength(raw: string | undefined, flag: string, allowZero: boolean): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(
      `Invalid ${flag} "${raw}". Expected a number of millimetres${allowZero ? ', 0 or more' : ' greater than 0'}.`,
    );
  }
  return value;
}

function modelName(filePath: string): string {
  const base = basename(filePath)
    .replace(/\.(fluid|assembly|part)\.js$/i, '')
    .replace(/\.js$/i, '');
  return base || 'model';
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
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
    process.stdout.write(USAGE);
    process.exit(0);
  }

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument${positionals.length === 1 ? '' : 's'}: ${positionals.join(' ')}. Use --entry <file> (and --workspace <dir>).`,
    );
  }

  const workspace = resolve(values.workspace ?? process.cwd());
  const entryPath = resolveEntry(workspace, values.entry);
  const outPath = values.out
    ? resolve(values.out)
    : resolve(process.cwd(), `${modelName(entryPath)}-flat.svg`);

  const outDir = dirname(outPath);
  if (!existsSync(outDir)) {
    throw new Error(`Output directory does not exist: ${outDir}`);
  }

  const result = await exportFlatSvg({
    workspace,
    entry: entryPath,
    spacing: parseLength(values.spacing, '--spacing', true),
    strokeWidth: parseLength(values['stroke-width'], '--stroke-width', false),
    margin: parseLength(values.margin, '--margin', true),
  });

  writeFileSync(outPath, result.svg, 'utf8');
  console.log(`Wrote ${outPath} (${result.panels.length} panel${result.panels.length === 1 ? '' : 's'})`);
  for (const warning of result.warnings ?? []) {
    console.warn(`Warning: ${warning}`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
