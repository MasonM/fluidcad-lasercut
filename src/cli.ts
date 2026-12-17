#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_PACK_SPACING, MIN_PACK_SPACING } from './pack.js';
import {
  processFlatManifestFile,
  processFlatManifestFileByMaterial,
  processFlatSvg,
  processFlatSvgsByMaterial,
} from './postprocess-svg.js';

export const USAGE = `Usage: fluidcad-lasercut <input-manifest.json | input.svg> [options]

Post-process a flat-pattern manifest (and its per-part SVGs) exported by
\`fluidcad export svg --flat [--slabs] --manifest\`, or a single flat SVG:
expand part quantities, apply flipForCut reflections, split sheets by material,
nest panels tightly, and record named panel offsets for artwork registration.

Options:
  -o, --out <path>       Output SVG path (defaults to <input>-lasercut.svg in cwd;
                         include {material} in the filename to split into one file per material)
  -p, --pack             Nest panels tightly onto a compact sheet (allows rotation for unnamed panels)
  --spacing <mm>         Gap between panels in mm (default: 5, or ${DEFAULT_PACK_SPACING} with --pack; min ${MIN_PACK_SPACING} with --pack)
  --stroke-width <mm>    Stroke width of visible edges in mm (default: 0.25)
  --margin <mm>          Blank margin around the drawing in mm (default: 5)
  -h, --help             Show this help message
`;

export interface ParsedCliOptions {
  help: boolean;
  input?: string;
  out?: string;
  pack?: boolean;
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

export function svgBaseName(filePath: string): string {
  const base = basename(filePath)
    .replace(/-flat-manifest\.json$/i, '')
    .replace(/-manifest\.json$/i, '')
    .replace(/\.json$/i, '')
    .replace(/-flat\.svg$/i, '')
    .replace(/\.svg$/i, '');
  return base || 'drawing';
}

export function parseCliArgs(argv: readonly string[]): ParsedCliOptions {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      pack: { type: 'boolean', short: 'p', default: false },
      spacing: { type: 'string' },
      'stroke-width': { type: 'string' },
      margin: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  if (positionals.length === 0) {
    throw new Error(
      'Missing input path. Usage: fluidcad-lasercut <input-manifest.json | input.svg> [options]',
    );
  }
  if (positionals.length > 1) {
    throw new Error(
      `Unexpected extra positional argument${positionals.length === 2 ? '' : 's'}: ${positionals.slice(1).join(' ')}.`,
    );
  }

  const spacing = parseLength(values.spacing, '--spacing', true);
  if (values.pack && spacing !== undefined && spacing < MIN_PACK_SPACING) {
    throw new Error(
      `Invalid --spacing "${values.spacing}". Pack spacing must be at least ${MIN_PACK_SPACING} mm.`,
    );
  }

  return {
    help: false,
    input: positionals[0],
    out: values.out,
    pack: values.pack,
    spacing,
    strokeWidth: parseLength(values['stroke-width'], '--stroke-width', false),
    margin: parseLength(values.margin, '--margin', true),
  };
}

export function runCli(argv: readonly string[]): void {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    return;
  }

  const inputPath = resolve(opts.input!);
  if (!existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const isManifest = inputPath.toLowerCase().endsWith('.json');
  const title = svgBaseName(inputPath);
  const processOpts = {
    pack: opts.pack,
    spacing: opts.spacing,
    strokeWidth: opts.strokeWidth,
    margin: opts.margin,
    title,
  };

  if (opts.out?.includes('{material}')) {
    const templatePath = resolve(opts.out);
    const result = isManifest
      ? processFlatManifestFileByMaterial(inputPath, processOpts)
      : processFlatSvgsByMaterial(readFileSync(inputPath, 'utf8'), processOpts);

    for (const [mat, sheet] of Object.entries(result.sheets)) {
      if (mat.includes('/') || mat.includes('\\') || mat === '..' || mat === '.') {
        throw new Error(`Unsafe material name "${mat}" for --out template "${opts.out}".`);
      }
      const outPath = templatePath.replaceAll('{material}', mat);
      const outDir = dirname(outPath);
      if (!existsSync(outDir)) {
        throw new Error(`Output directory does not exist: ${outDir}`);
      }
      writeFileSync(outPath, sheet.svg, 'utf8');
      console.log(
        `Wrote ${outPath} (${sheet.panels.length} panel${sheet.panels.length === 1 ? '' : 's'})`,
      );
    }
    return;
  }

  const outPath = opts.out
    ? resolve(opts.out)
    : resolve(process.cwd(), `${title}-lasercut.svg`);

  const outDir = dirname(outPath);
  if (!existsSync(outDir)) {
    throw new Error(`Output directory does not exist: ${outDir}`);
  }

  const result = isManifest
    ? processFlatManifestFile(inputPath, processOpts)
    : processFlatSvg(readFileSync(inputPath, 'utf8'), processOpts);

  writeFileSync(outPath, result.svg, 'utf8');
  console.log(`Wrote ${outPath} (${result.panels.length} panel${result.panels.length === 1 ? '' : 's'})`);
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
  try {
    runCli(process.argv.slice(2));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
