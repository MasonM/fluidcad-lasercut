#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { exportFlatSvg } from './export-svg.js';

const USAGE = `Usage: fluidcad-lasercut <entry> [options]

Export a FluidCAD assembly (.assembly.js) or part (.part.js) as a flat 1:1 SVG for laser cutting.

Options:
  -o, --out <path>          Output SVG path (default: <entry>-flat.svg in the entry's directory)
  --init <path>             Path to the project's init.js (auto-discovered upward if omitted)
  --spacing <mm>            Gap between flattened panels in mm (default: 5)
  --stroke-width <mm>       SVG stroke width in mm (default: 0.25)
  --margin <mm>             SVG page margin in mm (default: 5)
  -h, --help                Show this help message
`;

function parsePositiveOrZero(raw: string | undefined, flag: string, allowZero: boolean): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(
      `Invalid ${flag} value "${raw}". Expected a finite number ${allowZero ? '>= 0' : '> 0'}.`,
    );
  }
  return value;
}

function defaultOutputPath(entryPath: string): string {
  const base = basename(entryPath)
    .replace(/\.(assembly|part|fluid)\.[cm]?js$/i, '')
    .replace(/\.[cm]?js$/i, '');
  return resolve(dirname(entryPath), `${base}-flat.svg`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      init: { type: 'string' },
      spacing: { type: 'string' },
      'stroke-width': { type: 'string' },
      margin: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    process.exit(values.help ? 0 : 1);
  }

  if (positionals.length > 1) {
    throw new Error(`Expected a single entry file, got ${positionals.length}.`);
  }

  const entryPath = resolve(positionals[0]);
  const outPath = values.out ? resolve(values.out) : defaultOutputPath(entryPath);

  const result = await exportFlatSvg({
    entry: entryPath,
    initPath: values.init,
    spacing: parsePositiveOrZero(values.spacing, '--spacing', true),
    strokeWidth: parsePositiveOrZero(values['stroke-width'], '--stroke-width', false),
    margin: parsePositiveOrZero(values.margin, '--margin', true),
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
