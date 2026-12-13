import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { insert, part } from 'fluidcad/core';
import {
  isFlatExport,
  lasercutBend,
  lasercutoutSquare,
  processFlatSvgsByMaterial,
  readPanelOffsets,
  readSvgSubpaths,
  shouldUnbendForFlat,
} from '../dist/index.js';
import {
  assertClose,
  assertValidScene,
  exportCurrentFlatSvg,
  render,
  setupOC,
  singleSolidProps,
} from './setup.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

describe('noJointPoints, livingHinges, and lasercutBend (OCCT)', () => {
  setupOC();

  it('fuses noJointPoints without shifting fingerJoints bounds', () => {
    const t = 3;
    lasercutoutSquare({
      thickness: t,
      x: 40,
      y: 10,
      noJointPoints: [
        [0, 0],
        [-20, 0],
        [-20, 10],
        [0, 10],
      ],
      fingerJoints: [{ direction: 'down', startWithTab: false, fingers: 2 }],
    });
    render();
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assertClose(props.boundingBox.min.x, -20);
    assertClose(props.boundingBox.max.x, 40);
    assertClose(props.boundingBox.min.y, -t);
    assertClose(props.boundingBox.max.y, 10);
    assertClose(props.volumeMm3, (40 * 10 + 20 * 10 + 20 * t) * t, 2);
  });

  it('cuts alternating livingHinge slots and validates parameters', () => {
    const t = 3;
    lasercutoutSquare({
      thickness: t,
      x: 60,
      y: 20,
      livingHinges: [{ x: 20, y: 0, width: 10, height: 20, pitch: 2, bridge: 4, slotWidth: 0.5 }],
    });
    render();
    assertValidScene(undefined, 1);

    const expectedArea = 60 * 20 - 5 * 0.5 * 16;
    assertClose(singleSolidProps().volumeMm3, expectedArea * t, 2);

    assert.throws(
      () =>
        lasercutoutSquare({
          thickness: t,
          x: 60,
          y: 20,
          livingHinges: [{ x: 20, y: 0, width: 10, height: 20, pitch: 0.4, bridge: 4, slotWidth: 0.5 }],
        }),
      /pitch/i,
    );
  });

  it('bends a panel around local Y in 3D preview and unbends when FLUIDCAD_LASERCUT_FLAT=1', () => {
    const t = 3;
    withEnv({ FLUIDCAD_LASERCUT_FLAT: undefined, FLUIDCAD_LASERCUT_UNBEND: undefined }, () => {
      assert.equal(isFlatExport(), false);
      assert.equal(shouldUnbendForFlat(), false);
      const body = lasercutoutSquare({
        thickness: t,
        x: 60,
        y: 20,
        livingHinges: [{ x: 25, y: 0, width: 9, height: 20, pitch: 1.5, bridge: 4, slotWidth: 0.4 }],
      });
      lasercutBend(body, { thickness: t, x: 25, width: 9, angle: -45, steps: 8 });
      render();
      assertValidScene(undefined, 1);

      const props = singleSolidProps();
      assert.ok(props.boundingBox.max.z > 15, `Expected bent maxZ > 15, got ${props.boundingBox.max.z}`);
      assert.ok(props.boundingBox.max.x < 58, `Expected bent maxX < 58, got ${props.boundingBox.max.x}`);
    });

    withEnv({ FLUIDCAD_LASERCUT_FLAT: '1', FLUIDCAD_LASERCUT_UNBEND: '0' }, () => {
      assert.equal(isFlatExport(), true);
      assert.equal(shouldUnbendForFlat(), false);
    });
  });
});

