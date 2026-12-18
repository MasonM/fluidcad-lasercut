# fluidcad-lasercut

A TypeScript/JavaScript package for [FluidCAD](https://github.com/Fluid-CAD/FluidCAD) (`^0.2.0`) that provides composable custom features (`fingerJoint`, `livingHinge`) and 2D panel helpers (`extrudePolygon`, `addTabs`, `cutTabHoles`, `cutRects`, `cutCircles`, `cutSvg`, `cutMetadata`) for building 3D laser-cut assemblies, plus an SVG post-processor that turns FluidCAD's `fluidcad export svg --flat --slabs --manifest` output into stacked or tightly packed 1:1 cut sheets. Heavily inspired by [lasercut.scad](https://github.com/bmsleight/lasercut).

## Installation

Install alongside `fluidcad` (`^0.2.0`) in your FluidCAD project:

```bash
npm install fluidcad fluidcad-lasercut
```

## Idiomatic Workflow

1. Define each flat panel in a `.part.js` file inside FluidCAD's `part()` on the XY plane (extruded along `+Z` by `thickness`), starting with native `sketch()` / `rect()` / `extrude()` (or `extrudePolygon()` for arbitrary polygons) and composing `fluidcad-lasercut` custom features and helpers. For bent living-hinge panels, use native `fluidcad/sheet-metal` (`sheetMetal`, `tab`, `bend`, `unbend`, `rebend`) with `livingHinge` — `extrudePolygon()` and `addTabs()` automatically emit sheet-metal `tab()` features when `sheetMetal()` rules are active, so bent panels unfold automatically with `--flat`.
2. Tag sheet materials with native FluidCAD `part(...).material('...')` (or `cutMetadata({ material })` when the material is dynamic).
3. Assemble panels in 3D inside a `.assembly.js` file using standard FluidCAD `insert()`, `.rotate()`, `.translate()`, and `mate()`, and verify zero unintended overlaps with `npx fluidcad interfere`.
4. Export per-part flat SVGs and a manifest via FluidCAD (`npx fluidcad export svg --flat --slabs --manifest --bend-lines off`), then post-process the manifest into a stacked or packed 1:1 cut sheet (optionally split by material) with `npx fluidcad-lasercut`.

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

## Living Hinges (`livingHinge` + `fluidcad/sheet-metal`)

Cut alternating kerf-bend slots across a sheet with the `livingHinge()` custom feature. Combine it with FluidCAD's native `fluidcad/sheet-metal` tools (`sheetMetal`, `tab`, `bend`, `unbend`, `rebend`) to model the bent 3D shape directly while still unfolding flat automatically via `fluidcad export svg --flat`. See [examples/living-hinge.assembly.js](examples/living-hinge.assembly.js).

```js
import { insert, line, part, select, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { bend, rebend, sheetMetal, tab, unbend } from 'fluidcad/sheet-metal';
import { cutCircles, livingHinge } from 'fluidcad-lasercut';

const thickness = 3.1;
const legA = 32;
const bendWidth = 22;
const legB = 32;
const totalLen = legA + bendWidth + legB;
const height = 36;
const insideRadius = bendWidth / (Math.PI / 2) - 0.5 * thickness;

export const bentBracket = part('3D Bent Bracket', () => {
  sheetMetal(thickness).radius(insideRadius).kFactor(0.5);
  sketch('xy', () => rect([0, 0], totalLen, height));
  let body = tab();
  body = cutCircles(body, thickness, [
    { radius: 3, x: 12, y: height / 2 },
    { radius: 3, x: totalLen - 12, y: height / 2 },
  ]);
  const foldSketch = sketch(select(face().planar().facing('z')), () => {
    const fold = line([legA + bendWidth / 2, 0], [legA + bendWidth / 2, height]);
    return { fold };
  });
  const fold = bend(foldSketch.geometries.fold).angle(90);
  const flat = unbend(fold);
  livingHinge(select(face().planar().facing('z')), {
    x: legA,
    width: bendWidth,
    pitch: 2,
    bridge: 4.5,
    slotWidth: 0.5,
  });
  rebend(flat);
});
```

![Flat living-hinge strip next to its 90-degree bent 3D preview](readme/living-hinge.png)

---

## Bosses, Circles & Rectangular Cutouts

Compose native FluidCAD sketches (e.g. `circle()` / `rect()` + `extrude()` to fuse bosses) with `cutCircles()` and `cutRects()` for circular holes, edge notches, axis-aligned or rotated rectangular windows, and cross-lap slots. See [examples/features.assembly.js](examples/features.assembly.js).

```js
import { circle, extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { cutCircles, cutRects } from 'fluidcad-lasercut';

const thickness = 3.1;

export const featurePlate = part('Feature Plate', () => {
  sketch('xy', () => rect([0, 0], 75, 55));
  let body = extrude(thickness);

  // Add circular mounting ears and a rectangular boss (extrude fuses by default)
  sketch('xy', () => {
    circle([0, 27.5], 8);
    circle([75, 27.5], 8);
    rect([30, -5], 15, 5);
  });
  body = extrude(thickness);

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
```

![Mounting bosses, circular holes, rectangular cutouts, and cross-lap joint](readme/features.png)

---

## SVG Cutouts (`cutSvg`)

For a shared edge rather than a closed cutout, draw one **open path** per
edge and give each a unique SVG ID. `readSvgPaths` reads those IDs even on
hidden layers, applying nested transforms without flipping Y or converting
the document to millimeters. It accepts `file` (resolved like `cutSvg`) or
inline `svg`, and optional `curveSegments` and `circleSegments`.

```js
import { readSvgPaths } from 'fluidcad-lasercut';

const { viewBox, paths } = readSvgPaths({ file: './seams.svg', ids: ['edge'] });
const edge = paths.edge.map(({ x, y }) => [x - viewBox.x, viewBox.y + viewBox.height - y]);
```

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
npx fluidcad export svg --flat --slabs --manifest --bend-lines off -e stand.assembly.js -o build/stand.svg
npx fluidcad-lasercut build/stand-manifest.json --pack -o stand-packed.svg
# Or split into one packed SVG per material:
npx fluidcad-lasercut build/stand-manifest.json --pack -o 'stand_{material}.svg'
```

CLI options:

- `<input-manifest.json | input.svg>` — Flat-pattern manifest JSON exported by `fluidcad export svg --flat [--slabs] --manifest`, or a single flat SVG file
- `-o, --out <path>` — Output SVG file path (default: `<input>-lasercut.svg` in the current directory). Include `{material}` (e.g. `-o 'sheets_{material}.svg'`) to split into one packed/flat SVG per `material` tag.
- `-p, --pack` — Nest panels tightly onto a compact sheet (rotates unnamed panels and interlocks concave outlines)
- `--spacing <mm>` — Gap between panels in mm (default: `5`, or `2` with `--pack`; minimum `1` with `--pack`)
- `--stroke-width <mm>` — Stroke width of visible edges in mm (default: `0.25`)
- `--margin <mm>` — Blank margin around the drawing in mm (default: `5`)

---

## Packing, `cutMetadata`, `partId`, and `flipForCut`

With `--pack` (or `pack: true`), unnamed panels are rotated and nested — including interlocking concave polygons such as L-brackets — while holes stay attached to their parent part and FluidCAD's exact `<circle>` / arc geometry is preserved.

Call `cutMetadata({ partId?, flipForCut?, material? })` inside any `part()` body to attach cut-sheet instructions (exported in FluidCAD's `flat-manifest` under `properties`):

- **`partId`** (`[A-Za-z0-9_-]+`, must be unique across instances): marks a panel for artwork registration. Named panels stay unrotated (`0°`), reserve their full bounding rectangle (so other parts do not nest into notches), and record their exact `[dx, dy]` translation from panel-local (already flipped) SVG coordinates in `<metadata id="lasercut-panel-offsets">` (readable via `readPanelOffsets(svg)`).
- **`flipForCut`** (`boolean`): reflects the panel in local X before flat layout / packing (useful for face-down cuts or back-side engraving).
- **`material`** (`string`): optional dynamic material tag overriding FluidCAD's native `part(...).material('...')` for `{material}` sheet splitting.

In [examples/packing.assembly.js](examples/packing.assembly.js), two concave L-brackets interlock when packed while the named `faceplate` (`cutMetadata({ partId: 'faceplate', flipForCut: true })`) stays unrotated with its top-left notch reserved:

| Stacked (default) | Packed (`--pack --spacing 2`) |
| :---: | :---: |
| ![Stacked SVG layout](readme/packing-stacked.svg) | ![Packed SVG layout with interlocking L-brackets and reserved faceplate](readme/packing-nested.svg) |

Programmatic usage in JavaScript/TypeScript:

```ts
import { writeFileSync } from 'node:fs';
import { processFlatManifestFile, readPanelOffsets } from 'fluidcad-lasercut';

const { svg, panels, offsets } = processFlatManifestFile('./build/packing-manifest.json', {
  pack: true,
  spacing: 2,
});
writeFileSync('./packing-packed.svg', svg, 'utf8');
console.log(readPanelOffsets(svg)); // { faceplate: [dx, dy] }
```

## API Reference

### Custom Features (`hub/features/*.feature.js`, also re-exported from `fluidcad-lasercut`)

- **`fingerJoint(face, { fingers?, startWithTab?, depth? })`** — FluidCAD tool feature (`operations: ['add', 'new', 'remove']`) adding interlocking fingers or cutting mating notches along a picked planar edge face. Use `.new()` + `fuse()` when adding finger joints to multiple adjacent edges of the same base panel.
- **`livingHinge(face, { x?, y?, width?, height?, pitch?, bridge?, slotWidth?, depth? })`** — FluidCAD tool feature (`operations: ['remove']`) cutting alternating flexible kerf slots across a bend zone on a planar sheet face (or coplanar unbent faces).

### Composable Helpers

- **`extrudePolygon(points, thickness?)`** — Build a 2D polygon panel in the XY plane (uses sheet-metal `tab()` when `sheetMetal()` rules are active, otherwise `extrude(thickness)`).
- **`cutRects(target, thickness, rects)`** — Cut oriented 2D rectangles through `target` in minimal disjoint batches.
- **`cutCircles(target, thickness, circles)`** — Cut 2D circles through `target` in minimal disjoint batches.
- **`addTabs(target, thickness, tabs)`** / **`cutTabHoles(target, thickness, holes)`** — Add simple edge tabs (uses sheet-metal `tab()` when `sheetMetal()` rules are active, otherwise `extrude()` + `fuse()`) or cut edge notches / interior tab slots in minimal disjoint batches.
- **`cutSvg(target, thickness, cutout)`** — Cut an external `.svg` file or inline SVG string cleanly through `target`, preserving nested holes/islands.
- **`cutMetadata({ partId?, flipForCut?, material? })`** — Publish SVG post-processing metadata (`lasercutPartId`, `lasercutFlipForCut`, optional dynamic `lasercutMaterial`) on the enclosing FluidCAD `part()`.

### SVG Post-Processing

- **`processFlatManifest(manifest, partSvgs, options?)`** / **`processFlatManifestFile(manifestPath, options?)`** — Post-process a FluidCAD flat manifest (`fluidcad export svg --flat [--slabs] --manifest`) and its per-part flat SVGs: expands `quantity`, applies `flipForCut`, stacks or packs (`pack: true`) panels, embeds `lasercut-panel-offsets` metadata, and returns `{ svg, panels, offsets }`.
- **`processFlatManifestByMaterial(manifest, partSvgs, options?)`** / **`processFlatManifestFileByMaterial(manifestPath, options?)`** — Splits a flat manifest into one stacked/packed sheet per `material` tag (`lasercutMaterial` property or native FluidCAD `part.material()`), returning `{ sheets }`.
- **`processFlatSvg(svgText, options?)`** / **`processFlatSvgsByMaterial(svgText, options?)`** — Post-process a single flat SVG directly.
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
