import { getSceneManager } from 'fluidcad';
import { common, extrude, fuse, rotate, sketch, translate } from 'fluidcad/core';
import type { ISceneObject } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { markBendEncountered, shouldUnbendForFlat } from './context.js';
import type { LasercutBendOptions } from './types.js';

function makeSlab(xMin: number, xMax: number, extent: number): ISceneObject {
  const s = sketch('xy', () => {
    rect([xMin, -extent], xMax - xMin, extent * 2);
  });
  return extrude(extent, extent, s).new();
}

/**
 * Assembly-preview faceted bend about local Y of an XY sheet extruded in `+Z`,
 * matching `lasercutBend()` in `lasercut.scad`.
 *
 * - `x` is the start of the bend along local X; `width` is its developed length at mid-thickness.
 * - Positive `angle` (degrees) turns `+X` toward `-Z`; negative `angle` turns `+X` toward `+Z`.
 * - Rigid ends keep their exact dimensions.
 * - During `exportFlatSvg()` (when `isFlatExport()` is true), returns `body` untouched so the
 *   exported cut sheet always carries the flat developed strip.
 */
export function lasercutBend(
  body: ISceneObject | null,
  options: LasercutBendOptions,
): ISceneObject | null {
  const { thickness, x, width, angle, steps = 24 } = options;

  if (!Number.isFinite(thickness) || thickness <= 0 || !Number.isFinite(width) || width <= 0) {
    throw new Error(`Bend dimensions must be positive, got thickness=${thickness}, width=${width}.`);
  }
  if (!Number.isFinite(angle) || Math.abs(angle) >= 180) {
    throw new Error(`Bend angle must be strictly between -180 and 180 degrees, got ${angle}.`);
  }
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error(`Bend steps must be a positive integer, got ${steps}.`);
  }

  if (!body || angle === 0) {
    return body;
  }
  const activePart = getSceneManager()?.currentScene?.getActivePart?.() as {
    partName?: string;
  } | null;
  markBendEncountered(activePart?.partName);
  if (shouldUnbendForFlat()) {
    return body;
  }

  const angleRad = (angle * Math.PI) / 180;
  const radius = width / angleRad;
  if (Math.abs(radius) <= thickness / 2) {
    throw new Error(
      `Bend inner radius must be positive (|radius|=${Math.abs(radius).toFixed(3)} <= thickness/2=${(thickness / 2).toFixed(3)}).`,
    );
  }

  const extent = Math.max(2000, Math.abs(x) + width * 10 + thickness * 10);
  // Small slice overlap prevents cracks on the outside of the curve in 3D preview.
  const overlap = thickness * Math.tan((Math.abs(angleRad) / steps) / 2) + 0.001;

  const pieces: ISceneObject[] = [];

  // Rigid section before the bend: [-extent, x]
  const leftClone = translate(0, 0, 0, true, body);
  pieces.push(common(leftClone, makeSlab(-extent, x, extent)));

  // Faceted bend slices across [x, x + width]
  for (let i = 0; i < steps; i++) {
    const lo = Math.max(x, x + (i * width) / steps - overlap);
    const hi = Math.min(x + width, x + ((i + 1) * width) / steps + overlap);
    const u = ((i + 0.5) * width) / steps;
    const aDeg = (angle * (i + 0.5)) / steps;
    const aRad = (aDeg * Math.PI) / 180;

    const sliceClone = translate(0, 0, 0, true, body);
    const slice = common(sliceClone, makeSlab(lo, hi, extent));
    translate(-x - u, 0, -thickness / 2, slice);
    rotate('y', aDeg, slice);
    translate(
      x + radius * Math.sin(aRad),
      0,
      thickness / 2 + radius * (Math.cos(aRad) - 1),
      slice,
    );
    pieces.push(slice);
  }

  // Rigid section after the bend: [x + width, extent] — consumes original `body`
  const rightPiece = common(body, makeSlab(x + width, extent, extent));
  translate(-x - width, 0, -thickness / 2, rightPiece);
  rotate('y', angle, rightPiece);
  translate(
    x + radius * Math.sin(angleRad),
    0,
    thickness / 2 + radius * (Math.cos(angleRad) - 1),
    rightPiece,
  );
  pieces.push(rightPiece);

  return fuse(...pieces);
}
