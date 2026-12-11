import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createParamRegistry, init } from 'fluidcad';
import { insert } from 'fluidcad/core';
import {
  exportFlatSvg,
  lasercutout,
  lasercutoutBox,
  lasercutoutSquare,
  resolveEntry,
} from '../dist/index.js';

const ROOT = resolve(import.meta.dirname, '..');

let engine;

function getSingleRenderedSolidProps(scene) {
  const solids = [];
  for (const obj of scene.getAllSceneObjects()) {
    if (obj.isContainer()) continue;
    const rendered = scene.getRenderedObject(obj);
    if (!rendered || !rendered.visible) continue;
    for (const s of rendered.sceneShapes) {
      if (s.shapeType === 'solid' && !s.isMetaShape && !s.isGuide) {
        solids.push(s.shapeId);
      }
    }
  }
  assert.equal(solids.length, 1, `Expected 1 solid, got ${solids.length}`);
  const props = engine.getShapeProperties(scene, solids[0]);
  assert.ok(props, 'Expected shape properties');
  return props;
}

function assertClose(actual, expected, tol = 0.05, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? label + ': ' : ''}expected ${expected} ± ${tol}, got ${actual}`,
  );
}

before(async () => {
  engine = await init({ unit: 'mm' });
});

describe('lasercutout & lasercutoutSquare', () => {
  it('builds a simple rectangular panel with exact dimensions and volume', () => {
    const scene = engine.startScene();
    try {
      createParamRegistry();
      lasercutoutSquare({ thickness: 3, x: 50, y: 100 });
      engine.renderScene(scene);

      const val = engine.validate(scene);
      assert.equal(val.kind, 'report');
      assert.equal(val.report.ok, true);

      const props = getSingleRenderedSolidProps(scene);
      assertClose(props.boundingBox.min.x, 0);
      assertClose(props.boundingBox.max.x, 50);
      assertClose(props.boundingBox.min.y, 0);
      assertClose(props.boundingBox.max.y, 100);
      assertClose(props.boundingBox.min.z, 0);
      assertClose(props.boundingBox.max.z, 3);
      assertClose(props.volumeMm3, 50 * 100 * 3, 1);
    } finally {
      engine.disposeScene(scene);
    }
  });

  it('builds a custom L-shaped polygon from closed or unclosed points', () => {
    const scene = engine.startScene();
    try {
      createParamRegistry();
      // 50x100 missing top-left 25x50 quadrant => area = 3750
      lasercutout({
        thickness: 4,
        points: [
          [0, 0],
          [50, 0],
          [50, 100],
          [25, 100],
          [25, 50],
          [0, 50],
          [0, 0],
        ],
      });
      engine.renderScene(scene);

      const val = engine.validate(scene);
      assert.equal(val.kind, 'report');
      assert.equal(val.report.ok, true);

      const props = getSingleRenderedSolidProps(scene);
      assertClose(props.volumeMm3, 3750 * 4, 2);
    } finally {
      engine.disposeScene(scene);
    }
  });

  it('adds simpleTabs on all four directions and subtracts simpleTabHoles', () => {
    const t = 3;
    const scene = engine.startScene();
    try {
      createParamRegistry();
      lasercutoutSquare({
        thickness: t,
        x: 40,
        y: 30,
        simpleTabs: [
          { direction: 'up', x: 20, y: 30 },
          { direction: 'down', x: 20, y: 0 },
          { direction: 'left', x: 0, y: 15 },
          { direction: 'right', x: 40, y: 15, dimensions: [6, 4, t] },
        ],
        simpleTabHoles: [
          { direction: 'mid', x: 10, y: 10 },
          { direction: 'up', x: 30, y: 0 },
        ],
      });
      engine.renderScene(scene);

      const val = engine.validate(scene);
      assert.equal(val.kind, 'report');
      assert.equal(val.report.ok, true);

      const props = getSingleRenderedSolidProps(scene);
      assertClose(props.boundingBox.min.x, -t, 0.05, 'minX');
      assertClose(props.boundingBox.max.x, 40 + 4, 0.05, 'maxX');
      assertClose(props.boundingBox.min.y, -t, 0.05, 'minY');
      assertClose(props.boundingBox.max.y, 30 + t, 0.05, 'maxY');

      const expectedArea = 40 * 30 + 3 * (t * t) + 6 * 4 - 2 * (t * t);
      assertClose(props.volumeMm3, expectedArea * t, 2, 'volume');
    } finally {
      engine.disposeScene(scene);
    }
  });

  it('builds fingerJoints on all four edges with exact area and bounds', () => {
    const t = 3;
    const scene = engine.startScene();
    try {
      createParamRegistry();
      lasercutoutSquare({
        thickness: t,
        x: 60,
        y: 40,
        fingerJoints: [
          { direction: 'up', startWithTab: true, fingers: 3 },
          { direction: 'down', startWithTab: false, fingers: 3 },
          { direction: 'left', startWithTab: true, fingers: 2 },
          { direction: 'right', startWithTab: false, fingers: 2 },
        ],
      });
      engine.renderScene(scene);

      const val = engine.validate(scene);
      assert.equal(val.kind, 'report');
      assert.equal(val.report.ok, true);

      const props = getSingleRenderedSolidProps(scene);
      assertClose(props.boundingBox.min.x, -t, 0.05, 'minX');
      assertClose(props.boundingBox.max.x, 60 + t, 0.05, 'maxX');
      assertClose(props.boundingBox.min.y, -t, 0.05, 'minY');
      assertClose(props.boundingBox.max.y, 40 + t, 0.05, 'maxY');

      // Half of each edge protrudes by t: (60/2)*t * 2 + (40/2)*t * 2 = 100 * t
      const expectedArea = 60 * 40 + 100 * t;
      assertClose(props.volumeMm3, expectedArea * t, 2, 'volume');
    } finally {
      engine.disposeScene(scene);
    }
  });

  it('supports circlesAdd, circlesRemove, slits, and cutouts (including rotated)', () => {
    const t = 3;
    const scene = engine.startScene();
    try {
      createParamRegistry();
      lasercutoutSquare({
        thickness: t,
        x: 80,
        y: 60,
        circlesAdd: [{ radius: 6, x: 80, y: 30 }], // half outside => +0.5 * pi * 36
        circlesRemove: [{ radius: 5, x: 20, y: 30 }], // -pi * 25
        slits: [{ direction: 'down', x: 40, y: 0, length: 12 }], // -3 * 12
        cutouts: [
          { x: 50, y: 40, width: 10, height: 8 }, // -80
          { x: 50, y: 15, width: 10, height: 6, rotation: 30 }, // -60
        ],
      });
      engine.renderScene(scene);

      const val = engine.validate(scene);
      assert.equal(val.kind, 'report');
      assert.equal(val.report.ok, true);

      const props = getSingleRenderedSolidProps(scene);
      assertClose(props.boundingBox.max.x, 86, 0.05, 'circleAdd maxX');

      const expectedArea =
        80 * 60 + 0.5 * Math.PI * 36 - Math.PI * 25 - t * 12 - 80 - 60;
      assertClose(props.volumeMm3, expectedArea * t, 3, 'volume');
    } finally {
      engine.disposeScene(scene);
    }
  });

  it('validates invalid parameters', () => {
    assert.throws(() => lasercutoutSquare({ thickness: 0, x: 10, y: 10 }), /thickness/i);
    assert.throws(() => lasercutoutSquare({ thickness: 3, x: -5, y: 10 }), /dimensions/i);
    assert.throws(() => lasercutout({ thickness: 3, points: [[0, 0], [10, 0]] }), /at least 3/i);
  });
});

describe('lasercutoutBox', () => {
  for (const sides of [3, 4, 5, 6]) {
    it(`builds a valid, clash-free ${sides}-sided box with exact outer dimensions`, () => {
      const t = 3;
      const x = 60;
      const y = 50;
      const z = 40;

      const scene = engine.startAssemblyScene();
      try {
        createParamRegistry();
        const box = lasercutoutBox({
          name: `Box ${sides}`,
          thickness: t,
          x,
          y,
          z,
          sides,
          numFingers: 3,
          sideOptions: {
            top: { circlesRemove: [{ radius: 5, x: 20, y: 20 }] },
          },
        });
        insert(box).grounded();
        engine.renderScene(scene);

        const val = engine.validate(scene);
        assert.equal(val.kind, 'report');
        assert.equal(val.report.ok, true, `Validation findings: ${JSON.stringify(val.report.findings)}`);
        assert.equal(val.report.checked, sides);

        const bounds = engine.getRenderedBounds(scene);
        assert.ok(bounds, 'Expected rendered bounds');
        assertClose(bounds.max[0] - bounds.min[0], x, 0.1, `sides=${sides} width X`);
        assertClose(bounds.max[1] - bounds.min[1], y, 0.1, `sides=${sides} depth Y`);
        assertClose(bounds.max[2] - bounds.min[2], z, 0.1, `sides=${sides} height Z`);

        const interference = engine.interfere(scene);
        assert.equal(interference.kind, 'report');
        assert.equal(
          interference.report.clashes.length,
          0,
          `Expected 0 clashes for ${sides}-sided box, got: ${JSON.stringify(interference.report.clashes)}`,
        );
      } finally {
        engine.disposeScene(scene);
      }
    });
  }
});

describe('exportFlatSvg & CLI', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-test-'));
    symlinkSync(resolve(ROOT, 'node_modules'), resolve(tempDir, 'node_modules'));
  });

  after(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves entry explicitly or auto-detects the sole model file in a workspace', () => {
    const examplesDir = resolve(ROOT, 'examples');
    assert.equal(
      resolveEntry(examplesDir, 'stand.assembly.js'),
      resolve(examplesDir, 'stand.assembly.js'),
    );
    // examples/ has 2 model files, so omitting entry prompts to pass --entry
    assert.throws(() => resolveEntry(examplesDir), /Multiple model files found/);

    const soloWorkspace = resolve(tempDir, 'solo-ws');
    execFileSync('mkdir', ['-p', soloWorkspace]);
    writeFileSync(resolve(soloWorkspace, 'only.part.js'), '');
    assert.equal(resolveEntry(soloWorkspace), resolve(soloWorkspace, 'only.part.js'));
  });

  it('exports the example assembly (panels + 6-sided box) as a flat 1:1 SVG', async () => {
    const result = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: 'stand.assembly.js',
      spacing: 5,
    });

    // 3 standalone panels (Support Left, Support Right, Strut) + 6 box sides = 9 panels
    assert.equal(result.panels.length, 9);
    assert.ok(result.svg.includes('<svg '));
    assert.ok(result.svg.includes('<circle '));

    // Verify panels are stacked along Y without overlapping
    for (let i = 1; i < result.panels.length; i++) {
      const prev = result.panels[i - 1];
      const curr = result.panels[i];
      assert.ok(
        curr.y >= prev.y + prev.height + 4.9,
        `Panel ${curr.name} overlapped previous panel ${prev.name}`,
      );
    }
  });

  it('exports a multi-part .part.js file with all parts laid out flat', async () => {
    const result = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: 'panels.part.js',
      spacing: 6,
    });

    assert.equal(result.panels.length, 2);
    assert.ok(result.svg.includes('<svg '));
    assert.ok(result.panels[1].y >= result.panels[0].y + result.panels[0].height + 5.9);
  });

  it('exports a single-part .part.js file', async () => {
    const singlePartPath = resolve(tempDir, 'single.part.js');
    writeFileSync(
      singlePartPath,
      `
