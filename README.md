# fluidcad-lasercut

A TypeScript/JavaScript package for [FluidCAD](https://github.com/Fluid-CAD/FluidCAD) that provides composable custom features (`fingerJoint`, `livingHinge`, `bendSheet`) and 2D panel helpers (`extrudePolygon`, `addTabs`, `cutTabHoles`, `addRects`, `cutRects`, `cutCircles`, `cutSvg`, `cutMetadata`) for building 3D laser-cut assemblies, plus a pure SVG post-processor that turns `fluidcad export svg --plane top --flat` output into stacked or tightly packed 1:1 cut sheets. Heavily inspired by [lasercut.scad](https://github.com/bmsleight/lasercut).

> [!WARNING]
> This relies on [my fork of FluidCAD](https://github.com/MasonM/FluidCAD/tree/combined) until the following features are implemented:
> 1. https://github.com/Fluid-CAD/FluidCAD/issues/122
> 2. https://github.com/Fluid-CAD/FluidCAD/issues/123
> 3. https://github.com/Fluid-CAD/FluidCAD/issues/124

## Installation

Install alongside `fluidcad` (`^0.1.0`) in your FluidCAD project:

```bash
npm install fluidcad fluidcad-lasercut
```

## Idiomatic Workflow

1. Define each flat panel in a `.part.js` file inside FluidCAD's `part()` on the XY plane (extruded along `+Z` by `thickness`), starting with native `sketch()` / `rect()` / `extrude()` (or `extrudePolygon()` for arbitrary polygons) and composing `fluidcad-lasercut` custom features and helpers.
2. Tag sheet materials with native FluidCAD `part(...).material('...')` (or `cutMetadata({ material })` when the material is dynamic).
3. Assemble panels in 3D inside a `.assembly.js` file using standard FluidCAD `insert()`, `.rotate()`, `.translate()`, and `mate()`, and verify zero unintended overlaps with `npx fluidcad interfere`.
4. Export a flat SVG via FluidCAD (`npx fluidcad export svg --plane top --flat`), then post-process it into a stacked or packed 1:1 cut sheet (optionally split by material) with `npx fluidcad-lasercut`.

---

## Basic Shapes

Use native FluidCAD `sketch('xy', () => rect(...))` + `extrude()` for rectangular panels, and `extrudePolygon()` for arbitrary 2D polygon outlines. See [examples/basic-shapes.part.js](examples/basic-shapes.part.js).

```js
import { extrude, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { extrudePolygon } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 50;
const y = 100;

export const rectangle = part('Rectangle', () => {
  sketch('xy', () => rect([0, 0], x, y));
  extrude(thickness);
});

export const lBracket = part('L-Bracket', () => {
  extrudePolygon(
    [
      [0, 0],
      [x, 0],
      [x, y],
      [x / 2, y],
      [x / 2, y / 2],
      [0, y / 2],
    ],
    thickness,
  );
});
```

![Basic rectangle and custom L-bracket panels](readme/basic-shapes.png)

---

## Simple Tabs & Tab Holes

Add protruding tabs along panel edges with `addTabs()` (`direction`: `'up' | 'down' | 'left' | 'right'` or an angle in degrees) and matching interior slots (`direction: 'mid'`) or edge notches with `cutTabHoles()`. See [examples/simple-tabs.assembly.js](examples/simple-tabs.assembly.js).

```js
import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { addTabs, cutTabHoles } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 50;
const y = 80;
const wallHeight = 55;

export const tabPanel = part('Tab Panel', () => {
  sketch('xy', () => rect([0, 0], x, y));
  const body = extrude(thickness);
  addTabs(body, thickness, [
    { direction: 'up', x: x / 2, y },
    { direction: 'down', x: x / 2, y: 0 },
  ]);
});

export const slotPanel = part('Slot Panel', () => {
  sketch('xy', () => rect([0, 0], x, wallHeight));
  const body = extrude(thickness);
  cutTabHoles(body, thickness, [
    { direction: 'mid', x: x / 2 - thickness / 2, y: 15 },
  ]);
});

// Exploded (left) and joined (right)
insert(tabPanel).grounded();
insert(slotPanel).rotate('x', 90).translate(0, y + 18, -15).grounded();

insert(tabPanel).translate(x + 25, 0, 0).grounded();
insert(slotPanel).rotate('x', 90).translate(x + 25, y + thickness, -15).grounded();
```

![Simple tabs and matching mid tab hole — exploded and assembled](readme/simple-tabs.png)

---

## Finger Joints (`fingerJoint`)

`fingerJoint(face, { fingers?, startWithTab?, depth? })` is a FluidCAD custom tool feature (`operations: ['add', 'new', 'remove']`) that adds interlocking fingers (or cuts mating notches with `.remove()`) along any picked planar side face. When adding finger joints to multiple edges of the same base panel, use `.new()` on each `fingerJoint()` call and combine them with `fuse()` so corner fingers do not shift adjacent edge spans. See [examples/finger-joints.assembly.js](examples/finger-joints.assembly.js).

```js
import { extrude, fuse, insert, part, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { fingerJoint } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 60;
const y = 80;
const wallHeight = 50;

export const basePanel = part('Base Panel', () => {
  sketch('xy', () => rect([0, 0], x, y));
  const body = extrude(thickness);
  fuse(
    body,
    fingerJoint(body.sideFaces(face().facing('y')), { fingers: 4, startWithTab: true }).new(),
    fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true }).new(),
  );
});

export const wallPanel = part('Wall Panel', () => {
  sketch('xy', () => rect([0, 0], x, wallHeight));
  const body = extrude(thickness);
  fingerJoint(body.sideFaces(face().facing('-y')), { fingers: 4, startWithTab: true });
});

// Exploded (left) and interlocked (right)
insert(basePanel).grounded();
insert(wallPanel).rotate('x', 90).translate(0, y + thickness + 14, thickness + 10).grounded();

insert(basePanel).translate(x + 25, 0, 0).grounded();
insert(wallPanel).rotate('x', 90).translate(x + 25, y + thickness, thickness).grounded();
```

![Finger joints — exploded and interlocked flush](readme/finger-joints.png)

---

## Living Hinges & Sheet Bending (`livingHinge` & `bendSheet`)

Cut alternating kerf-bend slots across a sheet with the `livingHinge()` custom feature, and optionally preview the bent 3D shape with `bendSheet()` (which can be toggled off via a FluidCAD configuration when exporting the flat cut sheet). See [examples/living-hinge.assembly.js](examples/living-hinge.assembly.js).

```js
import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { bendSheet, cutCircles, livingHinge } from 'fluidcad-lasercut';

const thickness = 3.1;
const legA = 32;
const bendWidth = 22;
const legB = 32;
const totalLen = legA + bendWidth + legB;
const height = 36;

function buildHingedStrip(bent) {
  sketch('xy', () => rect([0, 0], totalLen, height));
  let body = extrude(thickness);
  body = livingHinge(body.endFaces(), {
    x: legA,
    width: bendWidth,
    pitch: 2,
    bridge: 4.5,
    slotWidth: 0.5,
  });
  body = cutCircles(body, thickness, [
    { radius: 3, x: 12, y: height / 2 },
    { radius: 3, x: totalLen - 12, y: height / 2 },
  ]);
  if (bent) {
    bendSheet(body, { x: legA, width: bendWidth, angle: -90, steps: 18 });
  }
}

export const flatBracket = part('Flat Developed Bracket', () => buildHingedStrip(false));
export const bentBracket = part('3D Bent Preview', () => buildHingedStrip(true));

insert(flatBracket).grounded();
insert(bentBracket).translate(totalLen + 20, 0, 0).grounded();
```

![Flat living-hinge strip next to its 90-degree bent 3D preview](readme/living-hinge.png)

---

## Bosses, Circles & Rectangular Cutouts

Compose native FluidCAD sketches (e.g. `circle()` + `extrude()` to fuse bosses) with `addRects()`, `cutCircles()`, and `cutRects()` for circular holes, edge notches, axis-aligned or rotated rectangular windows, and cross-lap slots. See [examples/features.assembly.js](examples/features.assembly.js).

```js
import { circle, extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { addRects, cutCircles, cutRects } from 'fluidcad-lasercut';

const thickness = 3.1;

export const featurePlate = part('Feature Plate', () => {
  sketch('xy', () => rect([0, 0], 75, 55));
  let body = extrude(thickness);

  // Add circular mounting ears with native FluidCAD sketches (extrude fuses by default)
  sketch('xy', () => {
    circle([0, 27.5], 8);
    circle([75, 27.5], 8);
  });
  body = extrude(thickness);

  // Add a rectangular alignment boss along the bottom edge
  body = addRects(body, thickness, [
    { x: 30, y: -5, width: 15, height: 5 },
  ]);

  // Cut mounting holes, an interior hole, and a semicircular edge notch
  body = cutCircles(body, thickness, [
    { radius: 3, x: 0, y: 27.5 },
    { radius: 3, x: 75, y: 27.5 },
    { radius: 6, x: 18, y: 38 },
    { radius: 7, x: 37.5, y: 55 },
  ]);

  // Cut axis-aligned and rotated rectangular windows
  cutRects(body, thickness, [
    { x: 12, y: 10, width: 24, height: 14 },
    { x: 52, y: 14, width: 16, height: 10, rotation: 30 },
  ]);
});

// Interlocking 3D cross-lap joint using matching half-height slots via cutRects
export const crossSlitTop = part('Cross Panel A', () => {
  sketch('xy', () => rect([0, 0], 60, 45));
  const body = extrude(thickness);
  cutRects(body, thickness, [
    { x: 30 - thickness / 2, y: 22.5, width: thickness, height: 22.5 },
  ]);
});

export const crossSlitBottom = part('Cross Panel B', () => {
  sketch('xy', () => rect([0, 0], 60, 45));
  const body = extrude(thickness);
  cutRects(body, thickness, [
    { x: 30 - thickness / 2, y: 0, width: thickness, height: 22.5 },
  ]);
});

insert(featurePlate).grounded();
insert(crossSlitTop).rotate('x', 90).translate(105, 30 + thickness / 2, 0).grounded();
insert(crossSlitBottom).rotate('x', 90).rotate('z', 90).translate(135 - thickness / 2, 0, 0).grounded();
```

![Mounting bosses, circular holes, rectangular cutouts, and cross-lap joint](readme/features.png)

---

## SVG Cutouts (`cutSvg`)

Cut arbitrary 2D vector artwork from an external `.svg` file (or inline SVG markup) cleanly through a panel with `cutSvg()`, with optional `x`, `y`, `scale`, `rotation`, and `dpi` — supporting `<path>` (lines, arcs, cubic/quadratic Béziers), `<rect>` (including rounded corners), `<circle>`, `<ellipse>`, `<polygon>`, nested `<g transform>`, physical units (`mm`, `cm`, `in`, `px`), and compound shapes with inner islands. See [examples/svg-cutouts.part.js](examples/svg-cutouts.part.js).

```js
import { extrude, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { cutSvg } from 'fluidcad-lasercut';

const thickness = 3.1;

const leafSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24mm" height="24mm" viewBox="0 0 24 24">
  <path d="M 12 1 C 21 6 22 18 12 23 C 2 18 3 6 12 1 Z"/>
</svg>`;

export const decorativePanel = part('Decorative Panel', () => {
  sketch('xy', () => rect([0, 0], 110, 55));
  let body = extrude(thickness);
  body = cutSvg(body, thickness, { file: './assets/star.svg', x: 10, y: 15.5 });
  body = cutSvg(body, thickness, { file: './assets/star.svg', x: 46, y: 20, scale: 0.75, rotation: 18 });
  cutSvg(body, thickness, { svg: leafSvg, x: 76, y: 15.5 });
});
```

![Panel with external star.svg and inline Bézier SVG cutouts](readme/svg-cutouts.png)

---

## Complex Assembly & Flat SVG Export

Combine tabbed stand panels and a 6-sided finger-jointed enclosure from reusable `.part.js` panels inside a single assembly — see [examples/panels.part.js](examples/panels.part.js) and [examples/stand.assembly.js](examples/stand.assembly.js).

| 3D Assembly (`examples/stand.assembly.js`) | Packed 1:1 SVG (`--pack`) |
| :---: | :---: |
| ![3D stand assembly](readme/stand-3d.png) | ![Packed 1:1 SVG cut sheet of the stand assembly](readme/stand-packed.svg) |

From your FluidCAD project directory:

```bash
npx fluidcad interfere -e stand.assembly.js --tolerance 0.01
npx fluidcad export svg --plane top --flat -e stand.assembly.js -o stand-flat.svg
npx fluidcad-lasercut stand-flat.svg --pack -o stand-packed.svg
# Or split into one packed SVG per material:
npx fluidcad-lasercut stand-flat.svg --pack -o 'stand_{material}.svg'
```

CLI options:

- `<input.svg>` — Flat SVG exported by `fluidcad export svg --plane top --flat`
- `-o, --out <path>` — Output SVG file path (default: `<input>-lasercut.svg` in the current directory). Include `{material}` (e.g. `-o 'sheets_{material}.svg'`) to split into one packed/flat SVG per `material` tag.
- `-p, --pack` — Nest panels tightly onto a compact sheet (rotates unnamed panels and interlocks concave outlines)
- `--spacing <mm>` — Gap between panels in mm (default: `5`, or `2` with `--pack`; minimum `1` with `--pack`)
- `--stroke-width <mm>` — Stroke width of visible edges in mm (default: `0.25`)
- `--margin <mm>` — Blank margin around the drawing in mm (default: `5`)

---

## Packing, `cutMetadata`, `partId`, and `flipForCut`

With `--pack` (or `pack: true`), unnamed panels are rotated and nested — including interlocking concave polygons such as L-brackets — while holes stay attached to their parent part and FluidCAD's exact `<circle>` / arc geometry is preserved.

Call `cutMetadata({ partId?, flipForCut?, material? })` inside any `part()` body to attach cut-sheet instructions:

- **`partId`** (`[A-Za-z0-9_-]+`, must be unique across instances): marks a panel for artwork registration. Named panels stay unrotated (`0°`), reserve their full bounding rectangle (so other parts do not nest into notches), and record their exact `[dx, dy]` translation from panel-local (already flipped) SVG coordinates in `<metadata id="lasercut-panel-offsets">` (readable via `readPanelOffsets(svg)`).
- **`flipForCut`** (`boolean`): reflects the panel in local X before flat layout / packing (useful for face-down cuts or back-side engraving).
- **`material`** (`string`): optional dynamic material tag overriding FluidCAD's native `part(...).material('...')` for `{material}` sheet splitting.

In [examples/packing.assembly.js](examples/packing.assembly.js), two concave L-brackets interlock when packed while the named `faceplate` (`cutMetadata({ partId: 'faceplate', flipForCut: true })`) stays unrotated with its top-left notch reserved:

| Stacked (default) | Packed (`--pack --spacing 2`) |
| :---: | :---: |
| ![Stacked SVG layout](readme/packing-stacked.svg) | ![Packed SVG layout with interlocking L-brackets and reserved faceplate](readme/packing-nested.svg) |

Programmatic usage in JavaScript/TypeScript:

```ts
import { readFileSync, writeFileSync } from 'node:fs';
import { processFlatSvg, readPanelOffsets } from 'fluidcad-lasercut';

const inputSvg = readFileSync('./packing-flat.svg', 'utf8');
const { svg, panels, offsets } = processFlatSvg(inputSvg, {
  pack: true,
  spacing: 2,
});
writeFileSync('./packing-packed.svg', svg, 'utf8');
console.log(readPanelOffsets(svg)); // { faceplate: [dx, dy] }
```

## API Reference

### Custom Features (`hub/features/*.feature.js`, also re-exported from `fluidcad-lasercut`)

- **`fingerJoint(face, { fingers?, startWithTab?, depth? })`** — FluidCAD tool feature (`operations: ['add', 'new', 'remove']`) adding interlocking fingers or cutting mating notches along a picked planar edge face. Use `.new()` + `fuse()` when adding finger joints to multiple adjacent edges of the same base panel.
- **`livingHinge(face, { x?, y?, width?, height?, pitch?, bridge?, slotWidth?, depth? })`** — FluidCAD tool feature (`operations: ['remove']`) cutting alternating flexible kerf slots across a bend zone on a picked planar sheet face.
- **`bendSheet(solid?, { x?, width?, angle?, steps? })`** — FluidCAD modifier feature applying a faceted 3D preview bend about local Y across a sheet bend zone in one timeline row.

### Composable Helpers

- **`extrudePolygon(points, thickness)`** — Extrude a 2D polygon outline in the XY plane.
- **`addRects(target, thickness, rects)`** / **`cutRects(target, thickness, rects)`** — Fuse or cut oriented 2D rectangles in minimal disjoint batches.
- **`cutCircles(target, thickness, circles)`** — Cut 2D circles through `target` in minimal disjoint batches.
- **`addTabs(target, thickness, tabs)`** / **`cutTabHoles(target, thickness, holes)`** — Fuse simple edge tabs or cut edge notches / interior tab slots in minimal disjoint batches.
- **`cutSvg(target, thickness, cutout)`** — Cut an external `.svg` file or inline SVG string cleanly through `target`, preserving nested holes/islands.
- **`cutMetadata({ partId?, flipForCut?, material? })`** — Publish SVG post-processing metadata (`lasercutPartId`, `lasercutFlipForCut`, optional dynamic `lasercutMaterial`) on the enclosing FluidCAD `part()`.

### SVG Post-Processing

- **`processFlatSvg(svgText, options?)`** — Pure SVG post-processor taking a flat SVG exported by `fluidcad export svg --plane top --flat`: applies `flipForCut`, stacks or packs (`pack: true`) panels, embeds `lasercut-panel-offsets` metadata, and returns `{ svg, panels, offsets }`.
- **`processFlatSvgsByMaterial(svgText, options?)`** — Splits a flat SVG into one stacked/packed sheet per `material` tag (`lasercutMaterial` property or native FluidCAD `part.material()`), returning `{ sheets }`.
- **`readPanelOffsets(svg)`** — Parses `<metadata id="lasercut-panel-offsets">` from an exported SVG and returns `Record<string, [number, number]>` mapping each `partId` from panel-local SVG coordinates `(±x, -y)` to the packed sheet.
- **`readSvgSubpaths(svg, options?)`** — Extracts all closed 2D contours from an exported SVG (sampling circles, ellipses, arcs, and Béziers).

## Development

On NixOS with `direnv`, `.envrc` provides Node.js via `use nix -p nodejs`.

```bash
npm install
npm run typecheck
npm run build
npm test
# Regenerate README images from ./examples/:
node scripts/render-readme-images.mjs
# Pack / publish the FluidCAD Hub package (@masonm/lasercut):
(cd hub && npx fluidcad pack)
```

## License

MIT (see [LICENSE](LICENSE)).
