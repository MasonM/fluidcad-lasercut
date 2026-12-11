import type { ISceneObject } from 'fluidcad/core';
import { directionToAngle, extrudeOrientedRect } from '../geometry.js';
import type { Bounds2D, FingerJoint } from '../types.js';

/** Small inward overlap so protruding fingers fuse cleanly with the panel edge. */
const FINGER_OVERLAP = 0.01;

export function buildFingerJointSolids(
  joint: FingerJoint,
  thickness: number,
  bounds: Bounds2D,
): ISceneObject[] {
  if (!Number.isInteger(joint.fingers) || joint.fingers < 1) {
    throw new Error(`FingerJoint.fingers must be a positive integer, got ${joint.fingers}.`);
  }

  const [depth, height] = joint.dimensions ?? [thickness, thickness];
  const angle = directionToAngle(joint.direction);

  let span: number;
  let originX: number;
  let originY: number;

  switch (joint.direction) {
    case 'up':
      span = bounds.maxX - bounds.minX;
      originX = bounds.minX;
      originY = bounds.maxY;
      break;
    case 'down':
      span = bounds.maxX - bounds.minX;
      originX = bounds.maxX;
      originY = bounds.minY;
      break;
    case 'left':
      span = bounds.maxY - bounds.minY;
      originX = bounds.minX;
      originY = bounds.minY;
      break;
    case 'right':
      span = bounds.maxY - bounds.minY;
      originX = bounds.maxX;
      originY = bounds.maxY;
      break;
  }

  const pitch = span / joint.fingers;
  const fingerWidth = pitch / 2;
  const solids: ISceneObject[] = [];

  for (let p = 0; p < joint.fingers; p++) {
    const localX = pitch * p + (joint.startWithTab ? 0 : fingerWidth);
    solids.push(
      extrudeOrientedRect(
        originX,
        originY,
        angle,
        localX,
        -FINGER_OVERLAP,
        fingerWidth,
        depth + FINGER_OVERLAP,
        height,
        false,
      ),
    );
  }

  return solids;
}
