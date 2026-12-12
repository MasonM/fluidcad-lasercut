import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { FluidCadServer, LocalSceneHost, type SceneRenderedData } from 'fluidcad/server/api';
import { getBendTracker, withFlatExportContext, type BendTracker } from './context.js';
import {
  DEFAULT_PACK_SPACING,
  exactPlacedBounds2D,
  extractExteriorPolygon,
  injectPanelOffsets,
  MIN_PACK_SPACING,
  nestPanels,
  roundOffset,
  type Bounds3D,
  type NestItemInput,
} from './pack.js';
import { FLIP_FOR_CUT_PROPERTY, MATERIAL_PROPERTY, PART_ID_PROPERTY } from './panel.js';
import { composeSheetSvg, parsePartSvg, type ParsedPartSvg, type SheetPlacementItem } from './svg-compose.js';
import type {
  ExportFlatSvgOptions,
  ExportFlatSvgResult,
  ExportFlatSvgsByMaterialOptions,
  ExportFlatSvgsByMaterialResult,
  PanelPlacement,
} from './types.js';

const SCRIPT_SUFFIXES = ['.part.js', '.assembly.js', '.fluid.js'] as const;

/** Default minimum overlap volume in mm³ treated as a fatal assembly clash during export. */
export const DEFAULT_INTERFERENCE_TOLERANCE = 0.01;

/**
 * Resolve the entry model file within `workspace`: use `override` if provided
 * (resolved relative to `workspace`), else auto-detect the sole `.part.js`,
 * `.assembly.js`, or `.fluid.js` file — matching FluidCAD's CLI behavior.
 */
export function resolveEntry(workspace: string, override?: string): string {
  const absWorkspace = resolve(workspace);
  if (override) {
    const abs = resolve(absWorkspace, override);
    if (!existsSync(abs)) {
      throw new Error(`Entry file not found: ${abs}`);
    }
    return abs;
  }
  const candidates = readdirSync(absWorkspace).filter((f) =>
    SCRIPT_SUFFIXES.some((suffix) => f.endsWith(suffix)),
  );
  if (candidates.length === 0) {
    throw new Error(
      'No .part.js, .assembly.js or .fluid.js files found in the workspace. Pass --entry to specify one.',
    );
  }
  if (candidates.length > 1) {
    throw new Error(
      `Multiple model files found: ${candidates.join(', ')}. Pass --entry to choose one.`,
    );
  }
  return resolve(absWorkspace, candidates[0]);
}

function assertRenderedOk(server: FluidCadServer, rendered: SceneRenderedData | null): SceneRenderedData {
  if (!rendered) {
    const compileErr = server.getCompileError();
    if (compileErr) {
      throw new Error(`FluidCAD model failed to compile: ${compileErr.message}`);
    }
    throw new Error(server.describeMissingEngine() ?? 'FluidCAD did not render a scene.');
  }
  if (rendered.objectErrors.length > 0) {
    const lines = rendered.objectErrors.map((e) => `${e.name}: ${e.message}`);
    throw new Error(`FluidCAD model failed to build:\n  - ${lines.join('\n  - ')}`);
  }
  return rendered;
}

