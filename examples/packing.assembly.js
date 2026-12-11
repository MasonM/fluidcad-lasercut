import { insert, part } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from '../dist/index.js';

const thickness = 3.1;

// Two concave L-brackets that interlock closely when packed with --pack
export const lBracket = part('L-Bracket', () => {
  lasercutout({
    thickness,
    points: [
      [0, 0],
      [70, 0],
      [70, 22],
      [22, 22],
      [22, 70],
      [0, 70],
    ],
    circlesRemove: [
      { radius: 3, x: 11, y: 11 },
      { radius: 3, x: 58, y: 11 },
      { radius: 3, x: 11, y: 58 },
    ],
  });
});

// Named faceplate with flipForCut: stays unrotated (0 deg), reserves its bounding box,
// and records its [dx, dy] translation in lasercut-panel-offsets metadata.
export const faceplate = part('Faceplate', () => {
  lasercutout({
    thickness,
    points: [
      [0, 0],
      [65, 0],
      [65, 25],
      [45, 25],
      [45, 50],
      [0, 50],
    ],
    circlesRemove: [
      { radius: 6, x: 20, y: 25 },
      { radius: 2.5, x: 55, y: 12 },
    ],
    partId: 'faceplate',
    flipForCut: true,
  });
});

export const gusset = part('Gusset', () => {
  lasercutoutSquare({
    thickness,
    x: 24,
    y: 24,
    circlesRemove: [{ radius: 4, x: 12, y: 12 }],
  });
});

insert(lBracket).name('Bracket A').grounded();
insert(lBracket).translate(80, 0, 0).name('Bracket B').grounded();
insert(faceplate).translate(160, 0, 0).grounded();
insert(gusset).translate(235, 0, 0).name('Gusset A').grounded();
insert(gusset).translate(270, 0, 0).name('Gusset B').grounded();
