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

export type SketchShape2D =
  | {
      kind: 'rect';
      originX: number;
      originY: number;
      angleDeg: number;
      localX: number;
      localY: number;
      width: number;
      height: number;
      extrudeHeight: number;
      bounds: Bounds2D;
    }
  | {
      kind: 'circle';
      x: number;
      y: number;
      radius: number;
      extrudeHeight: number;
      bounds: Bounds2D;
    };

export function orientedRectShape(
  originX: number,
  originY: number,
  angleDeg: number,
  localX: number,
  localY: number,
  width: number,
  height: number,
  extrudeHeight: number,
): SketchShape2D {
  const normalized = ((angleDeg % 360) + 360) % 360;
  let bounds: Bounds2D;
  if (normalized === 0) {
    bounds = {
      minX: originX + localX,
      maxX: originX + localX + width,
      minY: originY + localY,
      maxY: originY + localY + height,
    };
  } else {
    bounds = boundsOfPoints([
      transformPoint2D(localX, localY, originX, originY, angleDeg),
      transformPoint2D(localX + width, localY, originX, originY, angleDeg),
      transformPoint2D(localX + width, localY + height, originX, originY, angleDeg),
      transformPoint2D(localX, localY + height, originX, originY, angleDeg),
    ]);
  }
  return {
    kind: 'rect',
    originX,
    originY,
    angleDeg,
    localX,
    localY,
    width,
    height,
    extrudeHeight,
    bounds,
  };
}

export function circleShape(
  x: number,
  y: number,
  radius: number,
  extrudeHeight: number,
): SketchShape2D {
  if (radius <= 0) {
    throw new Error(`Circle radius must be positive, got ${radius}.`);
  }
  return {
    kind: 'circle',
    x,
    y,
    radius,
    extrudeHeight,
    bounds: {
      minX: x - radius,
      maxX: x + radius,
      minY: y - radius,
      maxY: y + radius,
    },
  };
}

function drawSketchShape2D(shape: SketchShape2D): void {
  if (shape.kind === 'circle') {
    // FluidCAD circle() takes diameter, not radius.
    circle([shape.x, shape.y], shape.radius * 2);
    return;
  }
  const normalized = ((shape.angleDeg % 360) + 360) % 360;
  if (normalized === 0) {
    rect([shape.originX + shape.localX, shape.originY + shape.localY], shape.width, shape.height);
    return;
  }
  const corners: Point2D[] = [
    transformPoint2D(shape.localX, shape.localY, shape.originX, shape.originY, shape.angleDeg),
    transformPoint2D(shape.localX + shape.width, shape.localY, shape.originX, shape.originY, shape.angleDeg),
    transformPoint2D(shape.localX + shape.width, shape.localY + shape.height, shape.originX, shape.originY, shape.angleDeg),
    transformPoint2D(shape.localX, shape.localY + shape.height, shape.originX, shape.originY, shape.angleDeg),
  ];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    line([a[0], a[1]], [b[0], b[1]]);
  }
}

function boundsOverlap2D(a: Bounds2D, b: Bounds2D, pad: number): boolean {
  return (
    a.minX <= b.maxX + pad &&
    a.maxX >= b.minX - pad &&
    a.minY <= b.maxY + pad &&
    a.maxY >= b.minY - pad
  );
}

/**
 * Partition 2D sketch shapes into minimal disjoint batches sharing the same `extrudeHeight`
 * so each batch can be drawn in one `sketch()` and extruded in a single OCCT boolean pass
 * without self-intersecting or touching profiles in the same sketch.
 */
export function packDisjointBatches(
  shapes: readonly SketchShape2D[],
  pad = 1e-3,
): SketchShape2D[][] {
  const batches: SketchShape2D[][] = [];
  for (const shape of shapes) {
    let placed = false;
    for (const batch of batches) {
      if (batch[0].extrudeHeight !== shape.extrudeHeight) {
        continue;
      }
      if (!batch.some((other) => boundsOverlap2D(other.bounds, shape.bounds, pad))) {
        batch.push(shape);
        placed = true;
        break;
      }
    }
    if (!placed) {
      batches.push([shape]);
    }
  }
  return batches;
}

/** Extrude additive 2D shapes in minimal disjoint batches (one `sketch` + `extrude` per batch). */
export function extrudeAdditiveBatches(shapes: readonly SketchShape2D[]): ISceneObject[] {
  return packDisjointBatches(shapes).map((batch) => {
    const s = sketch('xy', () => {
      for (const shape of batch) {
        drawSketchShape2D(shape);
      }
    });
    return extrude(batch[0].extrudeHeight, s).new();
  });
}

/** Cut subtractive 2D shapes through `target` in minimal disjoint batches (one boolean cut per batch). */
export function cutSubtractiveBatches(
  target: ISceneObject,
  shapes: readonly SketchShape2D[],
): ISceneObject {
  let body = target;
  for (const batch of packDisjointBatches(shapes)) {
    const h = batch[0].extrudeHeight;
    const s = sketch('xy', () => {
      for (const shape of batch) {
        drawSketchShape2D(shape);
      }
    });
    body = extrude(h * 2, h, s).remove().scope(body);
  }
  return body;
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
  const shape = orientedRectShape(originX, originY, angleDeg, localX, localY, width, height, extrudeThickness);
  const s = sketch('xy', () => {
    drawSketchShape2D(shape);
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
  const shape = circleShape(x, y, radius, extrudeThickness);
  const s = sketch('xy', () => {
    drawSketchShape2D(shape);
  });
  if (throughCut) {
    return extrude(extrudeThickness * 2, extrudeThickness, s).new();
  }
  return extrude(extrudeThickness, s).new();
}
