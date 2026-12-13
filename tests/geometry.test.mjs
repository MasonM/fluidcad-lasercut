import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  boundsOfPoints,
  circleShape,
  cleanPolygonPoints,
  cutSubtractiveBatches,
  directionToAngle,
  extrudeAdditiveBatches,
  extrudePolygon,
  orientedRectShape,
  packDisjointBatches,
  transformPoint2D,
} from '../dist/geometry.js';
import { assertClose, assertValidScene, render, setupOC, singleSolidProps } from './setup.mjs';

describe('geometry helpers (pure)', () => {
  describe('directionToAngle', () => {
    it('maps cardinal directions to OpenSCAD-compatible Z angles', () => {
      assert.equal(directionToAngle('up'), 0);
      assert.equal(directionToAngle('left'), 90);
      assert.equal(directionToAngle('down'), 180);
      assert.equal(directionToAngle('right'), 270);
    });

    it('passes numeric angles through verbatim', () => {
      assert.equal(directionToAngle(45), 45);
      assert.equal(directionToAngle(-30), -30);
      assert.equal(directionToAngle(0), 0);
    });
  });

  describe('boundsOfPoints', () => {
    it('computes min/max across positive and negative coordinates', () => {
      assert.deepEqual(
        boundsOfPoints([
          [-10, 5],
          [20, -3],
          [8, 42],
        ]),
        { minX: -10, maxX: 20, minY: -3, maxY: 42 },
      );
    });

    it('throws when fewer than 3 points are given', () => {
      assert.throws(() => boundsOfPoints([]), /at least 3/);
      assert.throws(() => boundsOfPoints([[0, 0], [10, 0]]), /at least 3/);
    });
  });

  describe('cleanPolygonPoints', () => {
    it('strips consecutive duplicates and closing vertex equal to first', () => {
      assert.deepEqual(
        cleanPolygonPoints([
          [0, 0],
          [10, 0],
          [10, 0],
          [10, 5],
          [0, 5],
          [0, 0],
        ]),
        [
          [0, 0],
          [10, 0],
          [10, 5],
          [0, 5],
        ],
      );
    });

    it('preserves already-clean unclosed polygons', () => {
      const tri = [
        [0, 0],
        [10, 0],
        [5, 8],
      ];
      assert.deepEqual(cleanPolygonPoints(tri), tri);
    });

    it('throws when fewer than 3 distinct vertices remain', () => {
      assert.throws(
        () =>
          cleanPolygonPoints([
            [0, 0],
            [10, 0],
            [10, 0],
            [0, 0],
          ]),
        /at least 3 distinct/,
      );
    });
  });

  describe('transformPoint2D', () => {
    it('translates without rotation when angle is 0', () => {
      assert.deepEqual(transformPoint2D(3, 4, 10, 20, 0), [13, 24]);
    });

    it('rotates counter-clockwise around origin before translating', () => {
      const [x90, y90] = transformPoint2D(10, 0, 5, 5, 90);
      assertClose(x90, 5, 1e-9);
      assertClose(y90, 15, 1e-9);

      const [x180, y180] = transformPoint2D(10, 2, 0, 0, 180);
      assertClose(x180, -10, 1e-9);
      assertClose(y180, -2, 1e-9);

      const [x270, y270] = transformPoint2D(0, 6, 1, 2, 270);
      assertClose(x270, 7, 1e-9);
      assertClose(y270, 2, 1e-9);
    });
  });
});

describe('geometry primitives (OCCT)', () => {
  setupOC();

  describe('extrudePolygon', () => {
    it('extrudes a triangle from z=0 to z=thickness', () => {
      extrudePolygon(
        [
          [0, 0],
          [20, 0],
          [0, 10],
        ],
        4,
      );
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, 0);
      assertClose(props.boundingBox.max.x, 20);
      assertClose(props.boundingBox.min.y, 0);
      assertClose(props.boundingBox.max.y, 10);
      assertClose(props.boundingBox.min.z, 0);
      assertClose(props.boundingBox.max.z, 4);
      assertClose(props.volumeMm3, 0.5 * 20 * 10 * 4, 0.5);
    });
  });

  describe('batched 2D shapes (orientedRectShape, circleShape, extrudeAdditiveBatches, cutSubtractiveBatches)', () => {
    it('extrudes an axis-aligned rectangle from z=0..thickness', () => {
      extrudeAdditiveBatches([orientedRectShape(10, 20, 0, -5, 0, 10, 6, 3)]);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, 5);
      assertClose(props.boundingBox.max.x, 15);
      assertClose(props.boundingBox.min.y, 20);
      assertClose(props.boundingBox.max.y, 26);
      assertClose(props.boundingBox.min.z, 0);
      assertClose(props.boundingBox.max.z, 3);
      assertClose(props.volumeMm3, 10 * 6 * 3, 0.5);
    });

    it('rotates an oriented rectangle by 45 degrees while preserving volume', () => {
      extrudeAdditiveBatches([orientedRectShape(0, 0, 45, 0, 0, 10, 10, 2)]);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      const diag = 10 * Math.SQRT2;
      assertClose(props.boundingBox.min.x, -diag / 2, 0.05);
      assertClose(props.boundingBox.max.x, diag / 2, 0.05);
      assertClose(props.boundingBox.min.y, 0, 0.05);
      assertClose(props.boundingBox.max.y, diag, 0.05);
      assertClose(props.volumeMm3, 10 * 10 * 2, 0.5);
    });

    it('packs disjoint shapes into one batch and separates overlapping shapes', () => {
      const batches = packDisjointBatches([
        orientedRectShape(0, 0, 0, 0, 0, 10, 10, 3),
        orientedRectShape(20, 0, 0, 0, 0, 10, 10, 3),
        orientedRectShape(5, 0, 0, 0, 0, 10, 10, 3),
      ]);
      assert.equal(batches.length, 2);
      assert.equal(batches[0].length, 2);
      assert.equal(batches[1].length, 1);
    });

    it('cuts disjoint circles and rectangles through a base solid via cutSubtractiveBatches', () => {
      const base = extrudePolygon(
        [
          [0, 0],
          [40, 0],
          [40, 30],
          [0, 30],
        ],
        3,
      );
      cutSubtractiveBatches(base, [
        circleShape(12, 15, 5, 3),
        orientedRectShape(25, 10, 0, 0, 0, 8, 10, 3),
      ]);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.volumeMm3, (40 * 30 - Math.PI * 25 - 8 * 10) * 3, 1);
    });

    it('rejects non-positive circle radii', () => {
      assert.throws(() => circleShape(0, 0, 0, 3), /positive/i);
      assert.throws(() => circleShape(0, 0, -2, 3), /positive/i);
    });
  });
});
