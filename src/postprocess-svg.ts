import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  DEFAULT_PACK_SPACING,
  exactPlacedBounds2D,
  extractExteriorPolygonFromElement,
  injectPanelOffsets,
  MIN_PACK_SPACING,
  nestPanels,
  roundOffset,
  type NestItemInput,
} from './pack.js';
import { FLIP_FOR_CUT_PROPERTY, MATERIAL_PROPERTY, PART_ID_PROPERTY } from './helpers.js';
import {
  composeSheetSvg,
  parseFlatSvg,
  type ParsedFlatSvg,
  type SheetPlacementItem,
} from './svg-compose.js';
import type {
  FlatManifest,
  PanelPlacement,
  ProcessFlatSvgOptions,
  ProcessFlatSvgResult,
  ProcessFlatSvgsByMaterialOptions,
  ProcessFlatSvgsByMaterialResult,
} from './types.js';

interface PanelEntry {
  name: string;
  instanceId?: string;
  parsed: ParsedFlatSvg;
  partId?: string;
  material?: string;
  flipForCut: boolean;
}

export type PartSvgSource = Record<string, string> | ((file: string) => string);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function validateOptions(options: ProcessFlatSvgOptions): {
  pack: boolean;
  spacing: number;
  svgOpts: { strokeWidth?: number; margin?: number };
  title?: string;
} {
  const pack = options.pack ?? false;
  const spacing = options.spacing ?? (pack ? DEFAULT_PACK_SPACING : 5);
  if (pack) {
    if (!Number.isFinite(spacing) || spacing < MIN_PACK_SPACING) {
      throw new Error(`Pack spacing must be at least ${MIN_PACK_SPACING} mm, got ${spacing}.`);
    }
  } else if (!Number.isFinite(spacing) || spacing < 0) {
    throw new Error(`spacing must be a non-negative finite number, got ${spacing}.`);
  }

  return {
    pack,
    spacing,
    svgOpts: {
      ...(options.strokeWidth !== undefined ? { strokeWidth: options.strokeWidth } : {}),
      ...(options.margin !== undefined ? { margin: options.margin } : {}),
    },
    title: options.title,
  };
}

function resolveSvgText(source: PartSvgSource, file: string): string {
  const text = typeof source === 'function' ? source(file) : source[file];
  if (typeof text !== 'string') {
    throw new Error(`Flat SVG file "${file}" referenced by manifest was not found.`);
  }
  return text;
}

function extractEntriesFromManifest(
  manifest: FlatManifest,
  partSvgs: PartSvgSource,
): PanelEntry[] {
  if (!manifest || !Array.isArray(manifest.parts)) {
    throw new Error('Invalid flat manifest: missing parts array.');
  }
  if (manifest.parts.length === 0) {
    throw new Error('The flat manifest has no panels to process.');
  }

  const seenPartIds = new Set<string>();
  const entries: PanelEntry[] = [];

  for (const part of manifest.parts) {
    const quantity = part.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error(`Invalid quantity ${quantity} for part "${part.part}".`);
    }
    const svgText = resolveSvgText(partSvgs, part.file);
    const parsed = parseFlatSvg(svgText, part.origin);
    if (!parsed) {
      continue;
    }

    const partId = nonEmptyString(part.properties?.[PART_ID_PROPERTY]);
    const material =
      nonEmptyString(part.properties?.[MATERIAL_PROPERTY]) ?? nonEmptyString(part.material);
    const flipForCut = part.properties?.[FLIP_FOR_CUT_PROPERTY] === true;

    for (let k = 0; k < quantity; k++) {
      if (partId) {
        if (seenPartIds.has(partId)) {
          throw new Error(`Duplicate partId "${partId}" found across multiple panel instances.`);
        }
        seenPartIds.add(partId);
      }
      const inst = part.instances?.[k];
      const name = inst?.name ?? (quantity > 1 ? `${part.part} #${k + 1}` : part.part);
      entries.push({
        name,
        ...(inst?.id ? { instanceId: inst.id } : {}),
        parsed,
        partId,
        material,
        flipForCut,
      });
    }
  }

  if (entries.length === 0) {
    throw new Error('The flat manifest has no panels to process.');
  }

  return entries;
}

