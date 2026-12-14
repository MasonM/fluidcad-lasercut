import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { bendSheet, cutCircles, livingHinge } from '../dist/index.js';

const thickness = 3.1;
const legA = 32;
const bendWidth = 22;
const legB = 32;
const totalLen = legA + bendWidth + legB;
const height = 36;

function buildHingedStrip(bent) {
  sketch('xy', () => rect([0, 0], totalLen, height));
  let body = extrude(thickness);
  body = livingHinge(body.endFaces(), {
    x: legA,
    width: bendWidth,
    pitch: 2,
    bridge: 4.5,
    slotWidth: 0.5,
  });
  body = cutCircles(body, thickness, [
    { radius: 3, x: 12, y: height / 2 },
    { radius: 3, x: totalLen - 12, y: height / 2 },
  ]);
  if (bent) {
    bendSheet(body, { x: legA, width: bendWidth, angle: -90, steps: 18 });
  }
}

export const flatBracket = part('Flat Developed Bracket', () => {
  buildHingedStrip(false);
});

export const bentBracket = part('3D Bent Preview', () => {
  buildHingedStrip(true);
});

// Flat cut-ready panel on the left, 90-degree bent 3D preview on the right
insert(flatBracket).grounded();
insert(bentBracket).translate(totalLen + 20, 0, 0).grounded();
