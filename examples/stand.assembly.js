import { insert } from 'fluidcad/core';
import { lasercutoutBox } from '../dist/index.js';
import { height, strutPanel, supportPanel, thickness, x, y } from './panels.part.js';

const z = 50;

insert(supportPanel).rotate('x', 90).translate(0, thickness * 3, 0).name('Support Left').grounded();
insert(supportPanel).rotate('x', 90).translate(0, y - thickness * 2, 0).name('Support Right').grounded();
insert(strutPanel).translate(0, thickness * 3, height / 2).grounded();

const topBox = lasercutoutBox({
  name: 'Top Box',
  thickness,
  x,
  y,
  z,
  sides: 6,
  numFingers: 4,
  sideOptions: {
    top: {
      circlesRemove: [{ radius: x / 4, x: x / 2 - thickness, y: y / 2 - thickness }],
    },
  },
});

insert(topBox).translate(0, 0, height).grounded();
