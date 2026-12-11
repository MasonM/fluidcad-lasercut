import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  Assembly,
  ModuleExports,
  PartDefinition,
  createParamRegistry,
  type AssemblyExportPose,
  type init,
} from 'fluidcad';
import { insert } from 'fluidcad/core';
import type { ExportFlatSvgOptions, ExportFlatSvgResult, PanelPlacement } from './types.js';

type FluidCADEngine = Awaited<ReturnType<typeof init>>;
type FluidCADScene = ReturnType<FluidCADEngine['startScene']>;

const importedEntryPaths = new Map<string, number>();

function entryImportUrl(entryPath: string): string {
  const count = importedEntryPaths.get(entryPath) ?? 0;
  importedEntryPaths.set(entryPath, count + 1);
  const baseUrl = pathToFileURL(entryPath).href;
  return count === 0 ? baseUrl : `${baseUrl}?fluidcad_lasercut=${count}`;
}

/** Walk upward from `startDir` to locate the project's `init.js`. */
export function findInitFile(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    const candidate = resolve(dir, 'init.js');
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

function modelBaseName(filePath: string): string {
  return basename(filePath)
    .replace(/\.(assembly|part|fluid)\.[cm]?js$/i, '')
    .replace(/\.[cm]?js$/i, '');
}

function isAssemblyEntry(filePath: string): boolean {
  return /\.assembly\.[cm]?js$/i.test(filePath);
}

function isPartDefinition(value: unknown): value is PartDefinition<unknown> {
  return (
    value instanceof PartDefinition ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { getType?: unknown }).getType === 'function' &&
      (value as { getType(): unknown }).getType() === 'part-definition')
  );
}

function isAssemblyDefinition(value: unknown): value is Assembly<unknown> {
  return (
    value instanceof Assembly ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as { getType?: unknown }).getType === 'function' &&
      (value as { getType(): unknown }).getType() === 'assembly')
  );
}

async function loadEngineFromInit(initPath: string): Promise<FluidCADEngine> {
  const absInit = resolve(initPath);
  if (!existsSync(absInit)) {
    throw new Error(`FluidCAD init.js not found at "${absInit}".`);
  }
  const mod = await import(pathToFileURL(absInit).href);
  const engine = await mod.default;
  if (
    !engine ||
    typeof engine.startScene !== 'function' ||
    typeof engine.startAssemblyScene !== 'function' ||
    typeof engine.exportAssembly !== 'function' ||
    typeof engine.exportShapes !== 'function'
  ) {
    throw new Error(
      `"${absInit}" did not default-export a FluidCAD engine promise (expected \`export default await init()\`).`,
    );
  }
  return engine as FluidCADEngine;
}