import { part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const plate = part('Plate', () => {
  lasercutoutSquare({
    thickness: 3,
    x: 40,
    y: 25,
    circlesRemove: [{ radius: 4, x: 20, y: 12.5 }],
  });
});
`,
    );

    const result = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: singlePartPath,
    });

    assert.equal(result.panels.length, 1);
    assertClose(result.panels[0].width, 40);
    assertClose(result.panels[0].height, 25);
    assert.ok(result.svg.includes('<circle '));
  });

  it('exports an assembly file that only exports an Assembly definition', async () => {
    const exportedBoxPath = resolve(tempDir, 'exported-box.assembly.js');
    writeFileSync(
      exportedBoxPath,
      `
import { lasercutoutBox } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const myBox = lasercutoutBox({
  thickness: 3,
  x: 40,
  y: 30,
  z: 20,
  sides: 4,
});
`,
    );

    const result = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: exportedBoxPath,
    });

    assert.equal(result.panels.length, 4);
    assert.ok(result.svg.includes('<svg '));
  });

  it('runs the CLI binary with FluidCAD-style -w/-e/-o flags and writes a valid SVG file', () => {
    const outSvg = resolve(tempDir, 'cli-output.svg');
    execFileSync(
      process.execPath,
      [
        resolve(ROOT, 'dist', 'cli.js'),
        '-w',
        resolve(ROOT, 'examples'),
        '-e',
        'stand.assembly.js',
        '-o',
        outSvg,
        '--spacing',
        '4',
        '--stroke-width',
        '0.1',
        '--margin',
        '2',
      ],
      { encoding: 'utf8' },
    );

    const svg = readFileSync(outSvg, 'utf8');
    assert.ok(svg.includes('<svg '));
    assert.ok(svg.includes('stroke-width="0.1"'));
  });
});
