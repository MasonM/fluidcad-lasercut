import { part } from 'fluidcad/core';
import { lasercutoutSquare } from '../dist/index.js';

export const thickness = 3.1;
export const x = 100;
export const y = 200;
export const height = 75;

export const supportPanel = part('Support Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y: height,
    simpleTabHoles: [
      { direction: 'mid', x: x * 0.25 - thickness / 2, y: height / 2 },
      { direction: 'mid', x: x * 0.75 - thickness / 2, y: height / 2 },
    ],
    circlesRemove: [{ radius: 8, x: x / 2, y: height / 4 }],
  });
});

export const strutPanel = part('Strut Panel', () => {
  const strutLen = y - thickness * 6;
  lasercutoutSquare({
    thickness,
    x,
    y: strutLen,
    simpleTabs: [
      { direction: 'up', x: x * 0.75, y: strutLen },
      { direction: 'up', x: x * 0.25, y: strutLen },
      { direction: 'down', x: x * 0.75, y: 0 },
      { direction: 'down', x: x * 0.25, y: 0 },
    ],
    cutouts: [{ x: x / 4, y: strutLen / 2 - 10, width: x / 2, height: 20 }],
  });
});