describe('multi-material post-processing, unbent export & readSvgSubpaths', () => {
  setupOC({ assembly: true });

  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-ext-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('splits sheets by material, unbends lasercutBend under FLUIDCAD_LASERCUT_FLAT=1, and extracts subpaths', () => {
    const flatSvg = withEnv({ FLUIDCAD_LASERCUT_FLAT: '1', FLUIDCAD_LASERCUT_UNBEND: undefined }, () => {
      const thinStrip = part('Thin Strip', () => {
        const thin = 3.2;
        const body = lasercutoutSquare({
          thickness: thin,
          material: 'thin',
          x: 70,
          y: 16,
          livingHinges: [{ x: 20, y: 0, width: 9, height: 16, pitch: 1.5, bridge: 3, slotWidth: 0.4 }],
        });
        lasercutBend(body, { thickness: thin, x: 20, width: 9, angle: -45, steps: 6 });
      });

      const thickPlate = part('Thick Plate', () => {
        lasercutoutSquare({
          thickness: 9.02,
          material: 'thick',
          x: 40,
          y: 25,
          circlesRemove: [{ radius: 4, x: 20, y: 12.5 }],
        });
      });

      insert(thinStrip).grounded();
      insert(thickPlate).translate(0, 40, 0).grounded();

      return exportCurrentFlatSvg('multi-sheet');
    });

    const { sheets } = processFlatSvgsByMaterial(flatSvg, { pack: true, margin: 0 });
    assert.deepEqual(Object.keys(sheets).sort(), ['thick', 'thin']);
    assert.equal(sheets.thin.panels.length, 1);
    assertClose(Math.max(sheets.thin.panels[0].width, sheets.thin.panels[0].height), 70, 0.05);
    assert.equal(readSvgSubpaths(sheets.thin.svg).length, 1);

    assert.equal(sheets.thick.panels.length, 1);
    assert.equal(readSvgSubpaths(sheets.thick.svg).length, 2);
  });

  it('splits sheets by material (supporting both lasercutout material and native part.material())', () => {
    const ply = part('Ply', () => {
      lasercutoutSquare({ thickness: 3, material: 'plywood', x: 50, y: 20 });
    });
    const felt = part('Felt', () => {
      lasercutoutSquare({ thickness: 3, x: 30, y: 15 });
    }).material('felt');

    insert(ply).grounded();
    insert(felt).translate(0, 30, 0).grounded();

    const flatSvg = exportCurrentFlatSvg('materials');
    const { sheets } = processFlatSvgsByMaterial(flatSvg, { margin: 0 });
    assert.deepEqual(Object.keys(sheets).sort(), ['felt', 'plywood']);
    assert.equal(sheets.felt.panels.length, 1);
    assertClose(sheets.felt.panels[0].width, 30, 0.05);
    assertClose(sheets.felt.panels[0].height, 15, 0.05);
    assert.equal(sheets.plywood.panels.length, 1);
    assertClose(sheets.plywood.panels[0].width, 50, 0.05);
  });

  it('splits multiple materials via processFlatSvgsByMaterial and CLI {material} template', () => {
    const thinA = part('Thin A', () => {
      lasercutoutSquare({
        thickness: 3,
        material: 'thin',
        partId: 'thin_a',
        flipForCut: true,
        x: 50,
        y: 20,
        circlesRemove: [{ radius: 4, x: 10, y: 10 }],
      });
    });
    const thinB = part('Thin B', () => {
      lasercutoutSquare({ thickness: 3, material: 'thin', x: 30, y: 15 });
    });
    const thickA = part('Thick A', () => {
      lasercutoutSquare({ thickness: 9, material: 'thick', x: 40, y: 25 });
    });

    insert(thinA).grounded();
    insert(thinB).translate(0, 30, 0).grounded();
    insert(thickA).translate(60, 0, 0).grounded();

    const flatSvg = exportCurrentFlatSvg('split-materials');
    const multi = processFlatSvgsByMaterial(flatSvg, { pack: true, margin: 0 });
    assert.deepEqual(Object.keys(multi.sheets).sort(), ['thick', 'thin']);
    assert.equal(multi.sheets.thin.panels.length, 2);
    assert.equal(multi.sheets.thick.panels.length, 1);
    assert.ok(readPanelOffsets(multi.sheets.thin.svg)?.thin_a);
    assert.equal(readSvgSubpaths(multi.sheets.thin.svg).length, 3);

    const flatPath = resolve(tempDir, 'split-flat.svg');
    const outTemplate = resolve(tempDir, 'cli_{material}.svg');
    writeFileSync(flatPath, flatSvg, 'utf8');
    execFileSync(
      process.execPath,
      [resolve(ROOT, 'dist', 'cli.js'), flatPath, '--pack', '-o', outTemplate],
      { encoding: 'utf8' },
    );
    assert.ok(existsSync(resolve(tempDir, 'cli_thin.svg')));
    assert.ok(existsSync(resolve(tempDir, 'cli_thick.svg')));
    const thinCliSvg = readFileSync(resolve(tempDir, 'cli_thin.svg'), 'utf8');
    assert.ok(readPanelOffsets(thinCliSvg)?.thin_a);
    assert.equal(readSvgSubpaths(thinCliSvg).length, 3);
  });
});
