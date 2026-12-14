import { extrude, fuse, param, part, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { fingerJoint } from '../features/finger-joint.feature.js';

export const fingerJointBase = part('Finger Joint Base', () => {
  const thickness = param('Thickness', 3.1, 'number', { min: 0.5, description: 'Sheet material thickness.' });
  const width = param('Width', 60, 'number', { min: 10, description: 'Panel width along X.' });
  const depth = param('Depth', 80, 'number', { min: 10, description: 'Panel depth along Y.' });
  const fingers = param('Fingers', 4, 'number', { min: 1, step: 1, description: 'Number of evenly spaced fingers along each edge.' });

  sketch('xy', () => rect([0, 0], width, depth));
  const body = extrude(thickness);
  fuse(
    body,
    fingerJoint(body.sideFaces(face().facing('y')), { fingers, startWithTab: true }).new(),
    fingerJoint(body.sideFaces(face().facing('-y')), { fingers, startWithTab: true }).new(),
  );
});

export const fingerJointWall = part('Finger Joint Wall', () => {
  const thickness = param('Thickness', 3.1, 'number', { min: 0.5, description: 'Sheet material thickness.' });
  const width = param('Width', 60, 'number', { min: 10, description: 'Wall width along X.' });
  const height = param('Height', 50, 'number', { min: 10, description: 'Wall height along Y.' });
  const fingers = param('Fingers', 4, 'number', { min: 1, step: 1, description: 'Number of evenly spaced fingers along the bottom edge.' });

  sketch('xy', () => rect([0, 0], width, height));
  const body = extrude(thickness);
  fingerJoint(body.sideFaces(face().facing('-y')), { fingers, startWithTab: true });
});
