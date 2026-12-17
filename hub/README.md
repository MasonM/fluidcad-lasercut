# @masonm/lasercut

Custom FluidCAD features for laser-cut sheet workflows: interlocking finger joints and living hinges.

## Installation

Install from the FluidCAD Hub:

```bash
npx fluidcad install @masonm/lasercut
```

## Features

### `fingerJoint(face, { fingers?, startWithTab?, depth? })`

Tool feature (`operations: ['add', 'new', 'remove']`) that adds interlocking fingers — or cuts mating notches with `.remove()` — along any picked planar side face of a sheet.

- When adding finger joints to multiple adjacent edges of the same base panel, use `.new()` on each `fingerJoint()` call and combine them with `fuse()` so corner fingers do not shift adjacent edge spans.
- Plain extruded panels with `fingerJoint` unfold via `npx fluidcad export svg --flat --slabs`. In `.remove()` mode, `fingerJoint` also works directly on `fluidcad/sheet-metal` parts.

```js
import { extrude, fuse, part, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { fingerJoint } from '@masonm/lasercut';

export const base = part('Base', () => {
  sketch('xy', () => rect([0, 0], 60, 80));
  const body = extrude(3.1);
  fuse(
    body,
    fingerJoint(body.sideFaces(face().facing('y')), { fingers: 4, startWithTab: true }).new(),
    fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true }).new(),
  );
});
```

### `livingHinge(face, { x?, y?, width?, height?, pitch?, bridge?, slotWidth?, depth? })`

Tool feature (`operations: ['remove']`) that cuts alternating kerf-bend slots across a bend zone on a planar sheet face (or coplanar unbent faces).

Combine with native `fluidcad/sheet-metal` (`sheetMetal`, `tab`, `bend`, `unbend`, `rebend`) to preview the smooth 3D bent part while unfolding flat automatically via FluidCAD's **Flat Pattern** pane or `npx fluidcad export svg --flat`:

```js
import { line, part, select, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { bend, rebend, sheetMetal, tab, unbend } from 'fluidcad/sheet-metal';
import { livingHinge } from '@masonm/lasercut';

export const bracket = part('Living Hinge Bracket', () => {
  const thickness = 3.1;
  const leg = 32;
  const bendWidth = 22;
  const height = 36;
  const insideRadius = bendWidth / (Math.PI / 2) - 0.5 * thickness;

  sheetMetal(thickness).radius(insideRadius).kFactor(0.5);
  sketch('xy', () => rect([0, 0], leg * 2 + bendWidth, height));
  const base = tab();

  const marks = sketch(base.endFaces(), () => {
    const fold = line([leg + bendWidth / 2, 0], [leg + bendWidth / 2, height]);
    return { fold };
  });
  const fold = bend(marks.geometries.fold).angle(90);
  const flat = unbend(fold);
  livingHinge(select(face().planar().facing('z')), {
    x: leg,
    width: bendWidth,
    pitch: 2,
    bridge: 4.5,
    slotWidth: 0.5,
  });
  rebend(flat);
});
```

## Included Showcase Parts & Assembly

- `fingerJointBase` & `fingerJointWall` — parametric interlocking finger-joint panels
- `livingHingeBracket` — parametric sheet-metal living-hinge corner bracket with `Bent` (`90°`) and `Flat` (`0°`) configurations
- `lasercutShowcase` — assembly demonstrating both features together

## License

MIT (see [LICENSE](LICENSE)).
