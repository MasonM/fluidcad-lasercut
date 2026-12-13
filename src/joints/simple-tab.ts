import { directionToAngle, orientedRectShape, type SketchShape2D } from '../geometry.js';
import type { SimpleTab, SimpleTabHole } from '../types.js';

export function buildSimpleTabShape(tab: SimpleTab, thickness: number): SketchShape2D {
  const [width, depth, height] = tab.dimensions ?? [thickness, thickness, thickness];
  const angle = directionToAngle(tab.direction);
  return orientedRectShape(
    tab.x,
    tab.y,
    angle,
    -width / 2,
    0,
    width,
    depth,
    height,
  );
}

export function buildSimpleTabHoleShape(hole: SimpleTabHole, thickness: number): SketchShape2D {
  const [width, depth, height] = hole.dimensions ?? [thickness, thickness, thickness];
  if (hole.direction === 'mid') {
    return orientedRectShape(
      hole.x,
      hole.y,
      hole.rotation ?? 0,
      0,
      0,
      width,
      depth,
      height,
    );
  }
  // Matches lasercut.scad: rotate(angle - 180) translate([-w/2, -d]) => extends +d along `direction`.
  const angle = directionToAngle(hole.direction);
  return orientedRectShape(
    hole.x,
    hole.y,
    angle,
    -width / 2,
    0,
    width,
    depth,
    height,
  );
}
