import { extrude, fuse, insert, part, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { fingerJoint } from '../dist/index.js';

const thickness = 3.1;
const x = 60;
const y = 80;
const wallHeight = 50;

export const basePanel = part('Base Panel', () => {
  sketch('xy', () => rect([0, 0], x, y));
  const body = extrude(thickness);
  fuse(
    body,
    fingerJoint(body.sideFaces(face().facing('y')), { fingers: 4, startWithTab: true }).new(),
    fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true }).new(),
  );
});

export const wallPanel = part('Wall Panel', () => {
  sketch('xy', () => rect([0, 0], x, wallHeight));
  const body = extrude(thickness);
  fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true });
});

// Left pair: exploded to show interlocking fingers
insert(basePanel).name('Base (Exploded)').grounded();
insert(wallPanel).rotate('x', 90).translate(0, y + thickness + 14, thickness + 10).name('Wall (Exploded)').grounded();

// Right pair: interlocked flush
insert(basePanel).translate(x + 25, 0, 0).name('Base (Joined)').grounded();
insert(wallPanel).rotate('x', 90).translate(x + 25, y + thickness, thickness).name('Wall (Joined)').grounded();
