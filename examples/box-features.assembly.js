import { insert } from 'fluidcad/core';
import { lasercutoutBox } from '../dist/index.js';

const thickness = 3.1;

const enclosure = lasercutoutBox({
  name: 'Enclosure',
  thickness,
  x: 100,
  y: 70,
  z: 55,
  sides: 6,
  numFingers: 3,
  sideOptions: {
    top: {
      partId: 'enclosure_lid',
      flipForCut: true,
      circlesRemove: [
        { radius: 14, x: 47, y: 32 },
        { radius: 2.5, x: 10, y: 10 },
        { radius: 2.5, x: 84, y: 10 },
        { radius: 2.5, x: 10, y: 54 },
        { radius: 2.5, x: 84, y: 54 },
      ],
    },
    front: {
      cutouts: [{ x: 14, y: 14, width: 42, height: 22 }],
      circlesRemove: [
        { radius: 4, x: 70, y: 25 },
        { radius: 4, x: 82, y: 25 },
      ],
    },
    left: {
      cutouts: [
        { x: 12, y: 12, width: 4, height: 40 },
        { x: 22, y: 12, width: 4, height: 40 },
        { x: 32, y: 12, width: 4, height: 40 },
      ],
    },
  },
});

insert(enclosure).grounded();
