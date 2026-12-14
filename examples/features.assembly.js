import { circle, extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { addRects, cutCircles, cutRects } from '../dist/index.js';

const thickness = 3.1;

// Panel demonstrating native FluidCAD bosses + addRects, cutCircles, and cutRects
export const featurePlate = part('Feature Plate', () => {
  sketch('xy', () => rect([0, 0], 75, 55));
  let body = extrude(thickness);

  // Add circular mounting ears with native FluidCAD sketches (extrude fuses by default)
  sketch('xy', () => {
    circle([0, 27.5], 8);
    circle([75, 27.5], 8);
  });
  body = extrude(thickness);

  // Add a rectangular alignment boss along the bottom edge
  body = addRects(body, thickness, [
    { x: 30, y: -5, width: 15, height: 5 },
  ]);

  // Cut mounting holes, an interior hole, and a semicircular edge notch
  body = cutCircles(body, thickness, [
    { radius: 3, x: 0, y: 27.5 },
    { radius: 3, x: 75, y: 27.5 },
    { radius: 6, x: 18, y: 38 },
    { radius: 7, x: 37.5, y: 55 },
  ]);

  // Cut axis-aligned and rotated rectangular windows
  cutRects(body, thickness, [
    { x: 12, y: 10, width: 24, height: 14 },
    { x: 52, y: 14, width: 16, height: 10, rotation: 30 },
  ]);
});

// Two panels joined in a 3D cross-lap joint using matching half-height slots via cutRects
export const crossSlitTop = part('Cross Panel A', () => {
  sketch('xy', () => rect([0, 0], 60, 45));
  const body = extrude(thickness);
  cutRects(body, thickness, [
    { x: 30 - thickness / 2, y: 22.5, width: thickness, height: 22.5 },
  ]);
});

export const crossSlitBottom = part('Cross Panel B', () => {
  sketch('xy', () => rect([0, 0], 60, 45));
  const body = extrude(thickness);
  cutRects(body, thickness, [
    { x: 30 - thickness / 2, y: 0, width: thickness, height: 22.5 },
  ]);
});

insert(featurePlate).grounded();
insert(crossSlitTop).rotate('x', 90).translate(105, 30 + thickness / 2, 0).grounded();
insert(crossSlitBottom).rotate('x', 90).rotate('z', 90).translate(135 - thickness / 2, 0, 0).grounded();
