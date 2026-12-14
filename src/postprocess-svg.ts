import type { Svg } from '@svgdotjs/svg.js';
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
  parseFluidCadSvg,
  type ParsedFluidCadPanel,
  type SheetPlacementItem,
} from './svg-compose.js';
import type {
  PanelPlacement,
  ProcessFlatSvgOptions,
  ProcessFlatSvgResult,
  ProcessFlatSvgsByMaterialOptions,
  ProcessFlatSvgsByMaterialResult,
} from './types.js';

interface PanelEntry {
  panel: ParsedFluidCadPanel;
  partId?: string;
  material?: string;
  flipForCut: boolean;
}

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

function extractPanelEntries(svgText: string): {
  root: Svg;
  title?: string;
  entries: PanelEntry[];
} {
  const parsed = parseFluidCadSvg(svgText);
  if (parsed.panels.length === 0) {
    throw new Error('The input SVG has no panels to process.');
  }

  const seenPartIds = new Set<string>();
  const entries: PanelEntry[] = [];
  for (const panel of parsed.panels) {
    const partId = nonEmptyString(panel.properties?.[PART_ID_PROPERTY]);
    if (partId) {
      if (seenPartIds.has(partId)) {
        throw new Error(`Duplicate partId "${partId}" found across multiple panel instances.`);
      }
      seenPartIds.add(partId);
    }
    const material =
      nonEmptyString(panel.properties?.[MATERIAL_PROPERTY]) ?? nonEmptyString(panel.material);
    const flipForCut = panel.properties?.[FLIP_FOR_CUT_PROPERTY] === true;
    entries.push({ panel, partId, material, flipForCut });
  }

  return { root: parsed.root, title: parsed.title, entries };
}

function composeSheet(
  root: Svg,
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
      bounds: entry.panel.localBounds,
      contour:
        entry.partId || !entry.panel.visibleElement
          ? []
          : extractExteriorPolygonFromElement(
              entry.panel.visibleElement,
              root,
              entry.panel.origin,
              entry.panel.localBounds,
            ),
      fixedOrientation: Boolean(entry.partId),
      flipForCut: entry.flipForCut,
    }));

    const { placements } = nestPanels(nestInputs, spacing);

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const placement = placements[i];

      placementItems.push({
        part: entry.panel.part,
        origin: entry.panel.origin,
        bounds: entry.panel.localBounds,
        placement: {
          x: placement.x,
          y: placement.y,
          rotationDegrees: placement.rotationDegrees,
        },
        flipForCut: entry.flipForCut,
      });

      const placedBounds = exactPlacedBounds2D(
        entry.panel.localBounds,
        entry.flipForCut,
        placement.x,
        placement.y,
        placement.rotationDegrees,
      );
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.panel.name,
        instanceId: entry.panel.id,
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
      const bounds = entry.panel.localBounds;
      const width = bounds.maxX - bounds.minX;
      const height = bounds.maxY - bounds.minY;
      const tx = entry.flipForCut ? bounds.maxX : -bounds.minX;
      const ty = cursorY - bounds.minY;

      placementItems.push({
        part: entry.panel.part,
        origin: entry.panel.origin,
        bounds,
        placement: { x: tx, y: ty, rotationDegrees: 0 },
        flipForCut: entry.flipForCut,
      });

      const placedBounds = exactPlacedBounds2D(bounds, entry.flipForCut, tx, ty, 0);
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.panel.name,
        instanceId: entry.panel.id,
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

/**
 * Post-process a flat SVG exported by `fluidcad export svg --plane top --flat`:
 * apply `flipForCut` reflections, stack or nest panels onto a compact 1:1 sheet,
 * and embed `lasercut-panel-offsets` metadata for named `partId` panels.
 */
export function processFlatSvg(
  svgText: string,
  options: ProcessFlatSvgOptions = {},
): ProcessFlatSvgResult {
  const prepared = validateOptions(options);
  const { root, title, entries } = extractPanelEntries(svgText);
  return composeSheet(
    root,
    entries,
    prepared.spacing,
    prepared.pack,
    prepared.svgOpts,
    prepared.title ?? title ?? 'Drawing',
  );
}

/**
 * Post-process a flat SVG exported by `fluidcad export svg --plane top --flat`
 * into one stacked or tightly packed 1:1 sheet per `material` tag
 * (reads `lasercutMaterial` property first, then FluidCAD's `part.material()`,
 * falling back to `'default'` for untagged panels).
 */
export function processFlatSvgsByMaterial(
  svgText: string,
  options: ProcessFlatSvgsByMaterialOptions = {},
): ProcessFlatSvgsByMaterialResult {
  const prepared = validateOptions(options);
  const { root, title, entries } = extractPanelEntries(svgText);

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

  const baseTitle = prepared.title ?? title ?? 'Drawing';
  const sheets: Record<string, ProcessFlatSvgResult> = {};
  for (const [mat, matEntries] of groups) {
    sheets[mat] = composeSheet(
      root,
      matEntries,
      prepared.spacing,
      prepared.pack,
      prepared.svgOpts,
      `${baseTitle} (${mat})`,
    );
  }

  return { sheets };
}
