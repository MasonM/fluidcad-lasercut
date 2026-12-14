import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extrude, part, sketch, translate } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import {
  addRects,
  cutCircles,
  cutMetadata,
  cutRects,
  extrudePolygon,
} from '../dist/index.js';
import { assertClose, assertValidScene, render, setupOC, singleSolidProps } from './setup.mjs';

function rectBody(x, y, t) {
  sketch('xy', () => rect([0, 0], x, y));
  return extrude(t);
}

describe('composable helpers (extrudePolygon, addRects, cutRects, cutCircles, cutMetadata)', () => {
  setupOC();

  const t = 3;

  describe('extrudePolygon', () => {
    it('builds an L-shaped polygon from a closed point list', () => {
      extrudePolygon(
        [
          [0, 0],
          [50, 0],
          [50, 100],
          [25, 100],
          [25, 50],
          [0, 50],
          [0, 0],
        ],
        4,
      );
      render();
      assertValidScene(undefined, 1);
      assertClose(singleSolidProps().volumeMm3, 3750 * 4, 2);
    });

    it('builds a polygon with negative coordinates and supports downstream transforms', () => {
      const body = extrudePolygon(
        [
          [-20, -10],
          [20, -10],
          [20, 10],
          [-20, 10],
        ],
        2,
      );
      translate(100, 50, 0, body);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, 80);
      assertClose(props.boundingBox.max.x, 120);
      assertClose(props.boundingBox.min.y, 40);
      assertClose(props.boundingBox.max.y, 60);
      assertClose(props.volumeMm3, 40 * 20 * 2, 1);
    });
  });

  describe('addRects & cutRects', () => {
    it('fuses additive rectangles onto a panel', () => {
      const body = rectBody(40, 30, t);
      addRects(body, t, [{ x: 40, y: 10, width: 5, height: 10 }]);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.max.x, 45);
      assertClose(props.volumeMm3, (40 * 30 + 50) * t, 1);
    });

    it('subtracts axis-aligned and rotated rectangular cutouts', () => {
      const body = rectBody(60, 50, t);
      cutRects(body, t, [
        { x: 10, y: 10, width: 12, height: 8 },
        { x: 35, y: 20, width: 10, height: 6, rotation: 30 },
      ]);
      render();
      assertValidScene(undefined, 1);

      assertClose(singleSolidProps().volumeMm3, (60 * 50 - 96 - 60) * t, 1.5);
    });
  });

  describe('cutCircles', () => {
    it('subtracts interior circular holes and edge semicircular notches', () => {
      const body = rectBody(50, 40, t);
      cutCircles(body, t, [
        { radius: 5, x: 15, y: 20 },
        { radius: 3, x: 35, y: 20 },
        { radius: 4, x: 25, y: 40 },
      ]);
      render();
      assertValidScene(undefined, 1);

      const expectedArea = 50 * 40 - Math.PI * (25 + 9 + 8);
      assertClose(singleSolidProps().volumeMm3, expectedArea * t, 2);
    });
  });

  describe('input validation & cutMetadata', () => {
    it('rejects invalid polygon, circle, rect, and partId inputs', () => {
      const body = rectBody(40, 30, t);
      assert.throws(() => extrudePolygon([[0, 0], [10, 0]], 3), /at least 3/i);
      assert.throws(() => cutCircles(body, 3, [{ radius: -2, x: 10, y: 10 }]), /radius/i);
      assert.throws(() => cutRects(body, 3, [{ x: 5, y: 5, width: 0, height: 5 }]), /dimensions/i);
      for (const badId of ['top plate', 'panel.1', 'a/b', 'id:1']) {
        assert.throws(() => cutMetadata({ partId: badId }), /Invalid partId/);
      }
    });

    it('accepts valid partId identifiers and flipForCut flags inside a part()', () => {
      part('Plate', () => {
        cutMetadata({ partId: 'Top_Plate-01', flipForCut: true, material: 'thin' });
        rectBody(30, 20, t);
      });
      render();
      assertValidScene(undefined, 1);
      assertClose(singleSolidProps().volumeMm3, 30 * 20 * t, 1);
    });
  });
});
