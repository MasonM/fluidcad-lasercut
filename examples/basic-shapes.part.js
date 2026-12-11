import { part } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from '../dist/index.js';

const thickness = 3.1;
const x = 50;
const y = 100;

export const rectangle = part('Rectangle', () => {
  lasercutoutSquare({ thickness, x, y });
});

export const lBracket = part('L-Bracket', () => {
  lasercutout({
    thickness,
    points: [
      [0, 0],
      [x, 0],
      [x, y],
      [x / 2, y],
      [x / 2, y / 2],
      [0, y / 2],
    ],
  });
});
