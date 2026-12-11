import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { exportFlatSvg, OFFSET_METADATA_ID, readPanelOffsets } from '../dist/index.js';
import {
  exactPlacedBounds2D,
  extractExteriorPolygon,
  injectPanelOffsets,
  nestPanels,
  placementToPose,
} from '../dist/pack.js';
import { assertClose } from './setup.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function polygonArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function parseSvgViewBox(svg) {
  const m = svg.match(/viewBox="([^"]+)"/);
  assert.ok(m, 'SVG must have a viewBox');
  const [x, y, width, height] = m[1].trim().split(/\s+/).map(Number);
  return { x, y, width, height };
}

function parseSvgCircles(svg) {
  const circles = [];
  for (const m of svg.matchAll(/<circle\b[^>]*\bcx="([^"]+)"[^>]*\bcy="([^"]+)"[^>]*\br="([^"]+)"/g)) {
    circles.push({ cx: Number(m[1]), cy: Number(m[2]), r: Number(m[3]) });
  }
  return circles;
}

function boxesOverlap(a, b, tol = 1e-6) {
  return a.minX < b.maxX - tol && a.maxX > b.minX + tol && a.minY < b.maxY - tol && a.maxY > b.minY + tol;
}

describe('packing & SVG metadata (pure)', () => {
  describe('extractExteriorPolygon', () => {
    it('picks the largest exterior ring, ignores inner holes, and un-flips Y to model space', () => {
      // Model: 40x30 rect at [0..40, 0..30] with a 10x10 square hole and a circle hole.
      // FluidCAD SvgWriter writes y_svg = top - y_model (top = 30).
      const svg = `<?xml version="1.0"?>
<svg viewBox="-5 -5 50 40">
  <g id="visible">
    <path d="M 15 10 L 25 10 L 25 20 L 15 20 Z"/>
    <circle cx="8" cy="15" r="3"/>
    <path d="M 0 30 L 40 30 L 40 0 L 0 0 Z"/>
  </g>
</svg>`;
      const poly = extractExteriorPolygon(svg, { minX: 0, minY: 0, maxX: 40, maxY: 30 });
      assert.equal(poly.length, 4);
      assertClose(polygonArea(poly), 1200, 1e-6); // CCW positive area
      assertClose(Math.min(...poly.map((p) => p.y)), 0);
      assertClose(Math.max(...poly.map((p) => p.y)), 30);
    });

    it('samples SVG arc commands and standalone circle exteriors accurately', () => {
      const circleSvg = `<svg><g id="visible"><circle cx="20" cy="10" r="10"/></g></svg>`;
      const circlePoly = extractExteriorPolygon(circleSvg, { minX: 10, minY: 0, maxX: 30, maxY: 20 });
      assert.ok(circlePoly.length >= 16);
      assertClose(polygonArea(circlePoly), Math.PI * 100, 3);

      // Semicircle arch on top of a 20x10 rectangle
      const arcSvg = `<svg><g id="visible"><path d="M 0 20 L 20 20 L 20 10 A 10 10 0 0 0 0 10 Z"/></g></svg>`;
      const arcPoly = extractExteriorPolygon(arcSvg, { minX: 0, minY: 0, maxX: 20, maxY: 20 });
      assertClose(polygonArea(arcPoly), 200 + 0.5 * Math.PI * 100, 3);
    });

    it('falls back to bounding rectangle when SVG has no closed contours', () => {
      const poly = extractExteriorPolygon('<svg></svg>', { minX: 5, minY: 10, maxX: 25, maxY: 30 });
      assert.equal(poly.length, 4);
      assertClose(polygonArea(poly), 400);
    });
  });

  describe('nestPanels', () => {
    const lShape = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 20 },
      { x: 20, y: 20 },
      { x: 20, y: 60 },
      { x: 0, y: 60 },
    ];
    const lBounds = { minX: 0, minY: 0, minZ: 0, maxX: 60, maxY: 60, maxZ: 3 };

    it('rejects spacing below 1 mm and empty panel lists', () => {
      assert.throws(() => nestPanels([], 2), /empty/i);
      assert.throws(
        () =>
          nestPanels(
            [{ bounds: lBounds, contour: lShape, fixedOrientation: false, flipForCut: false }],
            0.5,
          ),
        /at least 1 mm/i,
      );
    });

    it('interlocks concave L-shapes into strictly less area than bounding-box packing', () => {
      const result = nestPanels(
        [
          { bounds: lBounds, contour: lShape, fixedOrientation: false, flipForCut: false },
          { bounds: lBounds, contour: lShape, fixedOrientation: false, flipForCut: false },
        ],
        2,
      );

      assert.equal(result.placements.length, 2);
      const sheetArea = result.sheetBounds.maxX * result.sheetBounds.maxY;
      // Bounding boxes side-by-side would be at least (60 + 2 + 60) * 60 = 7320 mm^2.
      // Interlocked L-shapes fit inside ~82 x 60 = 4920 mm^2.
      assert.ok(sheetArea < 6200, `Expected interlocked area < 6200, got ${sheetArea}`);
    });

    it('keeps fixedOrientation panels unrotated and reserves their full bounding rectangle', () => {
      const smallSquare = [
        { x: 0, y: 0 },
        { x: 25, y: 0 },
        { x: 25, y: 25 },
        { x: 0, y: 25 },
      ];
      const smallBounds = { minX: 0, minY: 0, minZ: 0, maxX: 25, maxY: 25, maxZ: 3 };

      const result = nestPanels(
        [
          { bounds: lBounds, contour: lShape, fixedOrientation: true, flipForCut: false },
          { bounds: smallBounds, contour: smallSquare, fixedOrientation: false, flipForCut: false },
        ],
        2,
      );

      assert.equal(result.placements[0].rotationDegrees, 0);
      // Even though the 25x25 square would easily fit inside the 40x40 notch of the L-shape,
      // the L-shape has fixedOrientation=true so its full 60x60 bounding box must remain clear.
      assert.equal(
        boxesOverlap(result.placements[0].placedBounds, result.placements[1].placedBounds),
        false,
        'Small square must not invade the reserved bounding box of a named panel',
      );
    });
  });

  describe('exactPlacedBounds2D & placementToPose', () => {
    const b = { minX: 0, minY: 0, minZ: 0, maxX: 40, maxY: 20, maxZ: 3 };

    it('computes exact bounds across 0/90/180/270 rotations and flipForCut', () => {
      assert.deepEqual(exactPlacedBounds2D(b, false, 10, 5, 0), { minX: 10, maxX: 50, minY: 5, maxY: 25 });
      assert.deepEqual(exactPlacedBounds2D(b, false, 20, 0, 90), { minX: 0, maxX: 20, minY: 0, maxY: 40 });
      assert.deepEqual(exactPlacedBounds2D(b, false, 40, 20, 180), { minX: 0, maxX: 40, minY: 0, maxY: 20 });
      assert.deepEqual(exactPlacedBounds2D(b, false, 0, 40, 270), { minX: 0, maxX: 20, minY: 0, maxY: 40 });
      assert.deepEqual(exactPlacedBounds2D(b, true, 40, 0, 0), { minX: 0, maxX: 40, minY: 0, maxY: 20 });
    });

    it('produces valid unit quaternions for both normal and flipForCut poses', () => {
      for (const flip of [false, true]) {
        for (const rot of [0, 90, 180, 270]) {
          const pose = placementToPose('inst-1', { x: 10, y: 20, rotationDegrees: rot }, b, flip);
          const q = pose.quaternion;
          assertClose(Math.hypot(q.x, q.y, q.z, q.w), 1, 1e-9);
          assertClose(pose.position.z, flip ? b.maxZ : -b.minZ, 1e-9);
        }
      }
    });
  });

  describe('injectPanelOffsets & readPanelOffsets', () => {
    it('round-trips sorted JSON offsets through SVG <metadata> and ignores empty maps', () => {
      const baseSvg = '<?xml version="1.0"?>\n<svg viewBox="0 0 100 100">\n  <title>Test</title>\n</svg>\n';
      assert.equal(injectPanelOffsets(baseSvg, {}), baseSvg);
      assert.deepEqual(readPanelOffsets(baseSvg), {});

      const withMeta = injectPanelOffsets(baseSvg, {
        z_panel: [12.34567, -0.00001],
        a_panel: [5, 10.25],
      });
      assert.ok(withMeta.includes(`<metadata id="${OFFSET_METADATA_ID}">`));
      // Keys must be serialized in sorted order.
      assert.ok(withMeta.indexOf('"a_panel"') < withMeta.indexOf('"z_panel"'));
      assert.deepEqual(readPanelOffsets(withMeta), {
        a_panel: [5, 10.25],
        z_panel: [12.3457, 0],
      });
    });
  });
});

