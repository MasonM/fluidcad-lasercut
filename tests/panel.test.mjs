import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { translate } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from '../dist/index.js';
import { assertClose, assertValidScene, render, setupOC, singleSolidProps } from './setup.mjs';

describe('lasercutout & lasercutoutSquare', () => {
  setupOC();

  const t = 3;

  describe('base shapes', () => {
    it('builds a simple rectangle with exact bounds and volume', () => {
      lasercutoutSquare({ thickness: t, x: 50, y: 100 });
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, 0);
      assertClose(props.boundingBox.max.x, 50);
      assertClose(props.boundingBox.min.y, 0);
      assertClose(props.boundingBox.max.y, 100);
      assertClose(props.boundingBox.min.z, 0);
      assertClose(props.boundingBox.max.z, t);
      assertClose(props.volumeMm3, 50 * 100 * t, 1);
    });

    it('builds an L-shaped polygon from a closed point list', () => {
      lasercutout({
        thickness: 4,
        points: [
          [0, 0],
          [50, 0],
          [50, 100],
          [25, 100],
          [25, 50],
          [0, 50],
          [0, 0],
        ],
      });
      render();
      assertValidScene(undefined, 1);

      assertClose(singleSolidProps().volumeMm3, 3750 * 4, 2);
    });

    it('builds a polygon with negative coordinates from an unclosed point list', () => {
      lasercutout({
        thickness: 2,
        points: [
          [-20, -10],
          [20, -10],
          [20, 10],
          [-20, 10],
        ],
      });
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, -20);
      assertClose(props.boundingBox.max.x, 20);
      assertClose(props.boundingBox.min.y, -10);
      assertClose(props.boundingBox.max.y, 10);
      assertClose(props.volumeMm3, 40 * 20 * 2, 1);
    });

    it('returns a composable FluidCAD SceneObject that supports downstream transforms', () => {
      const panel = lasercutoutSquare({ thickness: t, x: 20, y: 10 });
      translate(100, 50, 0, panel);
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.min.x, 100);
      assertClose(props.boundingBox.max.x, 120);
      assertClose(props.boundingBox.min.y, 50);
      assertClose(props.boundingBox.max.y, 60);
    });
  });

  describe('circlesAdd & circlesRemove', () => {
    it('fuses an edge-centered circle onto the panel', () => {
      lasercutoutSquare({
        thickness: t,
        x: 40,
        y: 30,
        circlesAdd: [{ radius: 6, x: 40, y: 15 }],
      });
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assertClose(props.boundingBox.max.x, 46, 0.05);
      assertClose(props.volumeMm3, (40 * 30 + 0.5 * Math.PI * 36) * t, 2);
    });

    it('subtracts interior circular holes', () => {
      lasercutoutSquare({
        thickness: t,
        x: 50,
        y: 40,
        circlesRemove: [
          { radius: 5, x: 15, y: 20 },
          { radius: 3, x: 35, y: 20 },
        ],
      });
      render();
      assertValidScene(undefined, 1);

      const expectedArea = 50 * 40 - Math.PI * (25 + 9);
      assertClose(singleSolidProps().volumeMm3, expectedArea * t, 2);
    });

    it('subtracts an edge-centered semicircular notch', () => {
      lasercutoutSquare({
        thickness: t,
        x: 40,
        y: 30,
        circlesRemove: [{ radius: 5, x: 20, y: 30 }],
      });
      render();
      assertValidScene(undefined, 1);

      const expectedArea = 40 * 30 - 0.5 * Math.PI * 25;
      assertClose(singleSolidProps().volumeMm3, expectedArea * t, 2);
    });
  });

  describe('slits', () => {
    const slitCases = [
      { dir: 'up', x: 20, y: 30 },
      { dir: 'down', x: 20, y: 0 },
      { dir: 'left', x: 0, y: 15 },
      { dir: 'right', x: 40, y: 15 },
    ];

    for (const { dir, x, y } of slitCases) {
      it(`cuts an exact-length slit inward from the '${dir}' edge`, () => {
        lasercutoutSquare({
          thickness: t,
          x: 40,
          y: 30,
          slits: [{ direction: dir, x, y, length: 10 }],
        });
        render();
        assertValidScene(undefined, 1);

        assertClose(singleSolidProps().volumeMm3, (40 * 30 - t * 10) * t, 1);
      });
    }

    it('supports custom slit thickness narrower or wider than panel thickness', () => {
      lasercutoutSquare({
        thickness: t,
        x: 40,
        y: 30,
        slits: [
          { direction: 'right', x: 40, y: 10, length: 10, thickness: 1.5 },
          { direction: 'left', x: 0, y: 20, length: 8, thickness: 5 },
        ],
      });
      render();
      assertValidScene(undefined, 1);

      assertClose(singleSolidProps().volumeMm3, (40 * 30 - 1.5 * 10 - 5 * 8) * t, 1.5);
    });
  });

  describe('cutouts', () => {
    it('subtracts axis-aligned and rotated rectangular cutouts', () => {
      lasercutoutSquare({
        thickness: t,
        x: 60,
        y: 50,
        cutouts: [
          { x: 10, y: 10, width: 12, height: 8 },
          { x: 35, y: 20, width: 10, height: 6, rotation: 30 },
        ],
      });
      render();
      assertValidScene(undefined, 1);

      assertClose(singleSolidProps().volumeMm3, (60 * 50 - 96 - 60) * t, 1.5);
    });
  });

  describe('input validation', () => {
    it('rejects invalid panel, slit, circle, and cutout dimensions', () => {
      assert.throws(() => lasercutoutSquare({ thickness: 0, x: 10, y: 10 }), /thickness/i);
      assert.throws(() => lasercutoutSquare({ thickness: -1, x: 10, y: 10 }), /thickness/i);
      assert.throws(() => lasercutoutSquare({ thickness: 3, x: 0, y: 10 }), /dimensions/i);
      assert.throws(() => lasercutoutSquare({ thickness: 3, x: 10, y: -5 }), /dimensions/i);
      assert.throws(() => lasercutout({ thickness: 3, points: [[0, 0], [10, 0]] }), /at least 3/i);
      assert.throws(
        () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, circlesAdd: [{ radius: 0, x: 10, y: 10 }] }),
        /radius/i,
      );
      assert.throws(
        () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, circlesRemove: [{ radius: -2, x: 10, y: 10 }] }),
        /radius/i,
      );
      assert.throws(
        () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, slits: [{ direction: 'up', x: 20, y: 30, length: 0 }] }),
        /slit length/i,
      );
      assert.throws(
        () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, slits: [{ direction: 'up', x: 20, y: 30, length: 5, thickness: 0 }] }),
        /slit thickness/i,
      );
      assert.throws(
        () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, cutouts: [{ x: 5, y: 5, width: 0, height: 5 }] }),
        /cutout dimensions/i,
      );
      for (const badId of ['top plate', 'panel.1', 'a/b', 'id:1']) {
        assert.throws(
          () => lasercutoutSquare({ thickness: 3, x: 40, y: 30, partId: badId }),
          /Invalid partId/,
        );
      }
    });

    it('accepts valid partId identifiers and flipForCut flags', () => {
      lasercutoutSquare({
        thickness: t,
        x: 30,
        y: 20,
        partId: 'Top_Plate-01',
        flipForCut: true,
      });
      render();
      assertValidScene(undefined, 1);
      assertClose(singleSolidProps().volumeMm3, 30 * 20 * t, 1);
    });
  });
});
