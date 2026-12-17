import { circle, configurations, extrude, line, param, part, select, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { bend, rebend, sheetMetal, tab, unbend } from 'fluidcad/sheet-metal';
import { livingHinge } from '../features/living-hinge.feature.js';

export const livingHingeBracket = part('Living Hinge Bracket', () => {
  configurations({
    Bent: { 'Bend Angle': 90 },
    Flat: { 'Bend Angle': 0 },
  });

  const thickness = param('Thickness', 3.1, 'number', { min: 0.5, description: 'Sheet material thickness.' });
  const legLength = param('Leg Length', 32, 'number', { min: 10, description: 'Length of each rigid leg on either side of the hinge.' });
  const bendWidth = param('Bend Width', 22, 'number', { min: 6, description: 'Developed width of the living hinge zone.' });
  const height = param('Height', 36, 'number', { min: 12, description: 'Bracket width along the bend axis.' });
  const bendAngle = param('Bend Angle', 90, 'number', { min: -175, max: 175, description: 'Bend angle in degrees (positive folds up, negative folds down, 0 stays flat).' });

  const totalLen = legLength * 2 + bendWidth;
  const kFactor = 0.5;
  const absAngle = Math.abs(bendAngle);
  const insideRadius = absAngle > 0
    ? bendWidth / ((absAngle * Math.PI) / 180) - kFactor * thickness
    : thickness;

  sheetMetal(thickness).radius(insideRadius).kFactor(kFactor);

  sketch('xy', () => rect([0, 0], totalLen, height));
  const base = tab();

  sketch('xy', () => {
    circle([12, height / 2], 6);
    circle([totalLen - 12, height / 2], 6);
  });
  extrude(thickness * 2, thickness).remove().scope(base);

  if (absAngle > 0) {
    const foldSketch = sketch(select(face().planar().facing('z')), () => {
      const fold = line([legLength + bendWidth / 2, 0], [legLength + bendWidth / 2, height]);
      return { fold };
    });
    const fold = bend(foldSketch.geometries.fold).angle(absAngle);
    if (bendAngle < 0) {
      fold.flip();
    }
    const flat = unbend(fold);
    livingHinge(select(face().planar().facing('z')), {
      x: legLength,
      width: bendWidth,
      pitch: 2,
      bridge: 4.5,
      slotWidth: 0.5,
    });
    rebend(flat);
  } else {
    livingHinge(select(face().planar().facing('z')), {
      x: legLength,
      width: bendWidth,
      pitch: 2,
      bridge: 4.5,
      slotWidth: 0.5,
    });
  }
});
