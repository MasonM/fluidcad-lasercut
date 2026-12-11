import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AssemblyExportPose } from 'fluidcad';
import { FluidCadServer, LocalSceneHost, type SceneRenderedData } from 'fluidcad/server/api';
import { wasBendEncountered, withFlatExportContext } from './context.js';
import {
  DEFAULT_PACK_SPACING,
  exactPlacedBounds2D,
  extractExteriorPolygon,
  injectPanelOffsets,
  MIN_PACK_SPACING,
  nestPanels,
  placementToPose,
  roundOffset,
  type Bounds3D,
  type NestItemInput,
} from './pack.js';
import { FLIP_FOR_CUT_PROPERTY, PART_ID_PROPERTY } from './panel.js';
import type { ExportFlatSvgOptions, ExportFlatSvgResult, PanelPlacement } from './types.js';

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

function exportRenderedAssemblyFlat(
  server: FluidCadServer,
  spacing: number,
  pack: boolean,
  svgOpts: { strokeWidth?: number; margin?: number },
  materialFilter?: string,
): ExportFlatSvgResult {
  const instances = server.getRenderedInstances();
  if (instances.length === 0) {
    throw new Error('The assembly has no part instances to export.');
  }

  const partInfoById = new Map<string, { bounds: Bounds3D; shapeIds: string[] } | null>();
  const seenPartIds = new Set<string>();

  interface SolidEntry {
    inst: (typeof instances)[number];
    bounds: Bounds3D;
    shapeIds: string[];
    partId?: string;
    flipForCut: boolean;
  }

  const solidEntries: SolidEntry[] = [];
  const livePoses: AssemblyExportPose[] = [];

  for (const inst of instances) {
    const rawPartId = inst.properties?.[PART_ID_PROPERTY];
    const partId = typeof rawPartId === 'string' && rawPartId !== '' ? rawPartId : undefined;
    if (partId) {
      if (seenPartIds.has(partId)) {
        throw new Error(`Duplicate partId "${partId}" found across multiple panel instances.`);
      }
      seenPartIds.add(partId);
    }
    const flipForCut = inst.properties?.[FLIP_FOR_CUT_PROPERTY] === true;

    let info = partInfoById.get(inst.partId);
    if (info === undefined) {
      const partProps = server.getPartProperties(inst.partId);
      const bounds = partProps ? measureShapeBounds(server, partProps.shapeIds) : null;
      info = partProps && bounds ? { bounds, shapeIds: partProps.shapeIds } : null;
      partInfoById.set(inst.partId, info);
    }

    if (!info) {
      livePoses.push({
        instanceId: inst.instanceId,
        position: { x: 0, y: 0, z: 0 },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
      });
      continue;
    }

    solidEntries.push({
      inst,
      bounds: info.bounds,
      shapeIds: info.shapeIds,
      partId,
      flipForCut,
    });
  }

  if (solidEntries.length === 0) {
    if (materialFilter !== undefined) {
      throw new Error(`No panels matched material "${materialFilter}".`);
    }
    throw new Error('The assembly has no solid panels to export.');
  }

  const panels: PanelPlacement[] = [];
  const rawOffsets: Record<string, [number, number]> = {};
  const namedTxTy: Array<{ partId: string; bounds: Bounds3D; x: number; y: number }> = [];
  let sheetTop = -Infinity;

  if (pack && solidEntries.length > 0) {
    const contourByPartId = new Map<string, ReturnType<typeof extractExteriorPolygon>>();
    const nestInputs: NestItemInput[] = solidEntries.map((entry) => {
      let contour: ReturnType<typeof extractExteriorPolygon> = [];
      if (!entry.partId) {
        const cached = contourByPartId.get(entry.inst.partId);
        if (cached) {
          contour = cached;
        } else {
          const partSvgOutcome = server.exportShapes(entry.shapeIds, {
            format: 'svg',
            plane: 'top',
          });
          if (partSvgOutcome && !('reason' in partSvgOutcome)) {
            const svgText =
              typeof partSvgOutcome.data === 'string'
                ? partSvgOutcome.data
                : Buffer.from(partSvgOutcome.data).toString('utf8');
            contour = extractExteriorPolygon(svgText, entry.bounds);
          } else {
            contour = extractExteriorPolygon('', entry.bounds);
          }
          contourByPartId.set(entry.inst.partId, contour);
        }
      }
      return {
        bounds: entry.bounds,
        contour,
        fixedOrientation: Boolean(entry.partId),
        flipForCut: entry.flipForCut,
      };
    });

    const { placements } = nestPanels(nestInputs, spacing);

    for (let i = 0; i < solidEntries.length; i++) {
      const entry = solidEntries[i];
      const placement = placements[i];
      livePoses.push(placementToPose(entry.inst.instanceId, placement, entry.bounds, entry.flipForCut));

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
        name: entry.inst.name,
        instanceId: entry.inst.instanceId,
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
          bounds: entry.bounds,
          x: placement.x,
          y: placement.y,
        });
      }
    }
  } else {
    let cursorY = 0;
    for (const entry of solidEntries) {
      const width = entry.bounds.maxX - entry.bounds.minX;
      const height = entry.bounds.maxY - entry.bounds.minY;
      const tx = entry.flipForCut ? entry.bounds.maxX : -entry.bounds.minX;
      const ty = cursorY - entry.bounds.minY;

      livePoses.push(
        placementToPose(entry.inst.instanceId, { x: tx, y: ty, rotationDegrees: 0 }, entry.bounds, entry.flipForCut),
      );

      const placedBounds = exactPlacedBounds2D(entry.bounds, entry.flipForCut, tx, ty, 0);
      if (placedBounds.maxY > sheetTop) {
        sheetTop = placedBounds.maxY;
      }

      panels.push({
        name: entry.inst.name,
        instanceId: entry.inst.instanceId,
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
          bounds: entry.bounds,
          x: tx,
          y: ty,
        });
      }

      cursorY += height + spacing;
    }
  }

  for (const named of namedTxTy.sort((a, b) => a.partId.localeCompare(b.partId))) {
    // FluidCAD SvgWriter writes (x, sheetTop - y). A panel-local point (x_local, y_local)
    // (or (-x_local, y_local) when flipped) maps to (±x_local + named.x, -y_local + (sheetTop - named.y)),
    // so the offset from panel-local SVG coordinates (±x_local, -y_local) is [named.x, sheetTop - named.y].
    rawOffsets[named.partId] = [
      roundOffset(named.x),
      roundOffset(sheetTop - named.y),
    ];
  }

  const outcome = server.exportAssembly(
    { format: 'svg', plane: 'top', svg: svgOpts },
    livePoses,
  );
  if (!outcome || !outcome.ok) {
    throw new Error(`FluidCAD SVG export failed: ${outcome?.reason ?? 'no assembly rendered'}`);
  }

  const rawSvg =
    typeof outcome.data === 'string' ? outcome.data : Buffer.from(outcome.data).toString('utf8');
  const hasOffsets = Object.keys(rawOffsets).length > 0;
  const svg = hasOffsets ? injectPanelOffsets(rawSvg, rawOffsets) : rawSvg;

  return {
    svg,
    fileName: outcome.fileName,
    panels,
    ...(hasOffsets ? { offsets: rawOffsets } : {}),
    ...(outcome.warnings ? { warnings: outcome.warnings } : {}),
  };
}

