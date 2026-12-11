import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from '../dist/index.js';

const thickness = 3.1;

// Panel demonstrating circlesAdd, circlesRemove, and cutouts (axis-aligned & rotated)
export const featurePlate = part('Feature Plate', () => {
  lasercutoutSquare({
    thickness,
    x: 75,
    y: 55,
    circlesAdd: [
      { radius: 8, x: 0, y: 27.5 },
      { radius: 8, x: 75, y: 27.5 },
    ],
    circlesRemove: [
      { radius: 3, x: 0, y: 27.5 },
      { radius: 3, x: 75, y: 27.5 },
      { radius: 6, x: 18, y: 38 },
      { radius: 7, x: 37.5, y: 55 }, // semicircular edge notch
    ],
    cutouts: [
      { x: 12, y: 10, width: 24, height: 14 },
      { x: 52, y: 14, width: 16, height: 10, rotation: 30 },
    ],
  });
});

// Two panels joined in a 3D cross-lap joint using matching half-height slits
export const crossSlitTop = part('Cross Panel A', () => {
  lasercutoutSquare({
    thickness,
    x: 60,
    y: 45,
    slits: [{ direction: 'up', x: 30, y: 45, length: 22.5 }],
  });
});

export const crossSlitBottom = part('Cross Panel B', () => {
  lasercutoutSquare({
    thickness,
    x: 60,
    y: 45,
    slits: [{ direction: 'down', x: 30, y: 0, length: 22.5 }],
  });
});

insert(featurePlate).grounded();
insert(crossSlitTop).rotate('x', 90).translate(105, 30 + thickness / 2, 0).grounded();
insert(crossSlitBottom).rotate('x', 90).rotate('z', 90).translate(135 - thickness / 2, 0, 0).grounded();
