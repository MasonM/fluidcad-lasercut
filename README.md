# fluidcad-lasercut

A POC TypeScript package for [FluidCAD](https://github.com/Fluid-CAD/FluidCAD) that builds 3D laser-cut assemblies from 2D panels — supporting simple tabs, finger joints, boxes, circles, slits, cutouts, and SVG cutouts — and automatically exports flat 1:1 (or tightly packed) SVG cut sheets. Heavily inspired by [lasercut.scad](https://github.com/bmsleight/lasercut).

> [!WARNING]
> This is tightly coupled to FluidCAD internals and will probably break with the next release. Don't rely on this.

## Installation

Install alongside `fluidcad` (`^0.1.0`) in your FluidCAD project:

```bash
npm install fluidcad fluidcad-lasercut
```

## Idiomatic Workflow

1. Define each flat panel in a `.part.js` file using FluidCAD's `part()` with `lasercutout()` or `lasercutoutSquare()`. Panels are modeled flat on the XY plane (extruded along `+Z` by `thickness`).
2. Assemble panels in 3D inside a `.assembly.js` file using standard FluidCAD `insert()`, `.rotate()`, `.translate()`, `mate()`, and `lasercutoutBox()`.
3. Export a flat or packed 1:1 SVG cut sheet with `npx fluidcad-lasercut` — no modifications to `init.js` or special 2D/3D flags needed.

---

## Basic Shapes

Use `lasercutoutSquare()` for rectangular panels and `lasercutout()` for arbitrary 2D polygon outlines (`points`). See [examples/basic-shapes.part.js](examples/basic-shapes.part.js).

```js
import { part } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 50;
const y = 100;

export const rectangle = part('Rectangle', () => {
  lasercutoutSquare({ thickness, x, y });
});

export const lBracket = part('L-Bracket', () => {
  lasercutout({
    thickness,
    points: [
      [0, 0],
      [x, 0],
      [x, y],
      [x / 2, y],
      [x / 2, y / 2],
      [0, y / 2],
    ],
  });
});
```

![Basic rectangle and custom L-bracket panels](readme/basic-shapes.png)

---

## Simple Tabs & Tab Holes

Add protruding tabs along panel edges with `simpleTabs` (`direction`: `'up' | 'down' | 'left' | 'right'` or an angle in degrees) and matching interior slots (`direction: 'mid'`) or edge notches with `simpleTabHoles`. See [examples/simple-tabs.assembly.js](examples/simple-tabs.assembly.js).

```js
import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 50;
const y = 80;

export const tabPanel = part('Tab Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y,
    simpleTabs: [
      { direction: 'up', x: x / 2, y },
      { direction: 'down', x: x / 2, y: 0 },
    ],
  });
});

export const slotPanel = part('Slot Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y: 55,
    simpleTabHoles: [
      { direction: 'mid', x: x / 2 - thickness / 2, y: 15 },
    ],
  });
});

// Exploded (left) and joined (right)
insert(tabPanel).grounded();
insert(slotPanel).rotate('x', 90).translate(0, y + 18, -15).grounded();

insert(tabPanel).translate(x + 25, 0, 0).grounded();
insert(slotPanel).rotate('x', 90).translate(x + 25, y + thickness, -15).grounded();
```

![Simple tabs and matching mid tab hole — exploded and assembled](readme/simple-tabs.png)

---

## Finger Joints

Add interlocking edge fingers with `fingerJoints`. Pair `startWithTab: true` on one edge with `startWithTab: false` on the mating edge so the two panels lock flush. See [examples/finger-joints.assembly.js](examples/finger-joints.assembly.js).

```js
import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from 'fluidcad-lasercut';

const thickness = 3.1;
const x = 60;
const y = 80;

export const basePanel = part('Base Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y,
    fingerJoints: [
      { direction: 'up', startWithTab: true, fingers: 4 },
      { direction: 'down', startWithTab: true, fingers: 4 },
    ],
  });
});

export const wallPanel = part('Wall Panel', () => {
  lasercutoutSquare({
    thickness,
    x,
    y: 50,
    fingerJoints: [
      { direction: 'down', startWithTab: true, fingers: 4 },
    ],
  });
});

// Exploded (left) and interlocked (right)
insert(basePanel).grounded();
insert(wallPanel).rotate('x', 90).translate(0, y + thickness + 14, thickness + 10).grounded();

insert(basePanel).translate(x + 25, 0, 0).grounded();
insert(wallPanel).rotate('x', 90).translate(x + 25, y + thickness, thickness).grounded();
```

![Finger joints — exploded and interlocked flush](readme/finger-joints.png)

---

## Boxes (3, 4, 5, or 6 Sides)

`lasercutoutBox()` creates a finger-jointed box as a FluidCAD `Assembly` with 3, 4, 5, or 6 sides, automatically aligning finger joints and corner tabs to produce exact outer dimensions `x × y × z`. See [examples/boxes.assembly.js](examples/boxes.assembly.js).

```js
import { insert } from 'fluidcad/core';
import { lasercutoutBox } from 'fluidcad-lasercut';

const thickness = 3.1;

for (const [index, sides] of [3, 4, 5, 6].entries()) {
  const box = lasercutoutBox({
    name: `${sides}-Sided Box`,
    thickness,
    x: 50,
    y: 50,
    z: 65,
    sides,
    numFingers: 3,
  });
  insert(box).translate(index * 72, 0, 0).grounded();
}
```

![3-, 4-, 5-, and 6-sided finger-jointed boxes](readme/boxes.png)

---

## Circles, Cutouts & Slits

Panels also support additive bosses (`circlesAdd`), circular holes and edge notches (`circlesRemove`), axis-aligned or rotated rectangular windows (`cutouts`), and edge `slits` for cross-lap joints. See [examples/features.assembly.js](examples/features.assembly.js).

```js
import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from 'fluidcad-lasercut';

const thickness = 3.1;

export const featurePlate = part('Feature Plate', () => {
  lasercutoutSquare({
    thickness,
    x: 75,
    y: 55,
    circlesAdd: [
      { radius: 8, x: 0, y: 27.5 },
      { radius: 8, x: 75, y: 27.5 },
    ],
    circlesRemove: [
      { radius: 3, x: 0, y: 27.5 },
      { radius: 3, x: 75, y: 27.5 },
      { radius: 6, x: 18, y: 38 },
      { radius: 7, x: 37.5, y: 55 }, // semicircular edge notch
    ],
    cutouts: [
      { x: 12, y: 10, width: 24, height: 14 },
      { x: 52, y: 14, width: 16, height: 10, rotation: 30 },
    ],
  });
});

// Interlocking 3D cross-lap joint using matching half-height slits
export const crossSlitTop = part('Cross Panel A', () => {
  lasercutoutSquare({
    thickness,
    x: 60,
    y: 45,
    slits: [{ direction: 'up', x: 30, y: 45, length: 22.5 }],
  });
});

export const crossSlitBottom = part('Cross Panel B', () => {
  lasercutoutSquare({
    thickness,
    x: 60,
    y: 45,
    slits: [{ direction: 'down', x: 30, y: 0, length: 22.5 }],
  });
});

insert(featurePlate).grounded();
insert(crossSlitTop).rotate('x', 90).translate(105, 30 + thickness / 2, 0).grounded();
insert(crossSlitBottom).rotate('x', 90).rotate('z', 90).translate(135 - thickness / 2, 0, 0).grounded();
```

![Circles, cutouts, and cross-lap slit joint](readme/features.png)

---

## SVG Cutouts (`svgCutouts`)

Import arbitrary 2D vector cutouts from an external `.svg` file (or inline SVG markup) with `svgCutouts`, with optional `x`, `y`, `scale`, `rotation`, and `dpi` — supporting `<path>` (lines, arcs, cubic/quadratic Béziers), `<rect>` (including rounded corners), `<circle>`, `<ellipse>`, `<polygon>`, nested `<g transform>`, physical units (`mm`, `cm`, `in`, `px`), and compound shapes with inner holes. See [examples/svg-cutouts.part.js](examples/svg-cutouts.part.js).

```js
import { part } from 'fluidcad/core';
import { lasercutoutSquare } from 'fluidcad-lasercut';

const leafSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24mm" height="24mm" viewBox="0 0 24 24">
  <path d="M 12 1 C 21 6 22 18 12 23 C 2 18 3 6 12 1 Z"/>
</svg>`;

export const decorativePanel = part('Decorative Panel', () => {
  lasercutoutSquare({
    thickness: 3.1,
    x: 110,
    y: 55,
    svgCutouts: [
      { file: './assets/star.svg', x: 10, y: 15.5 },
      { file: './assets/star.svg', x: 46, y: 20, scale: 0.75, rotation: 18 },
      { svg: leafSvg, x: 76, y: 15.5 },
    ],
  });
});
```

![Panel with external star.svg and inline Bézier SVG cutouts](readme/svg-cutouts.png)

---

## Box with Per-Side Features (`sideOptions`)

Pass `sideOptions` (`bottom`, `top`, `front`, `back`, `left`, `right`) to `lasercutoutBox()` to customize individual box panels with holes, cutouts, slits, `partId`, and `flipForCut`. See [examples/box-features.assembly.js](examples/box-features.assembly.js).

```js
import { insert } from 'fluidcad/core';
import { lasercutoutBox } from 'fluidcad-lasercut';

const enclosure = lasercutoutBox({
  name: 'Enclosure',
  thickness: 3.1,
  x: 100,
  y: 70,
  z: 55,
  sides: 6,
  numFingers: 3,
  sideOptions: {
    top: {
      partId: 'enclosure_lid',
      flipForCut: true,
      circlesRemove: [
        { radius: 14, x: 47, y: 32 },
        { radius: 2.5, x: 10, y: 10 },
        { radius: 2.5, x: 84, y: 10 },
        { radius: 2.5, x: 10, y: 54 },
        { radius: 2.5, x: 84, y: 54 },
      ],
    },
    front: {
      cutouts: [{ x: 14, y: 14, width: 42, height: 22 }],
      circlesRemove: [
        { radius: 4, x: 70, y: 25 },
        { radius: 4, x: 82, y: 25 },
      ],
    },
    left: {
      cutouts: [
        { x: 12, y: 12, width: 4, height: 40 },
        { x: 22, y: 12, width: 4, height: 40 },
        { x: 32, y: 12, width: 4, height: 40 },
      ],
    },
  },
});

insert(enclosure).grounded();
```

![6-sided enclosure box with per-side holes, display cutout, and vent slots](readme/box-features.png)

---

## Complex Assembly & Flat SVG Export

Combine standalone panels (`panels.part.js`) and a finger-jointed `lasercutoutBox()` in one assembly — see [examples/panels.part.js](examples/panels.part.js) and [examples/stand.assembly.js](examples/stand.assembly.js).

| 3D Assembly (`examples/stand.assembly.js`) | Packed 1:1 SVG (`--pack`) |
| :---: | :---: |
| ![3D stand assembly](readme/stand-3d.png) | ![Packed 1:1 SVG cut sheet of the stand assembly](readme/stand-packed.svg) |

From your FluidCAD project directory (which has the standard `init.js` generated by `npx fluidcad init`):

```bash
npx fluidcad-lasercut -e stand.assembly.js -o stand-flat.svg
# Or nest panels tightly onto a compact sheet:
npx fluidcad-lasercut -e stand.assembly.js --pack -o stand-packed.svg
```

CLI options (matching FluidCAD's CLI conventions):

- `-w, --workspace <path>` — Workspace directory (defaults to cwd)
- `-e, --entry <file>` — Entry model file: `.part.js`, `.assembly.js`, or `.fluid.js` (auto-detected if only one exists in the workspace)
- `-o, --out <path>` — Output SVG file path (default: `<entry>-flat.svg` in the current directory). Include `{material}` (e.g. `-o 'sheets_{material}.svg'`) to render once and write one packed/flat SVG per `material` tag.
- `-p, --pack` — Nest panels tightly onto a compact sheet (rotates unnamed panels and interlocks concave outlines)
- `--spacing <mm>` — Gap between panels in mm (default: `5`, or `2` with `--pack`; minimum `1` with `--pack`)
- `--stroke-width <mm>` — Stroke width of visible edges in mm (default: `0.25`)
- `--margin <mm>` — Blank margin around the drawing in mm (default: `5`)
- `--interference-tolerance <mm3>` — Minimum overlap volume in mm³ treated as a fatal assembly clash (default: `0.01`)
- `--no-interference-check` — Skip the 3D assembly interference check before exporting

---

## Packing, `partId`, and `flipForCut`

With `--pack` (or `pack: true`), unnamed panels are rotated and nested — including interlocking concave polygons such as L-brackets — while holes stay attached to their parent part and FluidCAD's exact `<circle>` / arc geometry is preserved.

- **`partId`** (`[A-Za-z0-9_-]+`, must be unique across instances): marks a panel for artwork registration. Named panels stay unrotated (`0°`), reserve their full bounding rectangle (so other parts do not nest into notches), and record their exact `[dx, dy]` translation from panel-local (already flipped) SVG coordinates in `<metadata id="lasercut-panel-offsets">` (readable via `readPanelOffsets(svg)`).
- **`flipForCut`** (`boolean`): reflects the panel in local X before flat layout / packing (useful for face-down cuts or back-side engraving).

In [examples/packing.assembly.js](examples/packing.assembly.js), two concave L-brackets interlock when packed while the named `faceplate` (`partId: 'faceplate'`, `flipForCut: true`) stays unrotated with its top-left notch reserved:

| Stacked (default) | Packed (`--pack --spacing 2`) |
| :---: | :---: |
| ![Stacked SVG layout](readme/packing-stacked.svg) | ![Packed SVG layout with interlocking L-brackets and reserved faceplate](readme/packing-nested.svg) |

Programmatic usage in JavaScript/TypeScript:

```ts
import { writeFileSync } from 'node:fs';
import { exportFlatSvg, readPanelOffsets } from 'fluidcad-lasercut';

const { svg, panels, offsets } = await exportFlatSvg({
  workspace: '.',
  entry: 'packing.assembly.js',
  pack: true,
  spacing: 2,
});
writeFileSync('./packing-packed.svg', svg, 'utf8');
console.log(readPanelOffsets(svg)); // { faceplate: [dx, dy] }
```

## API Reference

- **`lasercutout(options)`** — Extrude a 2D `points` polygon by `thickness` in the XY plane with optional `noJointPoints`, `simpleTabs`, `simpleTabHoles`, `fingerJoints`, `circlesAdd`, `circlesRemove`, `slits`, `livingHinges`, `cutouts`, `svgCutouts`, `color`, `material`, `partId`, and `flipForCut`. Returns the resulting FluidCAD `ISceneObject`.
- **`lasercutoutSquare(options)`** — Rectangular convenience wrapper taking `{ thickness, x, y, ... }`.
- **`lasercutBend(body, options)`** — Faceted 3D preview bend about local Y for a living-hinge panel; automatically stays flat during `exportFlatSvg()`.
- **`lasercutoutBox(options)`** — Returns a FluidCAD `Assembly` for a 3-, 4-, 5-, or 6-sided finger-jointed box with outer dimensions `x × y × z` and optional per-side `sideOptions` (`bottom`, `top`, `front`, `back`, `left`, `right`).
- **`exportFlatSvg(options)`** — Loads the project's `init.js`, renders an `.assembly.js` or `.part.js` entry file, verifies that 3D assembly panels do not overlap above `interferenceTolerance` (default `0.01` mm³; disable with `checkInterference: false`), lays all panel instances flat on XY (optionally packed with `pack: true`), and returns `{ svg, fileName, panels, offsets, warnings }`.
- **`exportFlatSvgsByMaterial(options)`** — Renders the entry file once, checks 3D assembly interference once, and exports one flat/packed SVG sheet per `material` tag (`{ sheets, warnings }`).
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
```

## License

MIT (see [LICENSE](LICENSE)).
