import { circle, configurations, extrude, param, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { bendSheet } from '../features/bend-sheet.feature.js';
import { livingHinge } from '../features/living-hinge.feature.js';

export const livingHingeBracket = part('Living Hinge Bracket', () => {
  configurations({
    Bent: { 'Bend Angle': -90 },
    Flat: { 'Bend Angle': 0 },
  });

  const thickness = param('Thickness', 3.1, 'number', { min: 0.5, description: 'Sheet material thickness.' });
  const legLength = param('Leg Length', 32, 'number', { min: 10, description: 'Length of each rigid leg on either side of the hinge.' });
  const bendWidth = param('Bend Width', 22, 'number', { min: 6, description: 'Developed width of the living hinge zone.' });
  const height = param('Height', 36, 'number', { min: 12, description: 'Bracket width along the bend axis.' });
  const bendAngle = param('Bend Angle', -90, 'number', { min: -175, max: 175, description: '3D preview bend angle in degrees (0 for flat cut layout).' });

  const totalLen = legLength * 2 + bendWidth;

  sketch('xy', () => rect([0, 0], totalLen, height));
  let body = extrude(thickness);

  body = livingHinge(body.endFaces(), {
    x: legLength,
    width: bendWidth,
    pitch: 2,
    bridge: 4.5,
    slotWidth: 0.5,
  });

  sketch('xy', () => {
    circle([12, height / 2], 3);
    circle([totalLen - 12, height / 2], 3);
  });
  body = extrude(thickness).remove();

  if (bendAngle !== 0) {
    bendSheet(body, { x: legLength, width: bendWidth, angle: bendAngle, steps: 18 });
  }
});
