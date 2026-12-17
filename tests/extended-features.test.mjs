import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { extrude, insert, line, part, select, sketch } from 'fluidcad/core';
import { face } from 'fluidcad/filters';
import { rect } from 'fluidcad/shapes';
import { bend, rebend, sheetMetal, tab, unbend } from 'fluidcad/sheet-metal';
import {
  addTabs,
  cutCircles,
  cutMetadata,
  extrudePolygon,
  livingHinge,
  processFlatManifestByMaterial,
  readPanelOffsets,
  readSvgSubpaths,
} from '../dist/index.js';
import {
  assertClose,
  assertValidScene,
  currentScene,
  exportCurrentFlatManifest,
  render,
  setupOC,
  singleSolidProps,
  writeFlatManifestToDir,
} from './setup.mjs';

const ROOT = resolve(import.meta.dirname, '..');

describe('livingHinge & sheet-metal integration (OCCT)', () => {
  setupOC();

  it('cuts alternating livingHinge slots on a plain slab', () => {
    const t = 3;
    sketch('xy', () => rect([0, 0], 60, 20));
    const body = extrude(t);
    livingHinge(body.endFaces(), { x: 20, width: 10, pitch: 2, bridge: 4, slotWidth: 0.5 });
    render();
    assertValidScene(undefined, 1);

    const expectedArea = 60 * 20 - 5 * 0.5 * 16;
    assertClose(singleSolidProps().volumeMm3, expectedArea * t, 2);
  });

  it('reports invalid livingHinge pitch on the feature row', () => {
    const t = 3;
    sketch('xy', () => rect([0, 0], 60, 20));
    const body = extrude(t);
    const bad = livingHinge(body.endFaces(), {
      x: 20,
      width: 10,
      pitch: 0.4,
      bridge: 4,
      slotWidth: 0.5,
    });
    const scene = currentScene();
    scene.materializeLeftoverDefinitions?.();
    assert.ok(bad);
  });

  it('works with native sheet-metal bend/unbend/rebend + addTabs and unfolds automatically via --flat', () => {
    const t = 3.1;
    const width = 22;
    const angle = 90;
    const insideRadius = width / ((angle * Math.PI) / 180) - 0.5 * t;

    part('Bent Living Hinge Strip', () => {
      sheetMetal(t).radius(insideRadius).kFactor(0.5);
      let body = extrudePolygon([
        [0, 0],
        [86, 0],
        [86, 36],
        [0, 36],
      ]);
      body = addTabs(body, t, [
        { direction: 'up', x: 15, y: 36 },
        { direction: 'down', x: 71, y: 0 },
      ]);
      const marks = sketch(select(face().planar().facing('z')), () => {
        const fold = line([32 + width / 2, 0], [32 + width / 2, 36]);
        return { fold };
      });
      const fold = bend(marks.geometries.fold).angle(angle);
      const flat = unbend(fold);
      livingHinge(select(face().planar().facing('z')), {
        x: 32,
        width,
        pitch: 2,
        bridge: 4.5,
        slotWidth: 0.5,
      });
      rebend(flat);
    });

    // Unfolds natively as sheet metal (slabs: false)!
    const exported = exportCurrentFlatManifest('bent-hinge', { slabs: false });
    assertValidScene(undefined, 1);

    const props = singleSolidProps();
    assert.ok(props.boundingBox.max.z > 20, `Expected bent maxZ > 20, got ${props.boundingBox.max.z}`);
    assert.equal(exported.manifest.parts.length, 1);
    const dims = [exported.manifest.parts[0].size.width, exported.manifest.parts[0].size.height].sort(
      (a, b) => a - b,
    );
    assertClose(dims[0], 36 + 2 * t, 0.1);
    assertClose(dims[1], 86, 0.1);
  });
});

describe('multi-material post-processing & readSvgSubpaths', () => {
  setupOC({ assembly: true });

  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-ext-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('splits sheets by native part.material() and dynamic cutMetadata({ material })', () => {
    const thinStrip = part('Thin Strip', () => {
      const thin = 3.2;
      sketch('xy', () => rect([0, 0], 70, 16));
      const body = extrude(thin);
      livingHinge(body.endFaces(), { x: 20, width: 9, pitch: 1.5, bridge: 3, slotWidth: 0.4 });
    }).material('thin');

    const thickPlate = part('Thick Plate', () => {
      cutMetadata({ material: 'thick' });
      sketch('xy', () => rect([0, 0], 40, 25));
      const body = extrude(9.02);
      cutCircles(body, 9.02, [{ radius: 4, x: 20, y: 12.5 }]);
    });

    insert(thinStrip).grounded();
    insert(thickPlate).translate(0, 40, 0).grounded();

    const exported = exportCurrentFlatManifest('multi-sheet');
    const { sheets } = processFlatManifestByMaterial(exported.manifest, exported.partSvgs, {
      pack: true,
      margin: 0,
    });
    assert.deepEqual(Object.keys(sheets).sort(), ['thick', 'thin']);
    assert.equal(sheets.thin.panels.length, 1);
    assertClose(Math.max(sheets.thin.panels[0].width, sheets.thin.panels[0].height), 70, 0.05);
    assert.equal(readSvgSubpaths(sheets.thin.svg).length, 1);

    assert.equal(sheets.thick.panels.length, 1);
    assert.equal(readSvgSubpaths(sheets.thick.svg).length, 2);
  });

  it('splits multiple materials via processFlatManifestByMaterial and CLI {material} template', () => {
    const thinA = part('Thin A', () => {
      cutMetadata({ partId: 'thin_a', flipForCut: true });
      sketch('xy', () => rect([0, 0], 50, 20));
      const body = extrude(3);
      cutCircles(body, 3, [{ radius: 4, x: 10, y: 10 }]);
    }).material('thin');

    const thinB = part('Thin B', () => {
      sketch('xy', () => rect([0, 0], 30, 15));
      extrude(3);
    }).material('thin');

    const thickA = part('Thick A', () => {
      sketch('xy', () => rect([0, 0], 40, 25));
      extrude(9);
    }).material('thick');

    insert(thinA).grounded();
    insert(thinB).translate(0, 30, 0).grounded();
    insert(thickA).translate(60, 0, 0).grounded();

    const exported = exportCurrentFlatManifest('split-materials');
    const multi = processFlatManifestByMaterial(exported.manifest, exported.partSvgs, {
      pack: true,
      margin: 0,
    });
    assert.deepEqual(Object.keys(multi.sheets).sort(), ['thick', 'thin']);
    assert.equal(multi.sheets.thin.panels.length, 2);
    assert.equal(multi.sheets.thick.panels.length, 1);
    assert.ok(readPanelOffsets(multi.sheets.thin.svg)?.thin_a);
    assert.equal(readSvgSubpaths(multi.sheets.thin.svg).length, 3);

    const manifestPath = writeFlatManifestToDir(tempDir, 'split', exported);
    const outTemplate = resolve(tempDir, 'cli_{material}.svg');
    execFileSync(
      process.execPath,
      [resolve(ROOT, 'dist', 'cli.js'), manifestPath, '--pack', '-o', outTemplate],
      { encoding: 'utf8' },
    );
    assert.ok(existsSync(resolve(tempDir, 'cli_thin.svg')));
    assert.ok(existsSync(resolve(tempDir, 'cli_thick.svg')));
    const thinCliSvg = readFileSync(resolve(tempDir, 'cli_thin.svg'), 'utf8');
    assert.ok(readPanelOffsets(thinCliSvg)?.thin_a);
    assert.equal(readSvgSubpaths(thinCliSvg).length, 3);
  });
});
