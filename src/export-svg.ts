import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AssemblyExportPose } from 'fluidcad';
import { FluidCadServer, LocalSceneHost, type SceneRenderedData } from 'fluidcad/server/api';
import type { ExportFlatSvgOptions, ExportFlatSvgResult, PanelPlacement } from './types.js';

const SCRIPT_SUFFIXES = ['.part.js', '.assembly.js', '.fluid.js'] as const;

interface Bounds3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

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
  svgOpts: { strokeWidth?: number; margin?: number },
): ExportFlatSvgResult {
  const instances = server.getRenderedInstances();
  if (instances.length === 0) {
    throw new Error('The assembly has no part instances to export.');
  }

  const boundsByPartId = new Map<string, Bounds3D | null>();
  const livePoses: AssemblyExportPose[] = [];
  const panels: PanelPlacement[] = [];
  let cursorY = 0;

  for (const inst of instances) {
    let bounds = boundsByPartId.get(inst.partId);
    if (bounds === undefined) {
      const partProps = server.getPartProperties(inst.partId);
      bounds = partProps ? measureShapeBounds(server, partProps.shapeIds) : null;
      boundsByPartId.set(inst.partId, bounds);
    }

    if (!bounds) {
      livePoses.push({
        instanceId: inst.instanceId,
        position: { x: 0, y: cursorY, z: 0 },
        quaternion: { x: 0, y: 0, z: 0, w: 1 },
      });
      continue;
    }

    const width = bounds.maxX - bounds.minX;
    const height = bounds.maxY - bounds.minY;

    livePoses.push({
      instanceId: inst.instanceId,
      position: {
        x: -bounds.minX,
        y: cursorY - bounds.minY,
        z: -bounds.minZ,
      },
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
    });

    panels.push({
      name: inst.name,
      instanceId: inst.instanceId,
      x: 0,
      y: cursorY,
      width,
      height,
    });

    cursorY += height + spacing;
  }

  const outcome = server.exportAssembly(
    { format: 'svg', plane: 'top', svg: svgOpts },
    livePoses,
  );
  if (!outcome || !outcome.ok) {
    throw new Error(`FluidCAD SVG export failed: ${outcome?.reason ?? 'no assembly rendered'}`);
  }

  return {
    svg: typeof outcome.data === 'string' ? outcome.data : Buffer.from(outcome.data).toString('utf8'),
    fileName: outcome.fileName,
    panels,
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

  const spacing = options.spacing ?? 5;
  if (!Number.isFinite(spacing) || spacing < 0) {
    throw new Error(`spacing must be a non-negative finite number, got ${spacing}.`);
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

    const rendered = assertRenderedOk(server, await server.processFile(entryPath, true));
    if (server.getCurrentFileName()) {
      sessionsToDestroy.add(server.getCurrentFileName());
    }

    if (rendered.sceneKind === 'assembly') {
      return exportRenderedAssemblyFlat(server, spacing, svgOpts);
    }

    // For a .part.js file exporting multiple part() definitions, render them through an in-memory
    // assembly so they are laid out flat without overlapping at the origin.
    const partRows = rendered.result.filter(
      (row: { type?: string; parentId?: string | null }) => row?.type === 'part' && !row.parentId,
    );
    if (partRows.length > 1) {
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
      return exportRenderedAssemblyFlat(server, spacing, svgOpts);
    }

    const exported = server.exportShapes('all', { format: 'svg', plane: 'top', svg: svgOpts });
    if (!exported || 'reason' in exported) {
      throw new Error(`FluidCAD SVG export failed: ${exported?.reason ?? 'no shapes rendered'}`);
    }

    const shapeIds = (server.getShapesList()?.shapes ?? [])
      .filter((s) => s.kind === 'solid')
      .map((s) => s.shapeId);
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
  } finally {
    for (const session of sessionsToDestroy) {
      server.destroySession(session);
    }
    server.closeCurrentFile();
    await host.server?.close();
  }
}
