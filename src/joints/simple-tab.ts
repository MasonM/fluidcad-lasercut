import type { ISceneObject } from 'fluidcad/core';
import { directionToAngle, extrudeOrientedRect } from '../geometry.js';
import type { SimpleTab, SimpleTabHole } from '../types.js';

export function buildSimpleTab(tab: SimpleTab, thickness: number): ISceneObject {
  const [width, depth, height] = tab.dimensions ?? [thickness, thickness, thickness];
  const angle = directionToAngle(tab.direction);
  return extrudeOrientedRect(
    tab.x,
    tab.y,
    angle,
    -width / 2,
    0,
    width,
    depth,
    height,
    false,
  );
}

export function buildSimpleTabHole(hole: SimpleTabHole, thickness: number): ISceneObject {
  const [width, depth, height] = hole.dimensions ?? [thickness, thickness, thickness];
  if (hole.direction === 'mid') {
    return extrudeOrientedRect(
      hole.x,
      hole.y,
      hole.rotation ?? 0,
      0,
      0,
      width,
      depth,
      height,
      true,
    );
  }
  // Matches lasercut.scad: rotate(angle - 180) translate([-w/2, -d]) => extends +d along `direction`.
  const angle = directionToAngle(hole.direction);
  return extrudeOrientedRect(
    hole.x,
    hole.y,
    angle,
    -width / 2,
    0,
    width,
    depth,
    height,
    true,
  );
}