function assertNoInterference(server: FluidCadServer, tolerance: number): void {
  const outcome = server.interfere({ tolerance });
  if (outcome.kind === 'refused') {
    throw new Error(`Assembly interference check failed: ${outcome.reason}`);
  }

  const { report } = outcome;
  if (report.clashes.length === 0 && report.failed.length === 0) {
    return;
  }

  const nameByInstanceId = new Map(
    server.getRenderedInstances().map((inst) => [inst.instanceId, inst.name]),
  );
  const labelFor = (body: { instanceId?: string; part: string | null; sceneObjectName: string }) =>
    (body.instanceId ? nameByInstanceId.get(body.instanceId) : undefined) ??
    body.part ??
    body.sceneObjectName;

  const lines: string[] = [];
  for (const clash of report.clashes) {
    lines.push(
      `  - ${labelFor(clash.a)} <-> ${labelFor(clash.b)} (${clash.volume.toFixed(4)} ${report.unit}³)`,
    );
  }
  for (const fail of report.failed) {
    lines.push(`  - ${labelFor(fail.a)} <-> ${labelFor(fail.b)} (check failed: ${fail.message})`);
  }

  const parts: string[] = [];
  if (report.clashes.length > 0) {
    parts.push(`${report.clashes.length} clash${report.clashes.length === 1 ? '' : 'es'}`);
  }
  if (report.failed.length > 0) {
    parts.push(`${report.failed.length} failed check${report.failed.length === 1 ? '' : 's'}`);
  }
  throw new Error(
    `Assembly has overlapping geometry (${parts.join(', ')}, tolerance ${report.tolerance} ${report.unit}³):\n${lines.join('\n')}`,
  );
}

function measureShapeBounds(server: FluidCadServer, shapeIds: readonly string[]): Bounds3D | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;

  for (const shapeId of shapeIds) {
    const props = server.getShapeProperties(shapeId);
    if (!props?.boundingBox) {
      continue;
    }
    found = true;
    minX = Math.min(minX, props.boundingBox.min.x);
    minY = Math.min(minY, props.boundingBox.min.y);
    minZ = Math.min(minZ, props.boundingBox.min.z);
    maxX = Math.max(maxX, props.boundingBox.max.x);
    maxY = Math.max(maxY, props.boundingBox.max.y);
    maxZ = Math.max(maxZ, props.boundingBox.max.z);
  }

  return found ? { minX, minY, minZ, maxX, maxY, maxZ } : null;
}

interface SolidEntry {
  instanceId: string;
  name: string;
  partName: string;
  fluidPartId: string;
  bounds: Bounds3D;
  shapeIds: string[];
  partId?: string;
  material?: string;
  flipForCut: boolean;
}

interface CachedPartProjection {
  svgText: string;
  parsed: ParsedPartSvg;
  contour?: ReturnType<typeof extractExteriorPolygon>;
  warnings: string[];
}

class PartProjectionCache {
  private readonly cache = new Map<string, CachedPartProjection>();

  get(server: FluidCadServer, entry: SolidEntry): CachedPartProjection {
    let cached = this.cache.get(entry.fluidPartId);
    if (!cached) {
      const outcome = server.exportShapes(entry.shapeIds, {
        format: 'svg',
        plane: 'top',
        svg: { margin: 0 },
      });
      if (!outcome || 'reason' in outcome) {
        throw new Error(
          `FluidCAD SVG export failed for "${entry.name}": ${outcome?.reason ?? 'no shapes rendered'}`,
        );
      }
      const svgText =
        typeof outcome.data === 'string' ? outcome.data : Buffer.from(outcome.data).toString('utf8');
      cached = {
        svgText,
        parsed: parsePartSvg(svgText),
        warnings: outcome.warnings ? [...outcome.warnings] : [],
      };
      this.cache.set(entry.fluidPartId, cached);
    }
    return cached;
  }

  getContour(server: FluidCadServer, entry: SolidEntry): ReturnType<typeof extractExteriorPolygon> {
    const proj = this.get(server, entry);
    if (!proj.contour) {
      proj.contour = extractExteriorPolygon(proj.svgText, entry.bounds);
    }
    return proj.contour;
  }
}

