import type { ISceneObject, ISelection } from 'fluidcad/core';

export interface LivingHingeFeatureOptions {
  /** Start X of the bend zone along the sheet X axis (default: 0). */
  x?: number;
  /** Developed width of the living hinge across the bend (default: 10). */
  width?: number;
  /** Start Y of the hinge slots (defaults to the picked face minimum Y). */
  y?: number;
  /** Height of the hinge along the bend axis (defaults to the full picked face height). */
  height?: number;
  /** Minimum spacing between alternating slot centres (defaults to thickness / 2). */
  pitch?: number;
  /** Uncut end bridge length (defaults to 2/3 of thickness). */
  bridge?: number;
  /** Width of each cut kerf slot (default: 0.4). */
  slotWidth?: number;
  /** Through-cut depth (defaults to the sheet thickness). */
  depth?: number;
}

export declare const livingHinge: (
  face: ISelection,
  options?: LivingHingeFeatureOptions,
) => ISceneObject;
