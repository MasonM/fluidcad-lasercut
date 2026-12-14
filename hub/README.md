# @masonm/lasercut

Custom FluidCAD features for laser-cut sheet workflows: interlocking finger joints, living hinges, and faceted 3D sheet bending previews.

## Installation

Install from the FluidCAD Hub:

```bash
npx fluidcad install @masonm/lasercut
```

## Features

### `fingerJoint(face, { fingers?, startWithTab?, depth? })`

Tool feature (`operations: ['add', 'new', 'remove']`) that adds interlocking fingers — or cuts mating notches with `.remove()` — along any picked planar side face of a sheet.

- When adding finger joints to multiple adjacent edges of the same base panel, use `.new()` on each `fingerJoint()` call and combine them with `fuse()` so corner fingers do not shift adjacent edge spans.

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

Tool feature (`operations: ['remove']`) that cuts alternating kerf-bend slots across a bend zone on a picked planar sheet face.

### `bendSheet(solid?, { x?, width?, angle?, steps? })`

Modifier feature that applies a faceted 3D preview bend about local Y across a sheet bend zone. Combine with FluidCAD `configurations()` (e.g. `Bent` vs `Flat`) to preview the bent assembly in 3D and switch back to flat (`angle: 0`) for laser-cut export.

```js
import { extrude, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { bendSheet, livingHinge } from '@masonm/lasercut';

export const bracket = part('Living Hinge Bracket', () => {
  sketch('xy', () => rect([0, 0], 86, 36));
  let body = extrude(3.1);
  body = livingHinge(body.endFaces(), { x: 32, width: 22, pitch: 2, bridge: 4.5, slotWidth: 0.5 });
  bendSheet(body, { x: 32, width: 22, angle: -90, steps: 18 });
});
```

## Included Showcase Parts & Assembly

- `fingerJointBase` & `fingerJointWall` — parametric interlocking finger-joint panels
- `livingHingeBracket` — parametric living-hinge corner bracket with `Bent` (`-90°`) and `Flat` (`0°`) configurations
- `lasercutShowcase` — assembly demonstrating all three features together

## License

MIT (see [LICENSE](LICENSE)).
