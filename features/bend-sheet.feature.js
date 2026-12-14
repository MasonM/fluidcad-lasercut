import { Feature, defineFeature } from 'fluidcad/sdk';
import { BooleanOps, ShapeFactory, ShapeOps } from 'fluidcad/sdk/kernel';
import { Matrix4 } from 'fluidcad/math';

/**
 * Find the currently live solid(s) to bend: uses `target` directly if it still holds
 * live solids, otherwise falls back to the live solids currently in scope in `ctx`
 * (matching FluidCAD's modifier convention when earlier features replaced `target`).
 */
function resolveLiveSolids(target, ctx, excludeId) {
  const result = new Map();
  if (target) {
    for (const shape of target.getShapes({ excludeMeta: false }, 'solid')) {
      result.set(shape, target);
    }
  }
  if (result.size > 0) {
    return result;
  }
  for (const obj of ctx.getSceneObjects()) {
    if (obj.id === excludeId) continue;
    for (const shape of obj.getShapes({ excludeMeta: false }, 'solid')) {
      result.set(shape, obj);
    }
  }
  return result;
}

export class BendSheet extends Feature.with({
  solid: {
    picker: 'solid',
    optional: true,
    label: 'Sheet',
    description: 'The XY sheet solid to bend about local Y (defaults to the active solid in scope).',
  },
  x: {
    type: 'length',
    default: 0,
    label: 'Bend start X',
    description: 'Local X where the bend zone begins.',
  },
  width: {
    type: 'length',
    default: 10,
    min: 0,
    label: 'Bend width',
    description: 'Developed length of the bend zone at mid-thickness.',
  },
  angle: {
    type: 'angle',
    default: 90,
    min: -179.9,
    max: 179.9,
    label: 'Bend angle',
    description: 'Bend angle in degrees (positive turns +X toward -Z; negative turns +X toward +Z).',
  },
  steps: {
    type: 'integer',
    default: 24,
    min: 1,
    display: 'stepper',
    label: 'Facet steps',
    description: 'Number of faceted bend slices for the 3D preview.',
  },
}) {
  static id = 'bendSheet';

  build(ctx) {
    const { solid, x, width, angle, steps } = this.values;
    if (!(width > 0)) {
      throw new Error(`bendSheet: bend width must be positive, got ${width}.`);
    }
    if (!Number.isFinite(angle) || Math.abs(angle) >= 180) {
      throw new Error(`bendSheet: angle must be strictly between -180 and 180 degrees, got ${angle}.`);
    }
    if (angle === 0) {
      return;
    }

    const targets = resolveLiveSolids(solid, ctx, this.id);
    if (targets.size === 0) {
      throw new Error('bendSheet: no live solid found to bend.');
    }

    const angleRad = (angle * Math.PI) / 180;
    const radius = width / angleRad;
    const newShapes = [];

    for (const [shape, owner] of targets) {
      const box = ShapeOps.getExactBoundingBox(shape);
      const thickness = box.maxZ - box.minZ;
      const zMid = (box.minZ + box.maxZ) / 2;
      if (!(thickness > 1e-6)) {
        throw new Error(`bendSheet: sheet thickness must be positive, got ${thickness}.`);
      }
      if (Math.abs(radius) <= thickness / 2) {
        throw new Error(
          `bendSheet: bend inner radius must be positive (|radius|=${Math.abs(radius).toFixed(3)} <= thickness/2=${(thickness / 2).toFixed(3)}).`,
        );
      }

      const extent = Math.max(2000, Math.abs(x) + width * 10 + thickness * 10);
      const overlap = thickness * Math.tan(Math.abs(angleRad) / steps / 2) + 0.001;

      const makeSlab = (xMin, xMax) =>
        this.occ(({ oc, track }) => {
          const p1 = new oc.gp_Pnt(xMin, -extent, -extent);
          const p2 = new oc.gp_Pnt(xMax, extent, extent);
          const maker = new oc.BRepPrimAPI_MakeBox(p1, p2);
          return ShapeFactory.fromShape(track(maker.Shape()));
        });

      const sliceCommon = (xMin, xMax) => {
        const slab = makeSlab(xMin, xMax);
        const res = BooleanOps.common([shape, slab]);
        slab.dispose();
        return res.result;
      };

      const pieces = [];
      try {
        // Rigid section before the bend: [-extent, x]
        pieces.push(...sliceCommon(-extent, x));

        // Faceted bend slices across [x, x + width]
        for (let i = 0; i < steps; i++) {
          const lo = Math.max(x, x + (i * width) / steps - overlap);
          const hi = Math.min(x + width, x + ((i + 1) * width) / steps + overlap);
          const u = ((i + 0.5) * width) / steps;
          const aRad = (angleRad * (i + 0.5)) / steps;
          const mat = Matrix4.fromTranslation(
            x + radius * Math.sin(aRad),
            0,
            zMid + radius * (Math.cos(aRad) - 1),
          )
            .multiply(Matrix4.fromRotationY(aRad))
            .multiply(Matrix4.fromTranslation(-x - u, 0, -zMid));

          for (const rawSlice of sliceCommon(lo, hi)) {
            const moved = ShapeOps.transform(rawSlice, mat);
            rawSlice.dispose();
            pieces.push(moved);
          }
        }

        // Rigid section after the bend: [x + width, extent]
        const endMat = Matrix4.fromTranslation(
          x + radius * Math.sin(angleRad),
          0,
          zMid + radius * (Math.cos(angleRad) - 1),
        )
          .multiply(Matrix4.fromRotationY(angleRad))
          .multiply(Matrix4.fromTranslation(-x - width, 0, -zMid));

        for (const rawEnd of sliceCommon(x + width, extent)) {
          const moved = ShapeOps.transform(rawEnd, endMat);
          rawEnd.dispose();
          pieces.push(moved);
        }

        const fused = BooleanOps.fuse(pieces);
        try {
          if (!fused.result || fused.result.length === 0) {
            throw new Error('bendSheet: fusing bend slices produced no solid.');
          }
          owner.removeShape(shape, this, fused.result);
          newShapes.push(...fused.result);
        } finally {
          fused.dispose();
        }
      } finally {
        for (const p of pieces) {
          p.dispose();
        }
      }
    }

    this.addShapes(newShapes);
  }
}

export const bendSheet = defineFeature(BendSheet, {
  label: 'Bend Sheet',
  description: 'Apply a faceted 3D preview bend about local Y across a sheet bend zone.',
  group: 'modify',
  call: ['solid', { x: 'x', width: 'width', angle: 'angle', steps: 'steps' }],
});
