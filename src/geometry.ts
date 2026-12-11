import { circle, extrude, line, sketch } from 'fluidcad/core';
import type { ISceneObject } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import type { Bounds2D, Direction, Point2D } from './types.js';

const DIRECTION_ANGLES: Record<Direction, number> = {
  up: 0,
  left: 90,
  down: 180,
  right: 270,
};

export function directionToAngle(direction: Direction | number): number {
  if (typeof direction === 'number') {
    return direction;
  }
  return DIRECTION_ANGLES[direction];
}

export function boundsOfPoints(points: readonly Point2D[]): Bounds2D {
  if (points.length < 3) {
    throw new Error('lasercutout requires at least 3 polygon points.');
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/** Remove consecutive duplicate vertices and trailing vertex equal to the first. */
export function cleanPolygonPoints(points: readonly Point2D[]): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of points) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
      cleaned.push(pt);
    }
  }
  while (
    cleaned.length > 1 &&
    cleaned[0][0] === cleaned[cleaned.length - 1][0] &&
    cleaned[0][1] === cleaned[cleaned.length - 1][1]
  ) {
    cleaned.pop();
  }
  if (cleaned.length < 3) {
    throw new Error('lasercutout polygon must have at least 3 distinct vertices.');
  }
  return cleaned;
}

export function transformPoint2D(
  localX: number,
  localY: number,
  originX: number,
  originY: number,
  angleDeg: number,
): Point2D {
  if (angleDeg === 0) {
    return [originX + localX, originY + localY];
  }
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    originX + localX * c - localY * s,
    originY + localX * s + localY * c,
  ];
}

export function extrudePolygon(
  points: readonly Point2D[],
  thickness: number,
  throughCut = false,
): ISceneObject {
  const verts = cleanPolygonPoints(points);
  const s = sketch('xy', () => {
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      line([a[0], a[1]], [b[0], b[1]]);
    }
  });
  if (throughCut) {
    return extrude(thickness * 2, thickness, s).new();
  }
  return extrude(thickness, s).new();
}

/**
 * Cut one or more disjoint 2D polygons (each with optional nested hole loops) cleanly through
 * `target` in a single FluidCAD `extrude(...).remove().scope(target)` boolean, preserving islands.
 */
export function cutRegionsWithHoles(
  target: ISceneObject,
  regions: readonly { exterior: readonly Point2D[]; holes: readonly (readonly Point2D[])[] }[],
  thickness: number,
): ISceneObject {
  if (regions.length === 0) {
    return target;
  }
  const cleaned = regions.map((r) => ({
    outer: cleanPolygonPoints(r.exterior),
    holes: r.holes.map((h) => cleanPolygonPoints(h)),
  }));
  const s = sketch('xy', () => {
    for (const { outer, holes } of cleaned) {
      for (let i = 0; i < outer.length; i++) {
        const a = outer[i];
        const b = outer[(i + 1) % outer.length];
        line([a[0], a[1]], [b[0], b[1]]);
      }
      for (const holeVerts of holes) {
        for (let i = 0; i < holeVerts.length; i++) {
          const a = holeVerts[i];
          const b = holeVerts[(i + 1) % holeVerts.length];
          line([a[0], a[1]], [b[0], b[1]]);
        }
      }
    }
  });
  return extrude(thickness * 2, thickness, s).remove().scope(target);
}

/**
 * Cut a 2D polygon (with optional nested hole loops) cleanly through `target` using
 * FluidCAD's scoped `extrude(...).remove().scope(target)`, preserving inner islands.
 */
export function cutPolygonWithHoles(
  target: ISceneObject,
  exterior: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
  thickness: number,
): ISceneObject {
  return cutRegionsWithHoles(target, [{ exterior, holes }], thickness);
}

/**
 * Extrude an oriented 2D rectangle.
 * When `throughCut` is true, extrudes from `-height` to `+2 * height` to cleanly cut through a panel.
 * Otherwise extrudes from `0` to `height`.
 */
export function extrudeOrientedRect(
  originX: number,
  originY: number,
  angleDeg: number,
  localX: number,
  localY: number,
  width: number,
  height: number,
  extrudeThickness: number,
  throughCut = false,
): ISceneObject {
  const normalized = ((angleDeg % 360) + 360) % 360;
  const s = sketch('xy', () => {
    if (normalized === 0) {
      rect([originX + localX, originY + localY], width, height);
    } else {
      const corners: Point2D[] = [
        transformPoint2D(localX, localY, originX, originY, angleDeg),
        transformPoint2D(localX + width, localY, originX, originY, angleDeg),
        transformPoint2D(localX + width, localY + height, originX, originY, angleDeg),
        transformPoint2D(localX, localY + height, originX, originY, angleDeg),
      ];
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        line([a[0], a[1]], [b[0], b[1]]);
      }
    }
  });

  if (throughCut) {
    return extrude(extrudeThickness * 2, extrudeThickness, s).new();
  }
  return extrude(extrudeThickness, s).new();
}

export function extrudeCircle(
  x: number,
  y: number,
  radius: number,
  extrudeThickness: number,
  throughCut = false,
): ISceneObject {
  if (radius <= 0) {
    throw new Error(`Circle radius must be positive, got ${radius}.`);
  }
  const s = sketch('xy', () => {
    // FluidCAD circle() takes diameter, not radius.
    circle([x, y], radius * 2);
  });
  if (throughCut) {
    return extrude(extrudeThickness * 2, extrudeThickness, s).new();
  }
  return extrude(extrudeThickness, s).new();
}
