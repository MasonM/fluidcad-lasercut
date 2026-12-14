import { insert } from 'fluidcad/core';
import {
  boxBottom,
  boxFrontBack,
  boxLeftRight,
  boxTop,
  height,
  strutPanel,
  supportPanel,
  thickness,
  x,
  y,
  z,
} from './panels.part.js';

// Stand legs & cross-strut
insert(supportPanel).rotate('x', 90).translate(0, thickness * 3, 0).name('Support Left').grounded();
insert(supportPanel).rotate('x', 90).translate(0, y - thickness * 2, 0).name('Support Right').grounded();
insert(strutPanel).translate(0, thickness * 3, height / 2).grounded();

// 6-sided finger-jointed top box resting flush on the stand
insert(boxBottom).translate(thickness, thickness, height).name('Box Bottom').grounded();
insert(boxTop).translate(thickness, thickness, height + z - thickness).name('Box Top').grounded();
insert(boxFrontBack).rotate('x', 90).translate(thickness, thickness, height + thickness).name('Box Front').grounded();
insert(boxFrontBack).rotate('x', 90).rotate('z', 180).translate(x - thickness, y - thickness, height + thickness).name('Box Back').grounded();
insert(boxLeftRight).rotate('x', 90).rotate('z', 90).translate(0, thickness, height + thickness).name('Box Left').grounded();
insert(boxLeftRight).rotate('x', 90).rotate('z', -90).translate(x, y - thickness, height + thickness).name('Box Right').grounded();
