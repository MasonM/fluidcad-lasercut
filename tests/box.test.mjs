import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { insert } from 'fluidcad/core';
import { lasercutoutBox } from '../dist/index.js';
import {
  assertClose,
  assertValidScene,
  currentEngine,
  render,
  setupOC,
} from './setup.mjs';

describe('lasercutoutBox', () => {
  setupOC({ assembly: true });

  const expectedSideKeys = {
    3: ['top', 'front', 'back'],
    4: ['bottom', 'top', 'front', 'back'],
    5: ['bottom', 'top', 'front', 'back', 'left'],
    6: ['bottom', 'top', 'front', 'back', 'left', 'right'],
  };

  for (const sides of [3, 4, 5, 6]) {
    it(`builds a valid, clash-free ${sides}-sided box with exact outer dimensions`, () => {
      const t = 3;
      const x = 60;
      const y = 50;
      const z = 40;

      const box = lasercutoutBox({
        name: `Box ${sides}`,
        thickness: t,
        x,
        y,
        z,
        sides,
        numFingers: 3,
      });
      const occ = insert(box).grounded();
      assert.deepEqual(Object.keys(occ.parts).sort(), [...expectedSideKeys[sides]].sort());

      const scene = render();
      assertValidScene(scene, sides);

      const bounds = currentEngine().getRenderedBounds(scene);
      assert.ok(bounds, 'Expected rendered bounds');
      assertClose(bounds.max[0] - bounds.min[0], x, 0.1, `sides=${sides} X`);
      assertClose(bounds.max[1] - bounds.min[1], y, 0.1, `sides=${sides} Y`);
      assertClose(bounds.max[2] - bounds.min[2], z, 0.1, `sides=${sides} Z`);

      const interference = currentEngine().interfere(scene, { tolerance: 0.01 });
      assert.equal(interference.kind, 'report');
      assert.equal(
        interference.report.clashes.length,
        0,
        `Expected 0 clashes for ${sides}-sided box, got ${JSON.stringify(interference.report.clashes)}`,
      );
    });
  }

  it('defaults to 6 sides, 2 fingers, and name "Lasercut Box"', () => {
    const box = lasercutoutBox({ thickness: 3, x: 50, y: 40, z: 30 });
    const occ = insert(box).grounded();
    assert.deepEqual(Object.keys(occ.parts).sort(), [...expectedSideKeys[6]].sort());

    const scene = render();
    assertValidScene(scene, 6);
    const asmData = currentEngine().getAssemblyData(scene);
    assert.equal(asmData.occurrences[0].name, 'Lasercut Box');
  });

  for (const numFingers of [1, 2, 4]) {
    it(`builds a clash-free 6-sided box with numFingers=${numFingers}`, () => {
      const box = lasercutoutBox({ thickness: 3, x: 80, y: 60, z: 40, sides: 6, numFingers });
      insert(box).grounded();

      const scene = render();
      assertValidScene(scene, 6);
      const interference = currentEngine().interfere(scene, { tolerance: 0.01 });
      assert.equal(interference.kind, 'report');
      assert.equal(interference.report.clashes.length, 0);
    });
  }

  it('applies per-side sideOptions across all six sides', () => {
    const t = 3;
    const x = 70;
    const y = 60;
    const z = 50;

    // Reference box without sideOptions to compare total solid volume
    const eng = currentEngine();
    const refScene = eng.startAssemblyScene();
    let refVolume = 0;
    try {
      insert(lasercutoutBox({ thickness: t, x, y, z, sides: 6 })).grounded();
      eng.renderScene(refScene);
      const val = eng.validate(refScene);
      assert.equal(val.kind, 'report');
      refVolume = val.report.shapes.reduce((sum, s) => sum + (s.volume ?? 0), 0);
    } finally {
      eng.disposeScene(refScene);
    }

    // Active scene with cutouts/holes/slits/circles on every side
    const scene = eng.startAssemblyScene();
    try {
      insert(
        lasercutoutBox({
          thickness: t,
          x,
          y,
          z,
          sides: 6,
          sideOptions: {
            bottom: { circlesRemove: [{ radius: 5, x: 30, y: 25 }] }, // -pi*25
            top: { cutouts: [{ x: 20, y: 15, width: 10, height: 8 }] }, // -80
            front: { simpleTabHoles: [{ direction: 'mid', x: 25, y: 15 }] }, // -9
            back: { circlesRemove: [{ radius: 4, x: 30, y: 20 }] }, // -pi*16
            left: { cutouts: [{ x: 15, y: 20, width: 6, height: 6 }] }, // -36
            right: { circlesRemove: [{ radius: 3, x: 20, y: 25 }] }, // -pi*9
          },
        }),
      ).grounded();
      eng.renderScene(scene);

      const val = assertValidScene(scene, 6);
      const actualVolume = val.shapes.reduce((sum, s) => sum + (s.volume ?? 0), 0);
      const removedArea = Math.PI * (25 + 16 + 9) + 80 + 9 + 36;
      assertClose(actualVolume, refVolume - removedArea * t, 4, 'sideOptions volume delta');
    } finally {
      eng.disposeScene(scene);
    }
  });

  it('rejects invalid thickness, side counts, finger counts, or undersized dimensions', () => {
    assert.throws(() => lasercutoutBox({ thickness: 0, x: 50, y: 50, z: 50 }), /thickness/i);
    assert.throws(() => lasercutoutBox({ thickness: 3, x: 50, y: 50, z: 50, sides: 2 }), /sides/i);
    assert.throws(() => lasercutoutBox({ thickness: 3, x: 50, y: 50, z: 50, sides: 7 }), /sides/i);
    assert.throws(
      () => lasercutoutBox({ thickness: 3, x: 50, y: 50, z: 50, numFingers: 0 }),
      /numFingers/i,
    );
    assert.throws(
      () => lasercutoutBox({ thickness: 3, x: 50, y: 50, z: 50, numFingers: 2.5 }),
      /numFingers/i,
    );
    assert.throws(
      () => lasercutoutBox({ thickness: 10, x: 15, y: 50, z: 50, sides: 6 }),
      /too small/i,
    );
  });
});
