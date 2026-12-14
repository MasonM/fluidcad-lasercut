import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { cutCircles, cutMetadata, extrudePolygon } from '../dist/index.js';

const thickness = 3.1;

// Two concave L-brackets that interlock closely when packed with --pack
export const lBracket = part('L-Bracket', () => {
  const body = extrudePolygon(
    [
      [0, 0],
      [70, 0],
      [70, 22],
      [22, 22],
      [22, 70],
      [0, 70],
    ],
    thickness,
  );
  cutCircles(body, thickness, [
    { radius: 3, x: 11, y: 11 },
    { radius: 3, x: 58, y: 11 },
    { radius: 3, x: 11, y: 58 },
  ]);
});

// Named faceplate with flipForCut: stays unrotated (0 deg), reserves its bounding box,
// and records its [dx, dy] translation in lasercut-panel-offsets metadata.
export const faceplate = part('Faceplate', () => {
  cutMetadata({ partId: 'faceplate', flipForCut: true });
  const body = extrudePolygon(
    [
      [0, 0],
      [65, 0],
      [65, 25],
      [45, 25],
      [45, 50],
      [0, 50],
    ],
    thickness,
  );
  cutCircles(body, thickness, [
    { radius: 6, x: 20, y: 25 },
    { radius: 2.5, x: 55, y: 12 },
  ]);
});

export const gusset = part('Gusset', () => {
  sketch('xy', () => rect([0, 0], 24, 24));
  const body = extrude(thickness);
  cutCircles(body, thickness, [{ radius: 4, x: 12, y: 12 }]);
});

insert(lBracket).name('Bracket A').grounded();
insert(lBracket).translate(80, 0, 0).name('Bracket B').grounded();
insert(faceplate).translate(160, 0, 0).grounded();
insert(gusset).translate(235, 0, 0).name('Gusset A').grounded();
insert(gusset).translate(270, 0, 0).name('Gusset B').grounded();