function composeSheet(
  entries: readonly PanelEntry[],
  spacing: number,
  pack: boolean,
  svgOpts: { strokeWidth?: number; margin?: number },
  title: string,
): ProcessFlatSvgResult {
  const panels: PanelPlacement[] = [];
  const placementItems: SheetPlacementItem[] = [];
  const rawOffsets: Record<string, [number, number]> = {};
  const namedTxTy: Array<{ partId: string; x: number; y: number }> = [];
  let sheetTop = -Infinity;

  if (pack && entries.length > 0) {
    const nestInputs: NestItemInput[] = entries.map((entry) => ({
      bounds: entry.parsed.localBounds,
      contour:
        entry.partId || entry.parsed.cutElements.length === 0
          ? []
          : extractExteriorPolygonFromElement(
              entry.parsed.cutElements,
              entry.parsed.root,
              entry.parsed.origin,
              entry.parsed.localBounds,
            ),
      fixedOrientation: Boolean(entry.partId),
      flipForCut: entry.flipForCut,
    }));

    const { placements } = nestPanels(nestInputs, spacing);

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const placement = placements[i];

      const placedBounds =
        entry.partId || Math.abs(placement.rotationDegrees % 90) < 1e-6
          ? exactPlacedBounds2D(
              entry.parsed.localBounds,
              entry.flipForCut,
              placement.x,
              placement.y,
              placement.rotationDegrees,
            )
          : placement.placedBounds;

      placementItems.push({
        part: entry.parsed.part,
        origin: entry.parsed.origin,
        bounds: entry.parsed.localBounds,
        placement: {
          x: placement.x,
          y: placement.y,
          rotationDegrees: placement.rotationDegrees,
        },
        placedBounds,
        flipForCut: entry.flipForCut,
      });

      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.name,
        ...(entry.instanceId ? { instanceId: entry.instanceId } : {}),
        ...(entry.partId ? { partId: entry.partId } : {}),
        x: roundOffset(placedBounds.minX),
        y: roundOffset(placedBounds.minY),
        width: roundOffset(placedBounds.maxX - placedBounds.minX),
        height: roundOffset(placedBounds.maxY - placedBounds.minY),
        ...(placement.rotationDegrees !== 0 ? { rotation: placement.rotationDegrees } : {}),
        ...(entry.flipForCut ? { flipped: true } : {}),
      });

      if (entry.partId) {
        namedTxTy.push({
          partId: entry.partId,
          x: placement.x,
          y: placement.y,
        });
      }
    }
  } else {
    let cursorY = 0;
    for (const entry of entries) {
      const bounds = entry.parsed.localBounds;
      const width = bounds.maxX - bounds.minX;
      const height = bounds.maxY - bounds.minY;
      const tx = entry.flipForCut ? bounds.maxX : -bounds.minX;
      const ty = cursorY - bounds.minY;

      placementItems.push({
        part: entry.parsed.part,
        origin: entry.parsed.origin,
        bounds,
        placement: { x: tx, y: ty, rotationDegrees: 0 },
        flipForCut: entry.flipForCut,
      });

      const placedBounds = exactPlacedBounds2D(bounds, entry.flipForCut, tx, ty, 0);
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.name,
        ...(entry.instanceId ? { instanceId: entry.instanceId } : {}),
        ...(entry.partId ? { partId: entry.partId } : {}),
        x: 0,
        y: roundOffset(cursorY),
        width: roundOffset(width),
        height: roundOffset(height),
        ...(entry.flipForCut ? { flipped: true } : {}),
      });

      if (entry.partId) {
        namedTxTy.push({
          partId: entry.partId,
          x: tx,
          y: ty,
        });
      }

      cursorY += height + spacing;
    }
  }

  for (const named of namedTxTy.sort((a, b) => a.partId.localeCompare(b.partId))) {
    // SvgWriter writes (x, sheetTop - y). A panel-local point (x_local, y_local)
    // (or (-x_local, y_local) when flipped) maps to (±x_local + named.x, -y_local + (sheetTop - named.y)),
    // so the offset from panel-local SVG coordinates (±x_local, -y_local) is [named.x, sheetTop - named.y].
    rawOffsets[named.partId] = [roundOffset(named.x), roundOffset(sheetTop - named.y)];
  }

  const rawSvg = composeSheetSvg(placementItems, { title, ...svgOpts });
  const hasOffsets = Object.keys(rawOffsets).length > 0;
  const svg = hasOffsets ? injectPanelOffsets(rawSvg, rawOffsets) : rawSvg;

  return {
    svg,
    panels,
    ...(hasOffsets ? { offsets: rawOffsets } : {}),
  };
}

function splitAndComposeByMaterial(
  entries: readonly PanelEntry[],
  prepared: ReturnType<typeof validateOptions>,
  baseTitle: string,
): ProcessFlatSvgsByMaterialResult {
  const groups = new Map<string, PanelEntry[]>();
  for (const entry of entries) {
    const mat = entry.material ?? 'default';
    let list = groups.get(mat);
    if (!list) {
      list = [];
      groups.set(mat, list);
    }
    list.push(entry);
  }

  const sheets: Record<string, ProcessFlatSvgResult> = {};
  for (const [mat, matEntries] of groups) {
    sheets[mat] = composeSheet(
      matEntries,
      prepared.spacing,
      prepared.pack,
      prepared.svgOpts,
      `${baseTitle} (${mat})`,
    );
  }

  return { sheets };
}