function assertNoBuildErrors(scene: FluidCADScene): void {
  const errors: string[] = [];
  for (const obj of scene.getAllSceneObjects()) {
    const rendered = scene.getRenderedObject(obj);
    if (rendered?.hasError) {
      errors.push(`${rendered.name}: ${rendered.errorMessage ?? 'unknown build error'}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`FluidCAD model failed to build:\n  - ${errors.join('\n  - ')}`);
  }
}

function collectVisibleSolidIds(scene: FluidCADScene): string[] {
  const shapeIds: string[] = [];
  for (const obj of scene.getAllSceneObjects()) {
    if (obj.isContainer()) {
      continue;
    }
    const rendered = scene.getRenderedObject(obj);
    if (!rendered || !rendered.visible) {
      continue;
    }
    for (const shape of rendered.sceneShapes) {
      if (shape.shapeType === 'solid' && !shape.isMetaShape && !shape.isGuide) {
        shapeIds.push(shape.shapeId);
      }
    }
  }
  return shapeIds;
}

interface Bounds3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function measureShapeBounds(
  engine: FluidCADEngine,
  scene: FluidCADScene,
  shapeIds: readonly string[],
): Bounds3D | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;

  for (const shapeId of shapeIds) {
    const props = engine.getShapeProperties(scene, shapeId);
    if (!props) {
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

function exportAssemblyFlat(
  engine: FluidCADEngine,
  scene: FluidCADScene,
  name: string,
  spacing: number,
  svgOpts: { strokeWidth?: number; margin?: number },
): ExportFlatSvgResult {
  const asmData = engine.getAssemblyData(scene);
  if (!asmData || asmData.instances.length === 0) {
    throw new Error('The assembly has no part instances to export.');
  }

  const instanceShapeIds = engine.getInstanceShapeIds(scene);
  const livePoses: AssemblyExportPose[] = [];
  const panels: PanelPlacement[] = [];
  let cursorY = 0;

  for (const inst of asmData.instances) {
    const shapeIds = instanceShapeIds?.get(inst.instanceId) ?? [];
    const bounds = measureShapeBounds(engine, scene, shapeIds);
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

  const outcome = engine.exportAssembly(scene, {
    name,
    format: 'svg',
    plane: 'top',
    svg: svgOpts,
    livePoses,
  });

  if (!outcome.ok) {
    throw new Error(`FluidCAD SVG export failed: ${outcome.reason}`);
  }

  return {
    svg: typeof outcome.data === 'string' ? outcome.data : Buffer.from(outcome.data).toString('utf8'),
    fileName: outcome.fileName,
    panels,
    ...(outcome.warnings ? { warnings: outcome.warnings } : {}),
  };
}

/**
 * Evaluate a FluidCAD `.assembly.js` or `.part.js` entry file using the project's `init.js`,
 * lay every panel instance flat on the XY plane, and export a 1:1 SVG drawing.
 */
export async function exportFlatSvg(options: ExportFlatSvgOptions): Promise<ExportFlatSvgResult> {
  const entryPath = resolve(options.entry);
  if (!existsSync(entryPath)) {
    throw new Error(`Entry file not found: "${entryPath}".`);
  }

  const spacing = options.spacing ?? 5;
  if (!Number.isFinite(spacing) || spacing < 0) {
    throw new Error(`spacing must be a non-negative finite number, got ${spacing}.`);
  }

  const initPath = options.initPath
    ? resolve(options.initPath)
    : findInitFile(dirname(entryPath));
  if (!initPath) {
    throw new Error(
      `Could not find init.js in "${dirname(entryPath)}" or any parent directory. Pass initPath / --init explicitly.`,
    );
  }

  const engine = await loadEngineFromInit(initPath);
  const name = modelBaseName(entryPath);
  const svgOpts = {
    ...(options.strokeWidth !== undefined ? { strokeWidth: options.strokeWidth } : {}),
    ...(options.margin !== undefined ? { margin: options.margin } : {}),
  };

  const entryUrl = entryImportUrl(entryPath);

  if (isAssemblyEntry(entryPath)) {
    const scene = engine.startAssemblyScene();
    try {
      engine.setCurrentFile(entryPath);
      createParamRegistry();

      const mod = await import(entryUrl);
      const resolvedEntries: [string, unknown][] = [];
      for (const [k, v] of Object.entries(mod)) {
        resolvedEntries.push([k, await ModuleExports.resolve(v)]);
      }
      scene.refuseUnexportedParts(resolvedEntries, entryPath);

      // If the assembly file only exported Assembly definitions without calling insert() at top level,
      // insert each exported assembly so its parts are included in the flat sheet.
      const beforeData = engine.getAssemblyData(scene);
      if (!beforeData || beforeData.instances.length === 0) {
        const exportedAssemblies = resolvedEntries
          .map(([, v]) => v)
          .filter(isAssemblyDefinition);
        for (const asm of exportedAssemblies) {
          insert(asm).grounded();
        }
      }

      engine.renderScene(scene);
      assertNoBuildErrors(scene);

      return exportAssemblyFlat(engine, scene, name, spacing, svgOpts);
    } finally {
      engine.disposeScene(scene);
    }
  }

  // .part.js (or .fluid.js) entry file
  let partScene: FluidCADScene | null = engine.startScene();
  try {
    engine.setCurrentFile(entryPath);
    createParamRegistry();

    const mod = await import(entryUrl);
    const resolvedEntries: [string, unknown][] = [];
    for (const [k, v] of Object.entries(mod)) {
      resolvedEntries.push([k, await ModuleExports.resolve(v)]);
    }
    partScene.refuseUnexportedParts(resolvedEntries, entryPath);

    const exportedParts = resolvedEntries
      .filter(([k]) => k !== 'default')
      .map(([, v]) => v)
      .filter(isPartDefinition);

    // If a .part.js file exports multiple parts, lay them out flat via an AssemblyScene so they don't overlap.
    if (exportedParts.length > 1) {
      engine.disposeScene(partScene);
      partScene = null;
      const flatScene = engine.startAssemblyScene();
      try {
        engine.setCurrentFile(entryPath);
        createParamRegistry();
        for (const def of exportedParts) {
          insert(def).grounded();
        }
        engine.renderScene(flatScene);
        assertNoBuildErrors(flatScene);
        return exportAssemblyFlat(engine, flatScene, name, spacing, svgOpts);
      } finally {
        engine.disposeScene(flatScene);
      }
    }

    partScene.materializeLeftoverDefinitions?.();
    engine.renderScene(partScene);
    assertNoBuildErrors(partScene);

    const shapeIds = collectVisibleSolidIds(partScene);
    if (shapeIds.length === 0) {
      throw new Error('The part file produced no solid geometry to export.');
    }

    const bounds = measureShapeBounds(engine, partScene, shapeIds);
    const result = engine.exportShapes(partScene, shapeIds, {
      format: 'svg',
      plane: 'top',
      svg: svgOpts,
    });

    const panels: PanelPlacement[] = bounds
      ? [
          {
            name: exportedParts[0]?.getDisplayName() ?? name,
            x: bounds.minX,
            y: bounds.minY,
            width: bounds.maxX - bounds.minX,
            height: bounds.maxY - bounds.minY,
          },
        ]
      : [];

    return {
      svg: typeof result.data === 'string' ? result.data : Buffer.from(result.data).toString('utf8'),
      fileName: result.fileName,
      panels,
      ...(result.warnings ? { warnings: result.warnings } : {}),
    };
  } finally {
    if (partScene) {
      engine.disposeScene(partScene);
    }
  }
}
