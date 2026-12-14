import { extrude, fuse, part, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import {
  addRects,
  addTabs,
  cutCircles,
  cutRects,
  cutTabHoles,
  fingerJoint,
} from '../dist/index.js';

export const thickness = 3.1;
export const x = 100;
export const y = 200;
export const z = 50;
export const height = 75;

const ix = x - 2 * thickness;
const iy = y - 2 * thickness;
const iz = z - 2 * thickness;

/** Build a rectangular panel with finger joints on all four edges. */
function fingeredRect(w, h, fingers, edges) {
  sketch('xy', () => rect([0, 0], w, h));
  const body = extrude(thickness);
  return fuse(
    body,
    fingerJoint(body.sideFaces(face().facing('-y')), { fingers, startWithTab: edges.down }).new(),
    fingerJoint(body.sideFaces(face().facing('y')), { fingers, startWithTab: edges.up }).new(),
    fingerJoint(body.sideFaces(face().facing('-x')), { fingers, startWithTab: edges.left }).new(),
    fingerJoint(body.sideFaces(face().facing('x')), { fingers, startWithTab: edges.right }).new(),
  );
}

/** Fill the four thickness × thickness corner cubes so all 8 box corners close flush. */
function addBoxCorners(body, w, h) {
  return addRects(body, thickness, [
    { x: -thickness, y: -thickness, width: thickness, height: thickness },
    { x: w, y: -thickness, width: thickness, height: thickness },
    { x: -thickness, y: h, width: thickness, height: thickness },
    { x: w, y: h, width: thickness, height: thickness },
  ]);
}

export const supportPanel = part('Support Panel', () => {
  sketch('xy', () => rect([0, 0], x, height));
  let body = extrude(thickness);
  body = cutTabHoles(body, thickness, [
    { direction: 'mid', x: x * 0.25 - thickness / 2, y: height / 2 },
    { direction: 'mid', x: x * 0.75 - thickness / 2, y: height / 2 },
  ]);
  cutCircles(body, thickness, [{ radius: 8, x: x / 2, y: height / 4 }]);
});

export const strutPanel = part('Strut Panel', () => {
  const strutLen = y - thickness * 6;
  sketch('xy', () => rect([0, 0], x, strutLen));
  let body = extrude(thickness);
  body = addTabs(body, thickness, [
    { direction: 'up', x: x * 0.75, y: strutLen },
    { direction: 'up', x: x * 0.25, y: strutLen },
    { direction: 'down', x: x * 0.75, y: 0 },
    { direction: 'down', x: x * 0.25, y: 0 },
  ]);
  cutRects(body, thickness, [
    { x: x / 4, y: strutLen / 2 - 10, width: x / 2, height: 20 },
  ]);
});

export const boxBottom = part('Box Bottom', () => {
  const body = fingeredRect(ix, iy, 4, { down: true, up: true, left: true, right: true });
  addBoxCorners(body, ix, iy);
});

export const boxTop = part('Box Top', () => {
  let body = fingeredRect(ix, iy, 4, { down: true, up: true, left: true, right: true });
  body = addBoxCorners(body, ix, iy);
  cutCircles(body, thickness, [{ radius: x / 4, x: ix / 2, y: iy / 2 }]);
});

export const boxFrontBack = part('Box Front / Back', () => {
  fingeredRect(ix, iz, 4, { down: false, up: true, left: true, right: false });
});

export const boxLeftRight = part('Box Left / Right', () => {
  fingeredRect(iy, iz, 4, { down: true, up: false, left: false, right: true });
});