function collectSolidEntries(server: FluidCadServer): SolidEntry[] {
  const instances = server.getRenderedInstances();
  if (instances.length === 0) {
    throw new Error('The assembly has no part instances to export.');
  }

  const partInfoById = new Map<string, { bounds: Bounds3D; shapeIds: string[] } | null>();
  const seenPartIds = new Set<string>();
  const solidEntries: SolidEntry[] = [];

  for (const inst of instances) {
    const rawPartId = inst.properties?.[PART_ID_PROPERTY];
    const partId = typeof rawPartId === 'string' && rawPartId !== '' ? rawPartId : undefined;
    if (partId) {
      if (seenPartIds.has(partId)) {
        throw new Error(`Duplicate partId "${partId}" found across multiple panel instances.`);
      }
      seenPartIds.add(partId);
    }
    const rawMaterial = inst.properties?.[MATERIAL_PROPERTY];
    const material = typeof rawMaterial === 'string' && rawMaterial !== '' ? rawMaterial : undefined;
    const flipForCut = inst.properties?.[FLIP_FOR_CUT_PROPERTY] === true;

    let info = partInfoById.get(inst.partId);
    if (info === undefined) {
      const partProps = server.getPartProperties(inst.partId);
      const bounds = partProps ? measureShapeBounds(server, partProps.shapeIds) : null;
      info = partProps && bounds ? { bounds, shapeIds: partProps.shapeIds } : null;
      partInfoById.set(inst.partId, info);
    }

    if (!info) {
      continue;
    }

    solidEntries.push({
      instanceId: inst.instanceId,
      name: inst.name,
      partName: inst.partName,
      fluidPartId: inst.partId,
      bounds: info.bounds,
      shapeIds: info.shapeIds,
      partId,
      material,
      flipForCut,
    });
  }

  return solidEntries;
}

