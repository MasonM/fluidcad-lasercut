import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { addTabs, cutTabHoles } from '../dist/index.js';

const thickness = 3.1;
const x = 50;
const y = 80;
const wallHeight = 55;

export const tabPanel = part('Tab Panel', () => {
  sketch('xy', () => rect([0, 0], x, y));
  const body = extrude(thickness);
  addTabs(body, thickness, [
    { direction: 'up', x: x / 2, y },
    { direction: 'down', x: x / 2, y: 0 },
  ]);
});

export const slotPanel = part('Slot Panel', () => {
  sketch('xy', () => rect([0, 0], x, wallHeight));
  const body = extrude(thickness);
  cutTabHoles(body, thickness, [
    { direction: 'mid', x: x / 2 - thickness / 2, y: 15 },
  ]);
});

// Left pair: exploded to show the tab and matching slot
insert(tabPanel).name('Tab Panel (Exploded)').grounded();
insert(slotPanel).rotate('x', 90).translate(0, y + 18, -15).name('Slot Panel (Exploded)').grounded();

// Right pair: assembled flush
insert(tabPanel).translate(x + 25, 0, 0).name('Tab Panel (Joined)').grounded();
insert(slotPanel).rotate('x', 90).translate(x + 25, y + thickness, -15).name('Slot Panel (Joined)').grounded();
