import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extrude, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { addTabs, cutTabHoles, extrudePolygon } from '../dist/index.js';
import { assertClose, assertValidScene, render, setupOC, singleSolidProps } from './setup.mjs';

function rectBody(x, y, t) {
  sketch('xy', () => rect([0, 0], x, y));
  return extrude(t);
}

describe('addTabs', () => {
  setupOC();

  const t = 3;
  const cases = [
    { dir: 'up', x: 20, y: 30, expectedBounds: { minX: 0, maxX: 40, minY: 0, maxY: 33 } },
    { dir: 'down', x: 20, y: 0, expectedBounds: { minX: 0, maxX: 40, minY: -3, maxY: 30 } },
    { dir: 'left', x: 0, y: 15, expectedBounds: { minX: -3, maxX: 40, minY: 0, maxY: 30 } },
    { dir: 'right', x: 40, y: 15, expectedBounds: { minX: 0, maxX: 43, minY: 0, maxY: 30 } },
  ];

  for (const { dir, x, y, expectedBounds } of cases) {
    it(`protrudes cleanly in the '${dir}' direction as one fused solid`, () => {
      const body = rectBody(40, 30, t);
      addTabs(body, t, [{ direction: dir, x, y }]);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, expectedBounds.minX, 0.05, 'minX');
      assertClose(props.boundingBox.max.x, expectedBounds.maxX, 0.05, 'maxX');
      assertClose(props.boundingBox.min.y, expectedBounds.minY, 0.05, 'minY');
      assertClose(props.boundingBox.max.y, expectedBounds.maxY, 0.05, 'maxY');
      assertClose(props.volumeMm3, (40 * 30 + t * t) * t, 1, 'volume');
    });
  }

  it('supports custom [width, depth, height] dimensions', () => {
    const body = rectBody(40, 30, t);
    addTabs(body, t, [{ direction: 'up', x: 20, y: 30, dimensions: [10, 5, t] }]);
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.max.y, 35, 0.05);
    assertClose(props.volumeMm3, (40 * 30 + 10 * 5) * t, 1);
  });

  it('supports custom numeric angles on a diagonal polygon edge', () => {
    const body = extrudePolygon(
      [
        [0, 0],
        [20, 0],
        [0, 20],
      ],
      t,
    );
    addTabs(body, t, [{ direction: -45, x: 10, y: 10, dimensions: [4, 3, t] }]);
    render();
    assertValidScene(undefined, 1);

    assertClose(singleSolidProps().volumeMm3, (200 + 12) * t, 1);
  });
});

describe('cutTabHoles', () => {
  setupOC();

  const t = 3;

  it('cuts an interior rectangular slot when direction is "mid"', () => {
    const body = rectBody(40, 30, t);
    cutTabHoles(body, t, [{ direction: 'mid', x: 10, y: 12 }]);
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.min.x, 0);
    assertClose(props.boundingBox.max.x, 40);
    assertClose(props.boundingBox.min.y, 0);
    assertClose(props.boundingBox.max.y, 30);
    assertClose(props.volumeMm3, (40 * 30 - t * t) * t, 1);
  });

  it('supports rotation and custom dimensions on "mid" holes', () => {
    const body = rectBody(50, 50, t);
    cutTabHoles(body, t, [
      { direction: 'mid', x: 20, y: 20, dimensions: [10, 4, t], rotation: 45 },
    ]);
    render();
    assertValidScene(undefined, 1);

    assertClose(singleSolidProps().volumeMm3, (50 * 50 - 10 * 4) * t, 1);
  });

  const edgeHoleCases = [
    { dir: 'up', x: 20, y: 0, label: 'bottom edge cutting +Y' },
    { dir: 'down', x: 20, y: 30, label: 'top edge cutting -Y' },
    { dir: 'right', x: 0, y: 15, label: 'left edge cutting +X' },
    { dir: 'left', x: 40, y: 15, label: 'right edge cutting -X' },
  ];

  for (const { dir, x, y, label } of edgeHoleCases) {
    it(`cuts an edge notch for direction '${dir}' (${label})`, () => {
      const body = rectBody(40, 30, t);
      cutTabHoles(body, t, [{ direction: dir, x, y, dimensions: [6, 4, t] }]);
      render();
      assertValidScene(undefined, 1);

      assertClose(singleSolidProps().volumeMm3, (40 * 30 - 6 * 4) * t, 1);
    });
  }
});
