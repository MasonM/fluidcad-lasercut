import { dirname } from 'node:path';
import { getSceneManager } from 'fluidcad';
import { color as applyColor, extrude, fuse, property, sketch } from 'fluidcad/core';
import type { ISceneObject } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import {
  boundsOfPoints,
  circleShape,
  cutSubtractiveBatches,
  directionToAngle,
  extrudeAdditiveBatches,
  extrudePolygon,
  orientedRectShape,
  type SketchShape2D,
} from './geometry.js';
import { buildFingerJointShapes } from './joints/finger-joint.js';
import { buildSimpleTabHoleShape, buildSimpleTabShape } from './joints/simple-tab.js';
import { applySvgCutout } from './svg-cutout.js';
import type {
  Cutout,
  LasercutoutOptions,
  LasercutoutSquareOptions,
  LivingHinge,
  Slit,
} from './types.js';

/** Small outward overhang so edge slits break cleanly through the panel boundary. */
const SLIT_EDGE_OVERHANG = 0.01;

export const PART_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
export const PART_ID_PROPERTY = 'lasercutPartId';
export const FLIP_FOR_CUT_PROPERTY = 'lasercutFlipForCut';
export const MATERIAL_PROPERTY = 'lasercutMaterial';

function buildSlitShape(slit: Slit, panelThickness: number): SketchShape2D {
  const width = slit.thickness ?? panelThickness;
  if (width <= 0) {
    throw new Error(`Slit thickness must be positive, got ${width}.`);
  }
  if (slit.length <= 0) {
    throw new Error(`Slit length must be positive, got ${slit.length}.`);
  }
  const angle = directionToAngle(slit.direction);
  return orientedRectShape(
    slit.x,
    slit.y,
    angle,
    -width / 2,
    -slit.length,
    width,
    slit.length + SLIT_EDGE_OVERHANG,
    panelThickness,
  );
}

function buildCutoutShape(cutout: Cutout, panelThickness: number): SketchShape2D {
  if (cutout.width <= 0 || cutout.height <= 0) {
    throw new Error(`Cutout dimensions must be positive, got ${cutout.width}x${cutout.height}.`);
  }
  return orientedRectShape(
    cutout.x,
    cutout.y,
    cutout.rotation ?? 0,
    0,
    0,
    cutout.width,
    cutout.height,
    panelThickness,
  );
}

function validateLivingHinge(hinge: LivingHinge, panelThickness: number): {
  pitch: number;
  bridge: number;
  slotWidth: number;
  columns: number;
} {
  const pitch = hinge.pitch ?? panelThickness / 2;
  const bridge = hinge.bridge ?? (panelThickness * 2) / 3;
  const slotWidth = hinge.slotWidth ?? 0.4;

  if (hinge.width <= 0 || hinge.height <= 0) {
    throw new Error(`Living hinge dimensions must be positive, got ${hinge.width}x${hinge.height}.`);
  }
  if (!(pitch > slotWidth && slotWidth > 0)) {
    throw new Error(
      `Living hinge pitch (${pitch}) must exceed its positive slotWidth (${slotWidth}).`,
    );
  }
  if (!(bridge > 0 && hinge.height > 2 * bridge)) {
    throw new Error(
      `Living hinge height (${hinge.height}) must exceed twice the end bridge (${bridge}).`,
    );
  }
  if (hinge.width < 2 * pitch) {
    throw new Error(
      `Living hinge needs at least two slot columns (width=${hinge.width}, pitch=${pitch}).`,
    );
  }
  return { pitch, bridge, slotWidth, columns: Math.floor(hinge.width / pitch + 1e-9) };
}

function cutLivingHinge(
  target: ISceneObject,
  hinge: LivingHinge,
  panelThickness: number,
): ISceneObject {
  const { bridge, slotWidth, columns } = validateLivingHinge(hinge, panelThickness);
  // Alternating slots are strictly disjoint (pitch > slotWidth), so cut all columns in one sketch.
  const s = sketch('xy', () => {
    for (let i = 0; i < columns; i++) {
      const slotX = hinge.x + ((i + 0.5) * hinge.width) / columns - slotWidth / 2;
      const slotY = hinge.y + (i % 2 === 0 ? -SLIT_EDGE_OVERHANG : bridge);
      const slotH = hinge.height - bridge + SLIT_EDGE_OVERHANG;
      rect([slotX, slotY], slotWidth, slotH);
    }
  });
  return extrude(panelThickness * 2, panelThickness, s).remove().scope(target);
}

/**
 * Create a laser-cut panel from a 2D polygon outline in the XY plane (extruded along +Z by `thickness`).
 * Call this inside a FluidCAD `part(...)` body.
 */
export function lasercutout(options: LasercutoutOptions): ISceneObject | null {
  const {
    thickness,
    points,
    noJointPoints,
    simpleTabs = [],
    simpleTabHoles = [],
    fingerJoints = [],
    circlesAdd = [],
    circlesRemove = [],
    slits = [],
    livingHinges = [],
    cutouts = [],
    svgCutouts = [],
    color,
    material,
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
  for (const hinge of livingHinges) {
    validateLivingHinge(hinge, thickness);
  }

  // Publish lasercut metadata on the enclosing FluidCAD part() when inside one so
  // assembly instances carry material, partId, and flipForCut natively through instance.properties.
  const sceneManager = getSceneManager();
  const activePart = sceneManager?.currentScene?.getActivePart?.() as {
    partName?: string;
    sourceLocation?: { filePath?: string };
  } | null;
  if (activePart) {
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

  let body = extrudePolygon(points, thickness);
  const bounds = boundsOfPoints(points);

  const additives: ISceneObject[] = [];
  if (noJointPoints && noJointPoints.length > 0) {
    additives.push(extrudePolygon(noJointPoints, thickness));
  }
  const additiveShapes: SketchShape2D[] = [];
  for (const joint of fingerJoints) {
    additiveShapes.push(...buildFingerJointShapes(joint, thickness, bounds));
  }
  for (const tab of simpleTabs) {
    additiveShapes.push(buildSimpleTabShape(tab, thickness));
  }
  for (const circle of circlesAdd) {
    additiveShapes.push(circleShape(circle.x, circle.y, circle.radius, thickness));
  }
  if (additiveShapes.length > 0) {
    additives.push(...extrudeAdditiveBatches(additiveShapes));
  }

  if (additives.length > 0) {
    body = fuse(body, ...additives);
  }

  const subtractiveShapes: SketchShape2D[] = [];
  for (const hole of simpleTabHoles) {
    subtractiveShapes.push(buildSimpleTabHoleShape(hole, thickness));
  }
  for (const circle of circlesRemove) {
    subtractiveShapes.push(circleShape(circle.x, circle.y, circle.radius, thickness));
  }
  for (const slit of slits) {
    subtractiveShapes.push(buildSlitShape(slit, thickness));
  }
  for (const cutout of cutouts) {
    subtractiveShapes.push(buildCutoutShape(cutout, thickness));
  }
  if (subtractiveShapes.length > 0) {
    body = cutSubtractiveBatches(body, subtractiveShapes);
  }

  for (const hinge of livingHinges) {
    body = cutLivingHinge(body, hinge, thickness);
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

  if (color) {
    applyColor(color, body);
  }

  return body;
}

/**
 * Convenience wrapper around `lasercutout` for a rectangular panel of size `x` by `y`
 * anchored at `[0, 0]` in the XY plane.
 */
export function lasercutoutSquare(options: LasercutoutSquareOptions): ISceneObject | null {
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
