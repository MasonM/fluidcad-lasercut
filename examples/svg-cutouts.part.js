import { part } from 'fluidcad/core';
import { lasercutoutSquare } from '../dist/index.js';

const thickness = 3.1;

// Inline SVG with cubic Bézier curves (a leaf / teardrop vent)
const leafSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24mm" height="24mm" viewBox="0 0 24 24">
  <path d="M 12 1 C 21 6 22 18 12 23 C 2 18 3 6 12 1 Z"/>
</svg>`;

export const decorativePanel = part('Decorative Panel', () => {
  lasercutoutSquare({
    thickness,
    x: 110,
    y: 55,
    svgCutouts: [
      // External .svg file resolved relative to this script
      { file: './assets/star.svg', x: 10, y: 15.5 },
      // Same .svg file scaled and rotated
      { file: './assets/star.svg', x: 46, y: 20, scale: 0.75, rotation: 18 },
      // Inline SVG markup with Bézier curves
      { svg: leafSvg, x: 76, y: 15.5 },
    ],
  });
});