/**
 * Evaluate a FluidCAD `.assembly.js` or `.part.js` entry file in `workspace`,
 * lay every panel instance flat on the XY plane, and export a 1:1 SVG drawing.
 */
export async function exportFlatSvg(options: ExportFlatSvgOptions = {}): Promise<ExportFlatSvgResult> {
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

  const host = new LocalSceneHost(undefined, { linkEngine: false });
  const server = new FluidCadServer(host);
  const sessionsToDestroy = new Set<string>();

  try {
    await server.init(workspacePath);
    const missing = server.describeMissingEngine();
    if (missing) {
      throw new Error(missing);
    }

    const renderEntry = async (ctx: {
      flatExport: boolean;
      unbend: boolean;
      materialFilter?: string;
    }) => {
      let bendEncountered = false;
      const rendered = await withFlatExportContext(ctx, async () => {
        const result = assertRenderedOk(server, await server.processFile(entryPath, true));
        bendEncountered = wasBendEncountered();
        return result;
      });
      if (server.getCurrentFileName()) {
        sessionsToDestroy.add(server.getCurrentFileName());
      }
      return { rendered, bendEncountered };
    };

    // When filtering by material with interference checking enabled, check the full bent 3D
    // laser-cut assembly first so cross-material joints are verified and we fail fast before packing.
    let interferenceChecked = !checkInterference;
    if (checkInterference && options.material !== undefined) {
      const { rendered: fullRendered } = await renderEntry({
        flatExport: true,
        unbend: false,
      });
      if (fullRendered.sceneKind === 'assembly') {
        assertNoInterference(server, interferenceTolerance);
      }
      interferenceChecked = true;
    }

    const { rendered, bendEncountered } = await renderEntry({
      flatExport: true,
      unbend: true,
      materialFilter: options.material,
    });

    if (rendered.sceneKind === 'assembly') {
      if (!interferenceChecked && !bendEncountered) {
        assertNoInterference(server, interferenceTolerance);
        interferenceChecked = true;
      }

      const flatResult = exportRenderedAssemblyFlat(
        server,
        spacing,
        pack,
        svgOpts,
        options.material,
      );

      // If the assembly contains lasercutBend() panels, verify interference against the bent 3D
      // geometry so unbent flat strips do not produce false-positive collisions.
      if (!interferenceChecked) {
        await renderEntry({
          flatExport: true,
          unbend: false,
        });
        assertNoInterference(server, interferenceTolerance);
      }

      return flatResult;
    }

    // For a .part.js file exporting multiple part() definitions (or a single part with pack,
    // partId, or flipForCut), render through an in-memory assembly so instances can be laid out,
    // packed, flipped, and tagged with lasercut-panel-offsets consistently.
    return await withFlatExportContext(
      { flatExport: true, unbend: true, materialFilter: options.material },
      async () => {
        const partRows = rendered.result.filter(
          (row: { type?: string; parentId?: string | null }) => row?.type === 'part' && !row.parentId,
        );
        const hasLasercutMetadata = (rendered.properties ?? []).some(
          (p) => p.name === PART_ID_PROPERTY || p.name === FLIP_FOR_CUT_PROPERTY,
        );
        if (partRows.length > 1 || (partRows.length === 1 && (pack || hasLasercutMetadata))) {
          const virtualAsmPath = resolve(dirname(entryPath), '__fluidcad_lasercut_flat__.assembly.js');
          const virtualCode = [
            `import { insert } from 'fluidcad/core';`,
            `import * as parts from ${JSON.stringify(entryPath)};`,
            `for (const [k, v] of Object.entries(parts)) {`,
            `  if (k !== 'default' && v && typeof v === 'object' && v.getType?.() === 'part-definition') {`,
            `    insert(v).grounded();`,
            `  }`,
            `}`,
          ].join('\n');

          assertRenderedOk(server, await server.updateLiveCode(virtualAsmPath, virtualCode));
          if (server.getCurrentFileName()) {
            sessionsToDestroy.add(server.getCurrentFileName());
          }
          if (server.getRenderedInstances().length > 0) {
            return exportRenderedAssemblyFlat(server, spacing, pack, svgOpts, options.material);
          }
          if (hasLasercutMetadata) {
            throw new Error(
              'Export your part() definition (e.g. `export const panel = part(...)`) to use partId or flipForCut in a .part.js file.',
            );
          }
          assertRenderedOk(server, await server.processFile(entryPath, true));
        }

        const shapeIds = (server.getShapesList()?.shapes ?? [])
          .filter((s) => s.kind === 'solid')
          .map((s) => s.shapeId);
        if (shapeIds.length === 0) {
          if (options.material !== undefined) {
            throw new Error(`No panels matched material "${options.material}".`);
          }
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
                name: partRows[0]?.name ?? exported.fileName,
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
      },
    );
  } finally {
    for (const session of sessionsToDestroy) {
      server.destroySession(session);
    }
    server.closeCurrentFile();
    await host.server?.close();
  }
}
