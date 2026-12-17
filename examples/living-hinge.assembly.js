import { insert, line, part, select, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { bend, rebend, sheetMetal, tab, unbend } from 'fluidcad/sheet-metal';
import { cutCircles, livingHinge } from '../dist/index.js';

const thickness = 3.1;
const legA = 32;
const bendWidth = 22;
const legB = 32;
const totalLen = legA + bendWidth + legB;
const height = 36;
const kFactor = 0.5;
const insideRadius = bendWidth / (Math.PI / 2) - kFactor * thickness;

function buildHingedStrip(bent) {
  sheetMetal(thickness).radius(insideRadius).kFactor(kFactor);
  sketch('xy', () => rect([0, 0], totalLen, height));
  let body = tab();
  body = cutCircles(body, thickness, [
    { radius: 3, x: 12, y: height / 2 },
    { radius: 3, x: totalLen - 12, y: height / 2 },
  ]);
  if (bent) {
    const foldSketch = sketch(select(face().planar().facing('z')), () => {
      const fold = line([legA + bendWidth / 2, 0], [legA + bendWidth / 2, height]);
      return { fold };
    });
    const fold = bend(foldSketch.geometries.fold).angle(90);
    const flat = unbend(fold);
    livingHinge(select(face().planar().facing('z')), {
      x: legA,
      width: bendWidth,
      pitch: 2,
      bridge: 4.5,
      slotWidth: 0.5,
    });
    rebend(flat);
  } else {
    livingHinge(select(face().planar().facing('z')), {
      x: legA,
      width: bendWidth,
      pitch: 2,
      bridge: 4.5,
      slotWidth: 0.5,
    });
  }
}

export const flatBracket = part('Flat Developed Bracket', () => buildHingedStrip(false));
export const bentBracket = part('3D Bent Bracket', () => buildHingedStrip(true));

// Flat cut-ready panel on the left, 90-degree bent sheet-metal bracket on the right
insert(flatBracket).grounded();
insert(bentBracket).translate(totalLen + 20, 0, 0).grounded();