function readManifestFromDisk(manifestPath: string): {
  manifest: FlatManifest;
  readPartSvg: (file: string) => string;
} {
  const absPath = resolve(manifestPath);
  if (!existsSync(absPath)) {
    throw new Error(`Input manifest not found: ${absPath}`);
  }
  const manifest = JSON.parse(readFileSync(absPath, 'utf8')) as FlatManifest;
  const baseDir = dirname(absPath);
  return {
    manifest,
    readPartSvg: (file: string) => {
      const svgPath = resolve(baseDir, file);
      if (!existsSync(svgPath)) {
        throw new Error(`Flat SVG file "${file}" referenced by ${absPath} not found at ${svgPath}`);
      }
      return readFileSync(svgPath, 'utf8');
    },
  };
}

/**
 * Post-process a FluidCAD flat manifest (`fluidcad export svg --flat [--slabs] --manifest`)
 * and its per-part flat SVGs into one stacked or tightly packed 1:1 cut sheet.
 */
export function processFlatManifest(
  manifest: FlatManifest,
  partSvgs: PartSvgSource,
  options: ProcessFlatSvgOptions = {},
): ProcessFlatSvgResult {
  const prepared = validateOptions(options);
  const entries = extractEntriesFromManifest(manifest, partSvgs);
  return composeSheet(
    entries,
    prepared.spacing,
    prepared.pack,
    prepared.svgOpts,
    prepared.title ?? 'Drawing',
  );
}

/**
 * Post-process a FluidCAD flat manifest into one stacked or tightly packed 1:1 sheet per
 * `material` tag (`lasercutMaterial` property first, then FluidCAD's `part.material()`,
 * falling back to `'default'` for untagged panels).
 */
export function processFlatManifestByMaterial(
  manifest: FlatManifest,
  partSvgs: PartSvgSource,
  options: ProcessFlatSvgsByMaterialOptions = {},
): ProcessFlatSvgsByMaterialResult {
  const prepared = validateOptions(options);
  const entries = extractEntriesFromManifest(manifest, partSvgs);
  return splitAndComposeByMaterial(entries, prepared, prepared.title ?? 'Drawing');
}

/** Read a FluidCAD flat manifest JSON file and its referenced per-part SVGs from disk and compose one sheet. */
export function processFlatManifestFile(
  manifestPath: string,
  options: ProcessFlatSvgOptions = {},
): ProcessFlatSvgResult {
  const { manifest, readPartSvg } = readManifestFromDisk(manifestPath);
  return processFlatManifest(manifest, readPartSvg, options);
}

/** Read a FluidCAD flat manifest JSON file and its referenced per-part SVGs from disk and split one sheet per material. */
export function processFlatManifestFileByMaterial(
  manifestPath: string,
  options: ProcessFlatSvgsByMaterialOptions = {},
): ProcessFlatSvgsByMaterialResult {
  const { manifest, readPartSvg } = readManifestFromDisk(manifestPath);
  return processFlatManifestByMaterial(manifest, readPartSvg, options);
}

/**
 * Post-process a single flat SVG exported by `fluidcad export svg --flat [--slabs]`
 * into a 1:1 cut sheet.
 */
export function processFlatSvg(
  svgText: string,
  options: ProcessFlatSvgOptions = {},
): ProcessFlatSvgResult {
  const prepared = validateOptions(options);
  const parsed = parseFlatSvg(svgText);
  if (!parsed) {
    throw new Error('The input SVG has no panels to process.');
  }
  const title = prepared.title ?? parsed.title ?? 'Drawing';
  const entry: PanelEntry = {
    name: parsed.title ?? 'Drawing',
    parsed,
    flipForCut: false,
  };
  return composeSheet([entry], prepared.spacing, prepared.pack, prepared.svgOpts, title);
}

/** Post-process a single flat SVG into a single-material sheet map (`default`). */
export function processFlatSvgsByMaterial(
  svgText: string,
  options: ProcessFlatSvgsByMaterialOptions = {},
): ProcessFlatSvgsByMaterialResult {
  const prepared = validateOptions(options);
  const parsed = parseFlatSvg(svgText);
  if (!parsed) {
    throw new Error('The input SVG has no panels to process.');
  }
  const title = prepared.title ?? parsed.title ?? 'Drawing';
  const entry: PanelEntry = {
    name: parsed.title ?? 'Drawing',
    parsed,
    flipForCut: false,
  };
  return splitAndComposeByMaterial([entry], prepared, title);
}
