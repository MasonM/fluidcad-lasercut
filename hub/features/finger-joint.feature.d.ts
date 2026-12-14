import type { ISceneObject, ISelection } from 'fluidcad/core';

export interface FingerJointFeatureOptions {
  /** Number of evenly spaced fingers along the picked edge (default: 4). */
  fingers?: number;
  /** Start the edge with a finger instead of a gap (default: true). */
  startWithTab?: boolean;
  /** Protrusion/notch depth perpendicular to the face (defaults to the face thickness). */
  depth?: number;
}

export declare const fingerJoint: (
  face: ISelection,
  options?: FingerJointFeatureOptions,
) => ISceneObject;
