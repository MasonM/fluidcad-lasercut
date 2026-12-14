import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PartDefinition } from 'fluidcad';
import { extrude, fuse, insert, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { extrudePolygon, fingerJoint } from '../dist/index.js';
import {
  assertClose,
  assertValidScene,
  currentEngine,
  render,
  setupOC,
  singleSolidProps,
} from './setup.mjs';

describe('fingerJoint custom feature', () => {
  setupOC();

  const t = 3;

  const edgeCases = [
    { dir: 'y', label: 'up (+y)', span: 60, boundsCheck: (b) => assertClose(b.max.y, 40 + t, 0.05) },
    { dir: '-y', label: 'down (-y)', span: 60, boundsCheck: (b) => assertClose(b.min.y, -t, 0.05) },
    { dir: '-x', label: 'left (-x)', span: 40, boundsCheck: (b) => assertClose(b.min.x, -t, 0.05) },
    { dir: 'x', label: 'right (+x)', span: 40, boundsCheck: (b) => assertClose(b.max.x, 60 + t, 0.05) },
  ];

  for (const { dir, label, span, boundsCheck } of edgeCases) {
    for (const startWithTab of [true, false]) {
      it(`builds ${label} edge with startWithTab=${startWithTab} as one solid with exact volume`, () => {
        sketch('xy', () => rect([0, 0], 60, 40));
        const body = extrude(t);
        fingerJoint(body.sideFaces(face().facing(dir)), { fingers: 3, startWithTab });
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
    sketch('xy', () => rect([0, 0], 60, 40));
    const body1 = extrude(t);
    fingerJoint(body1.sideFaces(face().facing('y')), { fingers: 2, startWithTab: true });
    render();
    const startTrueCentroidX = singleSolidProps().centroid.x;

    const eng = currentEngine();
    const scene2 = eng.startScene();
    try {
      sketch('xy', () => rect([0, 0], 60, 40));
      const body2 = extrude(t);
      fingerJoint(body2.sideFaces(face().facing('y')), { fingers: 2, startWithTab: false });
      eng.renderScene(scene2);
      const startFalseCentroidX = singleSolidProps(scene2).centroid.x;

      assert.ok(
        startTrueCentroidX < 30 && startFalseCentroidX > 30,
        `Expected opposite centroid shifts around x=30, got ${startTrueCentroidX} vs ${startFalseCentroidX}`,
      );
      assertClose(startTrueCentroidX + startFalseCentroidX, 60, 0.05);
    } finally {
      eng.disposeScene(scene2);
    }
  });

  it('places multi-edge finger joints on a polygon with non-zero origin via .new() + fuse()', () => {
    const body = extrudePolygon(
      [
        [10, 20],
        [70, 20],
        [70, 60],
        [10, 60],
      ],
      t,
    );
    fuse(
      body,
      fingerJoint(body.sideFaces(face().facing('y')), { fingers: 3, startWithTab: true }).new(),
      fingerJoint(body.sideFaces(face().facing('x')), { fingers: 2, startWithTab: false }).new(),
    );
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.min.x, 10, 0.05);
    assertClose(props.boundingBox.max.x, 70 + t, 0.05);
    assertClose(props.boundingBox.min.y, 20, 0.05);
    assertClose(props.boundingBox.max.y, 60 + t, 0.05);
    assertClose(props.volumeMm3, (60 * 40 + 30 * t + 20 * t) * t, 1.5);
  });

  it('supports custom depth and .remove() for cutting mating notches', () => {
    sketch('xy', () => rect([0, 0], 40, 20));
    const body = extrude(t);
    fingerJoint(body.sideFaces(face().facing('y')), { fingers: 2, startWithTab: true, depth: 5 }).remove();
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.max.y, 20, 0.05);
    assertClose(props.volumeMm3, (40 * 20 - 20 * 5) * t, 1);
  });

  it('rejects non-integer or non-positive finger counts at call time', () => {
    sketch('xy', () => rect([0, 0], 40, 20));
    const body = extrude(t);
    for (const fingers of [0, -2, 1.5]) {
      assert.throws(
        () => fingerJoint(body.sideFaces(face().facing('y')), { fingers }),
        /whole number|at least 1/i,
      );
    }
  });
});

describe('fingerJoint — complementary 3D mating', () => {
  setupOC({ assembly: true });

  it('mates two perpendicular panels with complementary finger joints with zero interference', () => {
    const t = 3;
    const width = 60;
    const panelA = new PartDefinition('Panel A', () => {
      sketch('xy', () => rect([0, 0], width, 30));
      const body = extrude(t);
      fingerJoint(body.sideFaces(face().facing('y')), { fingers: 4, startWithTab: true });
    });
    const panelB = new PartDefinition('Panel B', () => {
      sketch('xy', () => rect([0, 0], width, 25));
      const body = extrude(t);
      // Down (-y) runs right-to-left, so startWithTab: true leaves a gap at x=0 where panelA has a tab.
      fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true });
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
