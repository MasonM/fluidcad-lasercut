import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PartDefinition } from 'fluidcad';
import { insert } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from '../dist/index.js';
import {
  assertClose,
  assertValidScene,
  currentEngine,
  render,
  setupOC,
  singleSolidProps,
} from './setup.mjs';

describe('fingerJoints', () => {
  setupOC();

  const t = 3;

  const edgeCases = [
    { dir: 'up', span: 60, boundsCheck: (b) => assertClose(b.max.y, 40 + t, 0.05) },
    { dir: 'down', span: 60, boundsCheck: (b) => assertClose(b.min.y, -t, 0.05) },
    { dir: 'left', span: 40, boundsCheck: (b) => assertClose(b.min.x, -t, 0.05) },
    { dir: 'right', span: 40, boundsCheck: (b) => assertClose(b.max.x, 60 + t, 0.05) },
  ];

  for (const { dir, span, boundsCheck } of edgeCases) {
    for (const startWithTab of [true, false]) {
      it(`builds '${dir}' edge with startWithTab=${startWithTab} as one solid with exact volume`, () => {
        lasercutoutSquare({
          thickness: t,
          x: 60,
          y: 40,
          fingerJoints: [{ direction: dir, startWithTab, fingers: 3 }],
        });
        render();
        assertValidScene(undefined, 1);

        const props = singleSolidProps();
        boundsCheck(props.boundingBox);
        // Half the edge span protrudes by thickness `t`
        assertClose(props.volumeMm3, (60 * 40 + (span / 2) * t) * t, 1);
      });
    }
  }

  it('shifts centroid differently for startWithTab=true vs startWithTab=false', () => {
    lasercutoutSquare({
      thickness: t,
      x: 60,
      y: 40,
      fingerJoints: [{ direction: 'up', startWithTab: true, fingers: 2 }],
    });
    render();
    const startTrueCentroidX = singleSolidProps().centroid.x;

    // Fresh scene for startWithTab=false
    const eng = currentEngine();
    const scene2 = eng.startScene();
    try {
      lasercutoutSquare({
        thickness: t,
        x: 60,
        y: 40,
        fingerJoints: [{ direction: 'up', startWithTab: false, fingers: 2 }],
      });
      eng.renderScene(scene2);
      const startFalseCentroidX = singleSolidProps(scene2).centroid.x;

      // startWithTab=true places fingers toward -X; startWithTab=false places them toward +X
      assert.ok(
        startTrueCentroidX < 30 && startFalseCentroidX > 30,
        `Expected opposite centroid shifts around x=30, got ${startTrueCentroidX} vs ${startFalseCentroidX}`,
      );
      assertClose(startTrueCentroidX + startFalseCentroidX, 60, 0.05);
    } finally {
      eng.disposeScene(scene2);
    }
  });

  it('places finger joints correctly on a polygon with non-zero minX/minY', () => {
    lasercutout({
      thickness: t,
      points: [
        [10, 20],
        [70, 20],
        [70, 60],
        [10, 60],
      ],
      fingerJoints: [
        { direction: 'up', startWithTab: true, fingers: 3 },
        { direction: 'right', startWithTab: false, fingers: 2 },
      ],
    });
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.min.x, 10, 0.05);
    assertClose(props.boundingBox.max.x, 70 + t, 0.05);
    assertClose(props.boundingBox.min.y, 20, 0.05);
    assertClose(props.boundingBox.max.y, 60 + t, 0.05);
    assertClose(props.volumeMm3, (60 * 40 + 30 * t + 20 * t) * t, 1.5);
  });

  it('supports custom [depth, height] dimensions and single-finger edges', () => {
    lasercutoutSquare({
      thickness: t,
      x: 40,
      y: 20,
      fingerJoints: [{ direction: 'up', startWithTab: true, fingers: 1, dimensions: [5, t] }],
    });
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.max.y, 25, 0.05);
    assertClose(props.volumeMm3, (40 * 20 + 20 * 5) * t, 1);
  });

  it('rejects non-integer or non-positive finger counts', () => {
    for (const fingers of [0, -2, 1.5]) {
      assert.throws(
        () =>
          lasercutoutSquare({
            thickness: t,
            x: 40,
            y: 20,
            fingerJoints: [{ direction: 'up', startWithTab: true, fingers }],
          }),
        /positive integer/i,
      );
    }
  });
});

describe('fingerJoints — complementary 3D mating', () => {
  setupOC({ assembly: true });

  it('mates two perpendicular panels with complementary finger joints with zero interference', () => {
    const t = 3;
    const width = 60;
    const panelA = new PartDefinition('Panel A', () => {
      lasercutoutSquare({
        thickness: t,
        x: width,
        y: 30,
        fingerJoints: [{ direction: 'up', startWithTab: true, fingers: 4 }],
      });
    });
    const panelB = new PartDefinition('Panel B', () => {
      lasercutoutSquare({
        thickness: t,
        x: width,
        y: 25,
        // Rotated 90 deg around X, local +Y becomes +Z; down edge at y=0 meets panelA's up edge at y=30
        // Down runs right-to-left, so startWithTab: true leaves a gap at x=0 where panelA has a tab!
        fingerJoints: [{ direction: 'down', startWithTab: true, fingers: 4 }],
      });
    });

    insert(panelA).grounded();
    insert(panelB).rotate('x', 90).translate(0, 30 + t, t).grounded();

    const scene = render();
    assertValidScene(scene, 2);

    const interference = currentEngine().interfere(scene);
    assert.equal(interference.kind, 'report');
    assert.equal(
      interference.report.clashes.length,
      0,
      `Expected 0 clashes, got ${JSON.stringify(interference.report.clashes)}`,
    );
  });
});