function composeSheetFromEntries(
  server: FluidCadServer,
  cache: PartProjectionCache,
  solidEntries: readonly SolidEntry[],
  spacing: number,
  pack: boolean,
  svgOpts: { strokeWidth?: number; margin?: number },
  title: string,
  fileName: string,
): ExportFlatSvgResult {
  const panels: PanelPlacement[] = [];
  const placementItems: SheetPlacementItem[] = [];
  const rawOffsets: Record<string, [number, number]> = {};
  const namedTxTy: Array<{ partId: string; x: number; y: number }> = [];
  const warnings = new Set<string>();
  let sheetTop = -Infinity;

  if (pack && solidEntries.length > 0) {
    const nestInputs: NestItemInput[] = solidEntries.map((entry) => ({
      bounds: entry.bounds,
      contour: entry.partId ? [] : cache.getContour(server, entry),
      fixedOrientation: Boolean(entry.partId),
      flipForCut: entry.flipForCut,
    }));

    const { placements } = nestPanels(nestInputs, spacing);

    for (let i = 0; i < solidEntries.length; i++) {
      const entry = solidEntries[i];
      const placement = placements[i];
      const proj = cache.get(server, entry);
      for (const w of proj.warnings) warnings.add(w);

      placementItems.push({
        part: proj.parsed,
        bounds: entry.bounds,
        placement: {
          x: placement.x,
          y: placement.y,
          rotationDegrees: placement.rotationDegrees,
        },
        flipForCut: entry.flipForCut,
      });

      const placedBounds = exactPlacedBounds2D(
        entry.bounds,
        entry.flipForCut,
        placement.x,
        placement.y,
        placement.rotationDegrees,
      );
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.name,
        instanceId: entry.instanceId,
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
    for (const entry of solidEntries) {
      const proj = cache.get(server, entry);
      for (const w of proj.warnings) warnings.add(w);

      const width = entry.bounds.maxX - entry.bounds.minX;
      const height = entry.bounds.maxY - entry.bounds.minY;
      const tx = entry.flipForCut ? entry.bounds.maxX : -entry.bounds.minX;
      const ty = cursorY - entry.bounds.minY;

      placementItems.push({
        part: proj.parsed,
        bounds: entry.bounds,
        placement: { x: tx, y: ty, rotationDegrees: 0 },
        flipForCut: entry.flipForCut,
      });

      const placedBounds = exactPlacedBounds2D(entry.bounds, entry.flipForCut, tx, ty, 0);
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.name,
        instanceId: entry.instanceId,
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
  const warningList = [...warnings];

  return {
    svg,
    fileName,
    panels,
    ...(hasOffsets ? { offsets: rawOffsets } : {}),
    ...(warningList.length > 0 ? { warnings: warningList } : {}),
  };
}

interface PreparedExportOptions {
  workspacePath: string;
  entryPath: string;
  pack: boolean;
  spacing: number;
  checkInterference: boolean;
  interferenceTolerance: number;
  svgOpts: { strokeWidth?: number; margin?: number };
  baseTitle: string;
}

function validateCommonOptions(
  options: ExportFlatSvgOptions,
): PreparedExportOptions {
  const workspacePath = resolve(options.workspace ?? process.cwd());
  const entryPath = resolveEntry(workspacePath, options.entry);

  const pack = options.pack ?? false;
  const spacing = options.spacing ?? (pack ? DEFAULT_PACK_SPACING : 5);
  if (pack) {
    if (!Number.isFinite(spacing) || spacing < MIN_PACK_SPACING) {
      throw new Error(`Pack spacing must be at least ${MIN_PACK_SPACING} mm, got ${spacing}.`);
    }
  } else if (!Number.isFinite(spacing) || spacing < 0) {
    throw new Error(`spacing must be a non-negative finite number, got ${spacing}.`);
  }

  const checkInterference = options.checkInterference ?? true;
  const interferenceTolerance = options.interferenceTolerance ?? DEFAULT_INTERFERENCE_TOLERANCE;
  if (!Number.isFinite(interferenceTolerance) || interferenceTolerance < 0) {
    throw new Error(
      `interferenceTolerance must be a non-negative finite number, got ${interferenceTolerance}.`,
    );
  }

  const svgOpts = {
    ...(options.strokeWidth !== undefined ? { strokeWidth: options.strokeWidth } : {}),
    ...(options.margin !== undefined ? { margin: options.margin } : {}),
  };

  const baseTitle =
    basename(entryPath)
      .replace(/\.(fluid|assembly|part)\.js$/i, '')
      .replace(/\.js$/i, '') || 'Drawing';

  return {
    workspacePath,
    entryPath,
    pack,
    spacing,
    checkInterference,
    interferenceTolerance,
    svgOpts,
    baseTitle,
  };
}

type PreparedModel =
  | {
      kind: 'assembly';
      server: FluidCadServer;
      solidEntries: SolidEntry[];
      cache: PartProjectionCache;
    }
  | {
      kind: 'bare-part';
      server: FluidCadServer;
      partName?: string;
    };

async function withPreparedModel<T>(
  prepared: PreparedExportOptions,
  fn: (model: PreparedModel) => T | Promise<T>,
): Promise<T> {
  const host = new LocalSceneHost(undefined, { linkEngine: false });
  const server = new FluidCadServer(host);
  const sessionsToDestroy = new Set<string>();

  try {
    await server.init(prepared.workspacePath);
    const missing = server.describeMissingEngine();
    if (missing) {
      throw new Error(missing);
    }

    const renderEntry = async (unbend: boolean, onlyPartNames?: ReadonlySet<string>) => {
      let bends: BendTracker = { encountered: false, partNames: new Set(), hasUnnamed: false };
      const rendered = await withFlatExportContext(
        { flatExport: true, unbend, onlyPartNames },
        async () => {
          const result = assertRenderedOk(server, await server.processFile(prepared.entryPath, true));
          bends = getBendTracker();
          return result;
        },
      );
      if (server.getCurrentFileName()) {
        sessionsToDestroy.add(server.getCurrentFileName());
      }
      return { rendered, bends };
    };

    const cache = new PartProjectionCache();
    let rendered: SceneRenderedData;
    let solidEntriesOverride: SolidEntry[] | null = null;

    if (prepared.checkInterference) {
      const checkPass = await renderEntry(false);
      rendered = checkPass.rendered;
      if (rendered.sceneKind === 'assembly') {
        assertNoInterference(server, prepared.interferenceTolerance);
      }
      if (checkPass.bends.encountered) {
        if (
          rendered.sceneKind === 'assembly' &&
          !checkPass.bends.hasUnnamed &&
          checkPass.bends.partNames.size > 0
        ) {
          // Project all unbent parts directly from the check pass, then rebuild ONLY the bent
          // part(s) flat so we don't pay for rebuilding every unbent panel a second time.
          const allEntries = collectSolidEntries(server);
          for (const entry of allEntries) {
            if (!checkPass.bends.partNames.has(entry.partName)) {
              cache.get(server, entry);
            }
          }
          await renderEntry(true, checkPass.bends.partNames);
          const unbentByInstanceId = new Map(
            collectSolidEntries(server).map((e) => [e.instanceId, e]),
          );
          solidEntriesOverride = allEntries.map((entry) => {
            if (!checkPass.bends.partNames.has(entry.partName)) {
              return entry;
            }
            const unbent = unbentByInstanceId.get(entry.instanceId);
            if (!unbent) {
              throw new Error(`Failed to rebuild unbent geometry for "${entry.name}".`);
            }
            cache.get(server, unbent);
            return unbent;
          });
        } else {
          rendered = (await renderEntry(true)).rendered;
        }
      }
    } else {
      rendered = (await renderEntry(true)).rendered;
    }

    if (rendered.sceneKind === 'assembly') {
      const solidEntries = solidEntriesOverride ?? collectSolidEntries(server);
      return await fn({
        kind: 'assembly',
        server,
        solidEntries,
        cache,
      });
    }

    // For a .part.js file exporting part() definitions, render through an in-memory assembly so
    // instances carry material, partId, and flipForCut metadata consistently and can be packed
    // or split by material with the exact same pipeline.
    const partRows = rendered.result.filter(
      (row: { type?: string; parentId?: string | null }) => row?.type === 'part' && !row.parentId,
    );
    const hasLasercutMetadata = (rendered.properties ?? []).some(
      (p) =>
        p.name === PART_ID_PROPERTY ||
        p.name === FLIP_FOR_CUT_PROPERTY ||
        p.name === MATERIAL_PROPERTY,
    );
    if (partRows.length >= 1) {
      const virtualAsmPath = resolve(
        dirname(prepared.entryPath),
        '__fluidcad_lasercut_flat__.assembly.js',
      );
      const virtualCode = [
        `import { insert } from 'fluidcad/core';`,
        `import * as parts from ${JSON.stringify(prepared.entryPath)};`,
        `for (const [k, v] of Object.entries(parts)) {`,
        `  if (k !== 'default' && v && typeof v === 'object' && v.getType?.() === 'part-definition') {`,
        `    insert(v).grounded();`,
        `  }`,
        `}`,
      ].join('\n');

      await withFlatExportContext({ flatExport: true, unbend: true }, async () => {
        assertRenderedOk(server, await server.updateLiveCode(virtualAsmPath, virtualCode));
      });
      if (server.getCurrentFileName()) {
        sessionsToDestroy.add(server.getCurrentFileName());
      }
      if (server.getRenderedInstances().length > 0) {
        const solidEntries = collectSolidEntries(server);
        return await fn({
          kind: 'assembly',
          server,
          solidEntries,
          cache: new PartProjectionCache(),
        });
      }
      if (hasLasercutMetadata) {
        throw new Error(
          'Export your part() definition (e.g. `export const panel = part(...)`) to use material, partId, or flipForCut in a .part.js file.',
        );
      }
      await renderEntry(true);
    }

    return await fn({
      kind: 'bare-part',
      server,
      partName: partRows[0]?.name,
    });
  } finally {
    for (const session of sessionsToDestroy) {
      server.destroySession(session);
    }
    server.closeCurrentFile();
    await host.server?.close();
  }
}

function exportBarePart(
  server: FluidCadServer,
  svgOpts: { strokeWidth?: number; margin?: number },
  partName?: string,
): ExportFlatSvgResult {
  const shapeIds = (server.getShapesList()?.shapes ?? [])
    .filter((s) => s.kind === 'solid')
    .map((s) => s.shapeId);
  if (shapeIds.length === 0) {
    throw new Error('The model has no solid panels to export.');
  }

  const exported = server.exportShapes('all', { format: 'svg', plane: 'top', svg: svgOpts });
  if (!exported || 'reason' in exported) {
    throw new Error(`FluidCAD SVG export failed: ${exported?.reason ?? 'no shapes rendered'}`);
  }

  const bounds = measureShapeBounds(server, shapeIds);
  const panels: PanelPlacement[] = bounds
    ? [
        {
          name: partName ?? exported.fileName,
          x: bounds.minX,
          y: bounds.minY,
          width: bounds.maxX - bounds.minX,
          height: bounds.maxY - bounds.minY,
        },
      ]
    : [];

  return {
    svg: typeof exported.data === 'string' ? exported.data : Buffer.from(exported.data).toString('utf8'),
    fileName: exported.fileName,
    panels,
    ...(exported.warnings ? { warnings: exported.warnings } : {}),
  };
}

/**
 * Evaluate a FluidCAD `.assembly.js` or `.part.js` entry file in `workspace`,
 * verify 3D assembly clearances (unless `checkInterference` is false),
 * lay every matching panel instance flat on the XY plane, and export a 1:1 SVG drawing.
 */
export async function exportFlatSvg(options: ExportFlatSvgOptions = {}): Promise<ExportFlatSvgResult> {
  const prepared = validateCommonOptions(options);

  return withPreparedModel(prepared, (model) => {
    if (model.kind === 'bare-part') {
      return exportBarePart(model.server, prepared.svgOpts, model.partName);
    }

    if (model.solidEntries.length === 0) {
      throw new Error('The assembly has no solid panels to export.');
    }

    return composeSheetFromEntries(
      model.server,
      model.cache,
      model.solidEntries,
      prepared.spacing,
      prepared.pack,
      prepared.svgOpts,
      prepared.baseTitle,
      `${prepared.baseTitle}-top.svg`,
    );
  });
}

/**
 * Render a FluidCAD `.assembly.js` or `.part.js` entry file **once**, verify 3D assembly
 * clearances once, and export one flat (or packed) 1:1 SVG sheet per `material` tag.
 */
export async function exportFlatSvgsByMaterial(
  options: ExportFlatSvgsByMaterialOptions = {},
): Promise<ExportFlatSvgsByMaterialResult> {
  const prepared = validateCommonOptions(options);

  return withPreparedModel(prepared, (model) => {
    if (model.kind === 'bare-part') {
      const single = exportBarePart(model.server, prepared.svgOpts, model.partName);
      return {
        sheets: { default: single },
        ...(single.warnings ? { warnings: single.warnings } : {}),
      };
    }

    if (model.solidEntries.length === 0) {
      throw new Error('The assembly has no solid panels to export.');
    }

    const groups = new Map<string, SolidEntry[]>();
    for (const entry of model.solidEntries) {
      const mat = entry.material ?? 'default';
      let list = groups.get(mat);
      if (!list) {
        list = [];
        groups.set(mat, list);
      }
      list.push(entry);
    }

    const sheets: Record<string, ExportFlatSvgResult> = {};
    const allWarnings = new Set<string>();

    for (const [mat, entries] of groups) {
      const sheet = composeSheetFromEntries(
        model.server,
        model.cache,
        entries,
        prepared.spacing,
        prepared.pack,
        prepared.svgOpts,
        `${prepared.baseTitle} (${mat})`,
        `${prepared.baseTitle}-${mat}-top.svg`,
      );
      sheets[mat] = sheet;
      for (const w of sheet.warnings ?? []) {
        allWarnings.add(w);
      }
    }

    const warningList = [...allWarnings];
    return {
      sheets,
      ...(warningList.length > 0 ? { warnings: warningList } : {}),
    };
  });
}
