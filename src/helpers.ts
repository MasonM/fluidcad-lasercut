import { dirname } from 'node:path';
import { getSceneManager } from 'fluidcad';
import { fuse, property } from 'fluidcad/core';
import type { ISceneObject } from 'fluidcad/core';
import {
  addSheetMetalTabBatches,
  circleShape,
  cutSubtractiveBatches,
  directionToAngle,
  extrudeAdditiveBatches,
  hasSheetMetalRules,
  orientedRectShape,
  type SketchShape2D,
} from './geometry.js';
import { applySvgCutout, readSvgSource } from './svg-cutout.js';
import { extractOpenPaths, parseSvgDocument, type ExtractContoursOptions } from './svg.js';
import type {
  CircleFeature,
  CutMetadataOptions,
  Cutout,
  SimpleTab,
  SimpleTabHole,
  SvgCutout,
} from './types.js';

const PART_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
export const PART_ID_PROPERTY = 'lasercutPartId';
export const FLIP_FOR_CUT_PROPERTY = 'lasercutFlipForCut';
export const MATERIAL_PROPERTY = 'lasercutMaterial';

function rectToShape(cutout: Cutout, defaultThickness: number): SketchShape2D {
  if (cutout.width <= 0 || cutout.height <= 0) {
    throw new Error(`Rectangle dimensions must be positive, got ${cutout.width}x${cutout.height}.`);
  }
  const h = cutout.thickness ?? defaultThickness;
  if (h <= 0) {
    throw new Error(`Thickness must be positive, got ${h}.`);
  }
  return orientedRectShape(
    cutout.x,
    cutout.y,
    cutout.rotation ?? 0,
    0,
    0,
    cutout.width,
    cutout.height,
    h,
  );
}

function tabToShape(tab: SimpleTab, defaultThickness: number): SketchShape2D {
  const [width, depth, height] = tab.dimensions ?? [
    defaultThickness,
    defaultThickness,
    defaultThickness,
  ];
  const angle = directionToAngle(tab.direction);
  return orientedRectShape(tab.x, tab.y, angle, -width / 2, 0, width, depth, height);
}

function tabHoleToShape(hole: SimpleTabHole, defaultThickness: number): SketchShape2D {
  const [width, depth, height] = hole.dimensions ?? [
    defaultThickness,
    defaultThickness,
    defaultThickness,
  ];
  if (hole.direction === 'mid') {
    return orientedRectShape(hole.x, hole.y, hole.rotation ?? 0, 0, 0, width, depth, height);
  }
  const angle = directionToAngle(hole.direction);
  return orientedRectShape(hole.x, hole.y, angle, -width / 2, 0, width, depth, height);
}

/**
 * Publish cut-sheet post-processing metadata (`partId`, `flipForCut`, and optional dynamic
 * `material`) on the enclosing FluidCAD `part()` via `property()`.
 */
export function cutMetadata(options: CutMetadataOptions): void {
  const { partId, flipForCut = false, material } = options;
  if (partId !== undefined && partId !== '' && !PART_ID_PATTERN.test(partId)) {
    throw new Error(
      `Invalid partId "${partId}"; use only letters, digits, underscores, and hyphens.`,
    );
  }
  const sceneManager = getSceneManager();
  const activePart = sceneManager?.currentScene?.getActivePart?.();
  if (!activePart) {
    return;
  }
  if (material) {
    property('Lasercut Material', MATERIAL_PROPERTY, material);
  }
  if (partId) {
    property('Lasercut Part ID', PART_ID_PROPERTY, partId);
  }
  if (flipForCut) {
    property('Lasercut Flip For Cut', FLIP_FOR_CUT_PROPERTY, true);
  }
}

/** Cut one or more 2D oriented rectangles through `target` in minimal disjoint batches. */
export function cutRects(
  target: ISceneObject,
  thickness: number,
  rects: readonly Cutout[],
): ISceneObject {
  if (rects.length === 0) return target;
  const shapes = rects.map((r) => rectToShape(r, thickness));
  return cutSubtractiveBatches(target, shapes);
}

/** Cut one or more circles through `target` in minimal disjoint batches. */
export function cutCircles(
  target: ISceneObject,
  thickness: number,
  circles: readonly CircleFeature[],
): ISceneObject {
  if (circles.length === 0) return target;
  if (thickness <= 0) {
    throw new Error(`Thickness must be positive, got ${thickness}.`);
  }
  const shapes = circles.map((c) => circleShape(c.x, c.y, c.radius, thickness));
  return cutSubtractiveBatches(target, shapes);
}

/**
 * Add one or more simple edge tabs onto `target` in minimal disjoint batches.
 * Uses sheet-metal `tab()` automatically when `sheetMetal()` rules are active in the part,
 * otherwise extrudes and fuses onto `target`.
 */
export function addTabs(
  target: ISceneObject,
  thickness: number,
  tabs: readonly SimpleTab[],
): ISceneObject {
  if (tabs.length === 0) return target;
  const shapes = tabs.map((t) => tabToShape(t, thickness));
  if (hasSheetMetalRules()) {
    return addSheetMetalTabBatches(target, shapes);
  }
  return fuse(target, ...extrudeAdditiveBatches(shapes));
}

/** Cut one or more simple tab holes or edge notches through `target` in minimal disjoint batches. */
export function cutTabHoles(
  target: ISceneObject,
  thickness: number,
  holes: readonly SimpleTabHole[],
): ISceneObject {
  if (holes.length === 0) return target;
  const shapes = holes.map((h) => tabHoleToShape(h, thickness));
  return cutSubtractiveBatches(target, shapes);
}

function svgSearchDirs(): string[] {
  const sceneManager = getSceneManager();
  const activePart = sceneManager?.currentScene?.getActivePart?.() as {
    sourceLocation?: { filePath?: string };
  } | null;
  const searchDirs: string[] = [];
  const partFile = activePart?.sourceLocation?.filePath;
  if (partFile) {
    searchDirs.push(dirname(partFile));
  }
  const rootPath = (sceneManager as { rootPath?: string } | null)?.rootPath;
  if (rootPath) {
    searchDirs.push(rootPath);
  }
  return searchDirs;
}

/** Read named open paths in SVG viewBox coordinates, even on hidden layers. */
export function readSvgPaths(options: ExtractContoursOptions & {
  file?: string;
  svg?: string;
  ids: readonly string[];
}) {
  const { root } = parseSvgDocument(readSvgSource(options, svgSearchDirs()));
  return extractOpenPaths(root, options.ids, options);
}

/**
 * Cut an SVG file or inline SVG cleanly through `target`, preserving nested islands.
 * Relative paths resolve against the calling part file's directory, project root, then cwd.
 */
export function cutSvg(
  target: ISceneObject,
  thickness: number,
  cutout: SvgCutout,
): ISceneObject {
  if (thickness <= 0) {
    throw new Error(`Thickness must be positive, got ${thickness}.`);
  }
  return applySvgCutout(target, cutout, thickness, svgSearchDirs());
}
