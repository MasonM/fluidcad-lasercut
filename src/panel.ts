import { dirname } from 'node:path';
import { getSceneManager } from 'fluidcad';
import { fuse, property, subtract } from 'fluidcad/core';
import type { ISceneObject } from 'fluidcad/core';
import {
  boundsOfPoints,
  directionToAngle,
  extrudeCircle,
  extrudeOrientedRect,
  extrudePolygon,
} from './geometry.js';
import { buildFingerJointSolids } from './joints/finger-joint.js';
import { buildSimpleTab, buildSimpleTabHole } from './joints/simple-tab.js';
import { applySvgCutout } from './svg-cutout.js';
import type { Cutout, LasercutoutOptions, LasercutoutSquareOptions, Slit } from './types.js';

/** Small outward overhang so edge slits break cleanly through the panel boundary. */
const SLIT_EDGE_OVERHANG = 0.01;

export const PART_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
export const PART_ID_PROPERTY = 'lasercutPartId';
export const FLIP_FOR_CUT_PROPERTY = 'lasercutFlipForCut';

function buildSlit(slit: Slit, panelThickness: number): ISceneObject {
  const width = slit.thickness ?? panelThickness;
  if (width <= 0) {
    throw new Error(`Slit thickness must be positive, got ${width}.`);
  }
  if (slit.length <= 0) {
    throw new Error(`Slit length must be positive, got ${slit.length}.`);
  }
  const angle = directionToAngle(slit.direction);
  return extrudeOrientedRect(
    slit.x,
    slit.y,
    angle,
    -width / 2,
    -slit.length,
    width,
    slit.length + SLIT_EDGE_OVERHANG,
    panelThickness,
    true,
  );
}

function buildCutout(cutout: Cutout, panelThickness: number): ISceneObject {
  if (cutout.width <= 0 || cutout.height <= 0) {
    throw new Error(`Cutout dimensions must be positive, got ${cutout.width}x${cutout.height}.`);
  }
  return extrudeOrientedRect(
    cutout.x,
    cutout.y,
    cutout.rotation ?? 0,
    0,
    0,
    cutout.width,
    cutout.height,
    panelThickness,
    true,
  );
}

/**
 * Create a laser-cut panel from a 2D polygon outline in the XY plane (extruded along +Z by `thickness`).
 * Call this inside a FluidCAD `part(...)` body.
 */
export function lasercutout(options: LasercutoutOptions): ISceneObject {
  const {
    thickness,
    points,
    simpleTabs = [],
    simpleTabHoles = [],
    fingerJoints = [],
    circlesAdd = [],
    circlesRemove = [],
    slits = [],
    cutouts = [],
    svgCutouts = [],
    partId,
    flipForCut = false,
  } = options;

  if (thickness <= 0) {
    throw new Error(`lasercutout thickness must be positive, got ${thickness}.`);
  }
  if (partId !== undefined && partId !== '') {
    if (!PART_ID_PATTERN.test(partId)) {
      throw new Error(
        `Invalid partId "${partId}"; use only letters, digits, underscores, and hyphens.`,
      );
    }
  }

  // Publish lasercut metadata on the enclosing FluidCAD part() when inside one so
  // assembly instances carry partId and flipForCut natively through instance.properties.
  const sceneManager = getSceneManager();
  const activePart = sceneManager?.currentScene?.getActivePart?.() ?? null;
  if (activePart) {
    if (partId) {
      property('Lasercut Part ID', PART_ID_PROPERTY, partId);
    }
    if (flipForCut) {
      property('Lasercut Flip For Cut', FLIP_FOR_CUT_PROPERTY, true);
    }
  }

  let body = extrudePolygon(points, thickness);
  const bounds = boundsOfPoints(points);

  const additives: ISceneObject[] = [];
  for (const joint of fingerJoints) {
    additives.push(...buildFingerJointSolids(joint, thickness, bounds));
  }
  for (const tab of simpleTabs) {
    additives.push(buildSimpleTab(tab, thickness));
  }
  for (const circle of circlesAdd) {
    additives.push(extrudeCircle(circle.x, circle.y, circle.radius, thickness, false));
  }

  if (additives.length > 0) {
    body = fuse(body, ...additives);
  }

  const subtracts: ISceneObject[] = [];
  for (const hole of simpleTabHoles) {
    subtracts.push(buildSimpleTabHole(hole, thickness));
  }
  for (const circle of circlesRemove) {
    subtracts.push(extrudeCircle(circle.x, circle.y, circle.radius, thickness, true));
  }
  for (const slit of slits) {
    subtracts.push(buildSlit(slit, thickness));
  }
  for (const cutout of cutouts) {
    subtracts.push(buildCutout(cutout, thickness));
  }

  for (const tool of subtracts) {
    body = subtract(body, tool);
  }

  if (svgCutouts.length > 0) {
    const searchDirs: string[] = [];
    const partFile = (activePart as { sourceLocation?: { filePath?: string } } | null)
      ?.sourceLocation?.filePath;
    if (partFile) {
      searchDirs.push(dirname(partFile));
    }
    const rootPath = (sceneManager as { rootPath?: string } | null)?.rootPath;
    if (rootPath) {
      searchDirs.push(rootPath);
    }
    searchDirs.push(process.cwd());
    for (const svgCutout of svgCutouts) {
      body = applySvgCutout(body, svgCutout, thickness, searchDirs);
    }
  }

  return body;
}

/**
 * Convenience wrapper around `lasercutout` for a rectangular panel of size `x` by `y`
 * anchored at `[0, 0]` in the XY plane.
 */
export function lasercutoutSquare(options: LasercutoutSquareOptions): ISceneObject {
  const { thickness, x, y, ...features } = options;
  if (x <= 0 || y <= 0) {
    throw new Error(`lasercutoutSquare dimensions must be positive, got ${x}x${y}.`);
  }
  return lasercutout({
    thickness,
    points: [
      [0, 0],
      [x, 0],
      [x, y],
      [0, y],
    ],
    ...features,
  });
}
