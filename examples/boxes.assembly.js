import { insert } from 'fluidcad/core';
import { lasercutoutBox } from '../dist/index.js';

const thickness = 3.1;
const x = 50;
const y = 50;
const z = 65;

for (const [index, sides] of [3, 4, 5, 6].entries()) {
  const box = lasercutoutBox({
    name: `${sides}-Sided Box`,
    thickness,
    x,
    y,
    z,
    sides,
    numFingers: 3,
  });
  insert(box).translate(index * 72, 0, 0).grounded();
}
