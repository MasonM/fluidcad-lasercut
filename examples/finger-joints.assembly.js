import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from '../dist/index.js';

const thickness = 3.1;
const x = 60;
const y = 80;
const wallHeight = 50;

export const basePanel = part('Base Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y,
    fingerJoints: [
      { direction: 'up', startWithTab: true, fingers: 4 },
      { direction: 'down', startWithTab: true, fingers: 4 },
    ],
  });
});

export const wallPanel = part('Wall Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y: wallHeight,
    fingerJoints: [
      { direction: 'down', startWithTab: false, fingers: 4 },
    ],
  });
});

// Left pair: exploded to show complementary startWithTab=true / false fingers
insert(basePanel).name('Base (Exploded)').grounded();
insert(wallPanel).rotate('x', 90).translate(0, y + thickness + 14, thickness + 10).name('Wall (Exploded)').grounded();

// Right pair: interlocked flush
insert(basePanel).translate(x + 25, 0, 0).name('Base (Joined)').grounded();
insert(wallPanel).rotate('x', 90).translate(x + 25, y + thickness, thickness).name('Wall (Joined)').grounded();
