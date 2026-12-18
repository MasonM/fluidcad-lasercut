import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { extrude, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { cutSvg, readSvgPaths } from '../dist/index.js';
import { readSvgMetadata, writeSvgMetadata } from '../dist/svg.js';
import { parseSvgCutoutPolygons } from '../dist/svg-cutout.js';
import {
  assertClose,
  assertValidScene,
  currentEngine,
  currentScene,
  render,
  renderedSolidIds,
  setupOC,
  singleSolidProps,
} from './setup.mjs';

function polyArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

describe('SVG parser & svgCutout polygons (pure)', () => {
  it('reads open paths by ID on hidden layers in transformed viewBox coordinates', () => {
    const svg = `<svg viewBox="-1 2 100 20">
      <path id="line" display="none" d="M90 0v10"/>
      <g transform="translate(3 4)" style="display:none">
        <path id="leaf" transform="scale(2)" d="M1 2
          c0 2 2 2 2 0"/>
      </g>
    </svg>`;
    const { viewBox, paths } = readSvgPaths({ svg, ids: ['leaf', 'line'], curveSegments: 2 });
    assert.deepEqual(viewBox, { x: -1, y: 2, width: 100, height: 20 });
    assert.deepEqual(paths.leaf, [{ x: 5, y: 8 }, { x: 7, y: 11 }, { x: 9, y: 8 }]);
    assert.deepEqual(paths.line, [{ x: 90, y: 0 }, { x: 90, y: 10 }]);
    assert.throws(() => readSvgPaths({ svg, ids: ['missing'] }), /#missing/);
    assert.throws(() => readSvgPaths({ svg: svg.replace('v10', 'v10z'), ids: ['line'] }), /open subpath/);
  });

  it('parses rect, circle, ellipse, polygon, and skips defs/display=none', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
      <defs><rect x="0" y="0" width="99" height="49"/></defs>
      <rect x="0" y="0" width="10" height="10" display="none"/>
      <rect x="10" y="10" width="20" height="10"/>
      <circle cx="50" cy="25" r="5"/>
      <ellipse cx="75" cy="25" rx="6" ry="3"/>
      <polygon points="85,10 95,10 90,20"/>
    </svg>`;
    const regions = parseSvgCutoutPolygons({ svg });
    assert.equal(regions.length, 4);

    const areas = regions.map((r) => polyArea(r.exterior)).sort((a, b) => a - b);
    assertClose(areas[0], 50, 0.5); // triangle: 0.5 * 10 * 10
    assertClose(areas[1], Math.PI * 18, 2); // ellipse: pi * 6 * 3
    assertClose(areas[2], Math.PI * 25, 2); // circle: pi * 5^2
    assertClose(areas[3], 200, 0.5); // rect: 20 * 10
  });

  it('handles nested <g transform> matrices, relative path commands, and Y-axis flip', () => {
    // 20x10 rect at SVG (0, 0..10) inside a 40x30 document -> model Y is [20, 30].
    // With <g transform="translate(5, 10) scale(2)"> and path "m0,0 h5 v5 h-5 z",
    // SVG coords are [5..15, 10..20], so model coords are [5..15, 10..20].
    const svg = `<svg width="40mm" height="30mm" viewBox="0 0 40 30">
      <g transform="translate(5, 10)">
        <g transform="scale(2)">
          <path d="m0,0 h5 v5 h-5 z"/>
        </g>
      </g>
    </svg>`;
    const regions = parseSvgCutoutPolygons({ svg });
    assert.equal(regions.length, 1);
    const xs = regions[0].exterior.map((p) => p[0]);
    const ys = regions[0].exterior.map((p) => p[1]);
    assertClose(Math.min(...xs), 5);
    assertClose(Math.max(...xs), 15);
    assertClose(Math.min(...ys), 10);
    assertClose(Math.max(...ys), 20);
  });

  it('converts physical units (in, cm, px with custom dpi) and applies scale/rotation/x/y', () => {
    const inchSvg = `<svg width="1in" height="1in" viewBox="0 0 10 10">
      <rect x="0" y="0" width="10" height="10"/>
    </svg>`;
    const [inRegion] = parseSvgCutoutPolygons({ svg: inchSvg });
    assertClose(polyArea(inRegion.exterior), 25.4 * 25.4, 0.5);

    const pxSvg = `<svg width="96px" height="96px" viewBox="0 0 96 96">
      <rect x="0" y="0" width="96" height="96"/>
    </svg>`;
    const [pxRegion] = parseSvgCutoutPolygons({ svg: pxSvg, dpi: 96, scale: 0.5, x: 10, y: 20 });
    assertClose(polyArea(pxRegion.exterior), 12.7 * 12.7, 0.5);
    assertClose(Math.min(...pxRegion.exterior.map((p) => p[0])), 10);
    assertClose(Math.min(...pxRegion.exterior.map((p) => p[1])), 20);
  });

  it('groups compound paths with inner holes using even-odd containment', () => {
    const donutSvg = `<svg width="40mm" height="40mm" viewBox="0 0 40 40">
      <path d="M 5 5 H 35 V 35 H 5 Z M 15 15 H 25 V 25 H 15 Z"/>
    </svg>`;
    const regions = parseSvgCutoutPolygons({ svg: donutSvg });
    assert.equal(regions.length, 1);
    assertClose(polyArea(regions[0].exterior), 900);
    assert.equal(regions[0].holes.length, 1);
    assertClose(polyArea(regions[0].holes[0]), 100);
  });

  it('round-trips SVG metadata via svg.js DOM without regexes and preserves XML prolog', () => {
    const src = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Demo</title><rect width="10" height="10"/></svg>\n';
    const out = writeSvgMetadata(src, 'test-meta', '{"a":[1,2],"b":"x&y<z"}');
    assert.ok(out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'));
    assert.equal(readSvgMetadata(out, 'test-meta'), '{"a":[1,2],"b":"x&y<z"}');
    // Updating replaces the existing node rather than duplicating it
    const updated = writeSvgMetadata(out, 'test-meta', '{"c":3}');
    assert.equal(readSvgMetadata(updated, 'test-meta'), '{"c":3}');
    assert.equal(updated.match(/id="test-meta"/g)?.length, 1);
  });

  it('validates invalid svgCutout inputs', () => {
    assert.throws(() => parseSvgCutoutPolygons({}), /exactly one of `file` or `svg`/);
    assert.throws(
      () => parseSvgCutoutPolygons({ file: 'a.svg', svg: '<svg/>' }),
      /exactly one of `file` or `svg`/,
    );
    assert.throws(() => parseSvgCutoutPolygons({ svg: '<svg/>', scale: 0 }), /scale/i);
    assert.throws(() => parseSvgCutoutPolygons({ svg: '<svg/>', dpi: -1 }), /dpi/i);
    assert.throws(() => parseSvgCutoutPolygons({ svg: '<svg></svg>' }), /no closed shapes/i);
    assert.throws(() => parseSvgCutoutPolygons('definitely-missing-file.svg'), /not found/i);
  });
});

describe('svgCutouts FluidCAD integration', () => {
  setupOC();

  let tempDir;
  const t = 3;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-svgcut-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('cuts an inline SVG shape (rounded rect + Bezier path) with scale, rotation, and translation', () => {
    const diamondSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
      <polygon points="10,0 20,10 10,20 0,10"/>
    </svg>`;
    // Diamond area is 0.5 * 20 * 20 = 200 mm^2; at scale=0.5 it is 50 mm^2.
    sketch('xy', () => rect([0, 0], 60, 40));
    const body = extrude(t);
    cutSvg(body, t, { svg: diamondSvg, x: 10, y: 10, scale: 0.5, rotation: 15 });
    render();
    assertValidScene(undefined, 1);

    assertClose(singleSolidProps().volumeMm3, (60 * 40 - 50) * t, 2);
  });

  it('cuts an external .svg file passed as shorthand string or options object', () => {
    const svgFile = resolve(tempDir, 'icon.svg');
    writeFileSync(
      svgFile,
      `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="10mm" viewBox="0 0 20 10">
        <rect x="0" y="0" width="20" height="10"/>
      </svg>`,
    );

    sketch('xy', () => rect([0, 0], 80, 50));
    let body = extrude(t);
    // Shorthand path cuts [0..20, 0..10] -> area 200 mm^2
    body = cutSvg(body, t, svgFile);
    // Options object shifted & scaled 1.5x -> 30 x 15 = 450 mm^2
    cutSvg(body, t, { file: svgFile, x: 35, y: 20, scale: 1.5 });
    render();
    assertValidScene(undefined, 1);

    assertClose(singleSolidProps().volumeMm3, (80 * 50 - 200 - 450) * t, 2);
  });

  it('cuts a compound SVG shape with an inner hole while preserving the center island', () => {
    // 20x20 outer square with a 10x10 inner hole -> ring cut area = 400 - 100 = 300 mm^2.
    const ringSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20">
      <path d="M 0 0 H 20 V 20 H 0 Z M 5 5 H 15 V 15 H 5 Z"/>
    </svg>`;

    sketch('xy', () => rect([0, 0], 50, 50));
    const body = extrude(t);
    cutSvg(body, t, { svg: ringSvg, x: 15, y: 15 });
    render();
    assertValidScene();

    const scene = currentScene();
    const eng = currentEngine();
    const totalVolume = renderedSolidIds(scene).reduce(
      (acc, id) => acc + eng.getShapeProperties(scene, id).volumeMm3,
      0,
    );
    assertClose(totalVolume, (50 * 50 - 300) * t, 2);
  });
});