describe('packing, partId & flipForCut integration', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-pack-'));
    symlinkSync(resolve(ROOT, 'node_modules'), resolve(tempDir, 'node_modules'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('packs the example assembly into significantly less sheet area than stacked layout', async () => {
    const stacked = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: 'stand.assembly.js',
      spacing: 2,
      margin: 0,
    });
    const packed = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: 'stand.assembly.js',
      pack: true,
      spacing: 2,
      margin: 0,
    });

    assert.equal(packed.panels.length, 9);
    const stackedBox = parseSvgViewBox(stacked.svg);
    const packedBox = parseSvgViewBox(packed.svg);
    const stackedArea = stackedBox.width * stackedBox.height;
    const packedArea = packedBox.width * packedBox.height;

    assert.ok(
      packedArea < stackedArea * 0.9,
      `Expected packed area (${packedArea.toFixed(1)}) < 90% of stacked area (${stackedArea.toFixed(1)})`,
    );
    assert.ok(
      Math.max(packedBox.width, packedBox.height) < stackedBox.height * 0.6,
      `Expected packed max span (${Math.max(packedBox.width, packedBox.height).toFixed(1)}) < 60% of stacked height (${stackedBox.height.toFixed(1)})`,
    );
  });

  it('interlocks concave L-shaped panels in FluidCAD into much less area than bounding-box stacking', async () => {
    const lPath = resolve(tempDir, 'interlock.assembly.js');
    writeFileSync(
      lPath,
      `
import { insert, part } from 'fluidcad/core';
import { lasercutout } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const bracket = part('L Bracket', () => {
  lasercutout({
    thickness: 3,
    points: [[0, 0], [60, 0], [60, 20], [20, 20], [20, 60], [0, 60]],
    circlesRemove: [{ radius: 3, x: 10, y: 10 }],
  });
});

insert(bracket).grounded();
insert(bracket).translate(80, 0, 0).grounded();
`,
    );

    const stacked = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: lPath,
      spacing: 2,
      margin: 0,
    });
    const packed = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: lPath,
      pack: true,
      spacing: 2,
      margin: 0,
    });

    const stackedBox = parseSvgViewBox(stacked.svg);
    const packedBox = parseSvgViewBox(packed.svg);
    assert.equal(parseSvgCircles(packed.svg).length, 2);
    assert.ok(
      packedBox.width * packedBox.height < stackedBox.width * stackedBox.height * 0.75,
      `Expected concave interlocking area (${(packedBox.width * packedBox.height).toFixed(1)}) < 75% of stacked (${(stackedBox.width * stackedBox.height).toFixed(1)})`,
    );
  });

  it('records exact lasercut-panel-offsets for named panels (both normal and flipForCut)', async () => {
    const entryPath = resolve(tempDir, 'named-panels.assembly.js');
    writeFileSync(
      entryPath,
      `
import { insert, part } from 'fluidcad/core';
import { lasercutout, lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

// Asymmetric L-shaped named panel with a registration hole at (10, 12), r=3
export const frontPanel = part('Front Panel', () => {
  lasercutout({
    thickness: 3,
    points: [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]],
    circlesRemove: [{ radius: 3, x: 10, y: 12 }],
    partId: 'front_plate',
  });
});

// Flipped named panel (50x30) with an asymmetric hole at local (12, 8), r=4.
// After flipForCut (local X -> -X), its flipped local coords are x = -12, y = 8
// and standalone flipped SVG coords (top = 30) are cx = -12, cy = 30 - 8 = 22.
export const backPanel = part('Back Panel', () => {
  lasercutoutSquare({
    thickness: 3,
    x: 50,
    y: 30,
    circlesRemove: [{ radius: 4, x: 12, y: 8 }],
    partId: 'back_plate',
    flipForCut: true,
  });
});

// Small unnamed 20x20 square that would fit in frontPanel's notch if not reserved.
export const spacer = part('Spacer', () => {
  lasercutoutSquare({
    thickness: 3,
    x: 20,
    y: 20,
  });
});

insert(frontPanel).grounded();
insert(backPanel).translate(80, 0, 0).grounded();
insert(spacer).translate(150, 0, 0).grounded();
`,
    );

    const packed = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: entryPath,
      pack: true,
      spacing: 2,
      margin: 0,
    });

    assert.equal(packed.panels.length, 3);

    const frontMeta = packed.panels.find((p) => p.partId === 'front_plate');
    const backMeta = packed.panels.find((p) => p.partId === 'back_plate');
    const spacerMeta = packed.panels.find((p) => !p.partId);
    assert.ok(frontMeta && backMeta && spacerMeta);

    // Named panels must stay unrotated
    assert.equal(frontMeta.rotation, undefined);
    assert.equal(backMeta.rotation, undefined);
    assert.equal(backMeta.flipped, true);

    // Spacer must not invade front_plate's reserved bounding rectangle
    assert.equal(
      boxesOverlap(
        { minX: frontMeta.x, minY: frontMeta.y, maxX: frontMeta.x + frontMeta.width, maxY: frontMeta.y + frontMeta.height },
        { minX: spacerMeta.x, minY: spacerMeta.y, maxX: spacerMeta.x + spacerMeta.width, maxY: spacerMeta.y + spacerMeta.height },
      ),
      false,
    );

    // Verify metadata offsets match the actual SVG circle centers to < 0.001 mm!
    const offsets = readPanelOffsets(packed.svg);
    assert.deepEqual(offsets, packed.offsets);
    assert.deepEqual(Object.keys(offsets), ['back_plate', 'front_plate']);

    const circles = parseSvgCircles(packed.svg);
    const frontHole = circles.find((c) => Math.abs(c.r - 3) < 0.01);
    const backHole = circles.find((c) => Math.abs(c.r - 4) < 0.01);
    assert.ok(frontHole, 'Expected r=3 hole for front_plate');
    assert.ok(backHole, 'Expected r=4 hole for back_plate');

    // Standalone front_plate SVG coords for (10, 12) with maxY=50: (10, 38)
    assertClose(10 + offsets.front_plate[0], frontHole.cx, 1e-3);
    assertClose(50 - 12 + offsets.front_plate[1], frontHole.cy, 1e-3);

    // Standalone flipped back_plate SVG coords for local (12, 8) with maxY=30: (-12, 22)
    assertClose(-12 + offsets.back_plate[0], backHole.cx, 1e-3);
    assertClose(30 - 8 + offsets.back_plate[1], backHole.cy, 1e-3);

    // Verify the back_plate hole is physically mirrored relative to its panel left edge:
    // original distance from left edge was 12; flipped distance must be 50 - 12 = 38.
    assertClose(backHole.cx - backMeta.x, 38, 1e-3);
  });

  it('honors flipForCut and emits offsets in non-packed mode and single-part .part.js files', async () => {
    const singlePartPath = resolve(tempDir, 'flipped-single.part.js');
    writeFileSync(
      singlePartPath,
      `
import { part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const flippedPlate = part('Flipped Plate', () => {
  lasercutoutSquare({
    thickness: 3,
    x: 50,
    y: 25,
    circlesRemove: [{ radius: 3, x: 10, y: 5 }],
    partId: 'solo_flipped',
    flipForCut: true,
  });
});
`,
    );

    const res = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: singlePartPath,
      margin: 0,
    });

    assert.equal(res.panels.length, 1);
    assert.equal(res.panels[0].partId, 'solo_flipped');
    assert.equal(res.panels[0].flipped, true);

    const offsets = readPanelOffsets(res.svg);
    assert.ok(offsets.solo_flipped);
    const circles = parseSvgCircles(res.svg);
    assert.equal(circles.length, 1);
    // Flipped hole x is 50 - 10 = 40 from left edge (x=0), y_svg is 25 - 5 = 20.
    assertClose(circles[0].cx, 40, 1e-3);
    assertClose(circles[0].cy, 20, 1e-3);
    assertClose(-10 + offsets.solo_flipped[0], circles[0].cx, 1e-3);
    assertClose(25 - 5 + offsets.solo_flipped[1], circles[0].cy, 1e-3);
  });

  it('supports partId and flipForCut in lasercutoutBox sideOptions', async () => {
    const boxPath = resolve(tempDir, 'named-box.assembly.js');
    writeFileSync(
      boxPath,
      `
import { lasercutoutBox } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const box = lasercutoutBox({
  thickness: 3,
  x: 40,
  y: 30,
  z: 20,
  sides: 4,
  sideOptions: {
    top: { partId: 'box_lid', flipForCut: true },
  },
});
`,
    );

    const res = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: boxPath,
      pack: true,
    });

    assert.equal(res.panels.length, 4);
    const lid = res.panels.find((p) => p.partId === 'box_lid');
    assert.ok(lid);
    assert.equal(lid.rotation, undefined);
    assert.equal(lid.flipped, true);
    assert.ok(readPanelOffsets(res.svg).box_lid);
  });

  it('throws when duplicate partId values appear across instances', async () => {
    const dupPath = resolve(tempDir, 'dup-id.assembly.js');
    writeFileSync(
      dupPath,
      `
import { insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const panel = part('Dup Panel', () => {
  lasercutoutSquare({ thickness: 3, x: 30, y: 20, partId: 'same_id' });
});

insert(panel).grounded();
insert(panel).translate(50, 0, 0).grounded();
`,
    );

    await assert.rejects(
      exportFlatSvg({ workspace: resolve(ROOT, 'examples'), entry: dupPath, pack: true }),
      /Duplicate partId "same_id"/,
    );
  });

  it('supports -p / --pack on the CLI', () => {
    const packedOut = resolve(tempDir, 'cli-packed.svg');
    execFileSync(
      process.execPath,
      [
        resolve(ROOT, 'dist', 'cli.js'),
        '-w',
        resolve(ROOT, 'examples'),
        '-e',
        'stand.assembly.js',
        '-p',
        '--spacing',
        '2',
        '-o',
        packedOut,
      ],
      { encoding: 'utf8' },
    );

    const svg = readFileSync(packedOut, 'utf8');
    assert.ok(svg.includes('<svg '));
    assert.ok(svg.includes('<circle '));
  });
});
