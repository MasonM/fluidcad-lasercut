import { assembly, insert } from 'fluidcad/core';
import { fingerJointBase, fingerJointWall } from '../parts/finger-joint-panels.part.js';
import { livingHingeBracket } from '../parts/living-hinge-bracket.part.js';

const thickness = 3.1;
const baseDepth = 80;

export const lasercutShowcase = assembly('Lasercut Showcase', () => {
  // Interlocked finger-joint corner
  insert(fingerJointBase).name('Finger Joint Base').grounded();
  insert(fingerJointWall)
    .rotate('x', 90)
    .translate(0, baseDepth + thickness, thickness)
    .name('Finger Joint Wall')
    .grounded();

  // Flat cut-ready living hinge bracket next to its 90-degree bent 3D preview
  insert(livingHingeBracket, 'Flat').translate(82, 0, 0).name('Living Hinge (Flat)').grounded();
  insert(livingHingeBracket, 'Bent').translate(82, 48, 0).name('Living Hinge (Bent)').grounded();
});
