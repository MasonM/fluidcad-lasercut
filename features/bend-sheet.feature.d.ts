import type { ISceneObject } from 'fluidcad/core';

export interface BendSheetFeatureOptions {
  /** Local X where the bend zone begins (default: 0). */
  x?: number;
  /** Developed length of the bend zone at mid-thickness (default: 10). */
  width?: number;
  /** Bend angle in degrees strictly between -180 and 180 (default: 90). */
  angle?: number;
  /** Number of faceted preview slices (default: 24). */
  steps?: number;
}

export declare const bendSheet: (
  solid?: ISceneObject,
  options?: BendSheetFeatureOptions,
) => ISceneObject;
