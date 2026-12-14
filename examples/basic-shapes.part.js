import { extrude, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { extrudePolygon } from '../dist/index.js';

const thickness = 3.1;
const x = 50;
const y = 100;

export const rectangle = part('Rectangle', () => {
  sketch('xy', () => rect([0, 0], x, y));
  extrude(thickness);
});

export const lBracket = part('L-Bracket', () => {
  extrudePolygon(
    [
      [0, 0],
      [x, 0],
      [x, y],
      [x / 2, y],
      [x / 2, y / 2],
      [0, y / 2],
    ],
    thickness,
  );
});
