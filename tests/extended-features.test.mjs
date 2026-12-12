import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  exportFlatSvg,
  exportFlatSvgsByMaterial,
  lasercutBend,
  lasercutoutSquare,
  readPanelOffsets,
  readSvgSubpaths,
} from '../dist/index.js';
import { parseCliArgs } from '../dist/cli.js';
import { assertClose, assertValidScene, render, setupOC, singleSolidProps } from './setup.mjs';

const ROOT = resolve(import.meta.dirname, '..');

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
    // Main rect (40*10) + noJointPoints (20*10) + 2 fingers spanning 40mm (half of 40 * t = 20*t)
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

    // floor(10 / 2) = 5 slots, each 0.5 x (20 - 4) = 8 mm^2 removed inside panel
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

  it('bends a panel around local Y in 3D preview via lasercutBend', () => {
    const t = 3;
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
    // Bent end turns +X toward +Z (since angle < 0), so maxZ > t and maxX < 60
    assert.ok(props.boundingBox.max.z > 15, `Expected bent maxZ > 15, got ${props.boundingBox.max.z}`);
    assert.ok(props.boundingBox.max.x < 58, `Expected bent maxX < 58, got ${props.boundingBox.max.x}`);
  });
});

describe('multi-material export, interference check, unbent export & readSvgSubpaths', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-ext-'));
    symlinkSync(resolve(ROOT, 'node_modules'), resolve(tempDir, 'node_modules'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses interference check CLI flags', () => {
    const parsed = parseCliArgs([
      '-e', 'model.assembly.js',
      '--pack',
      '--interference-tolerance', '0.05',
      '--no-interference-check',
    ]);
    assert.equal(parsed.pack, true);
    assert.equal(parsed.interferenceTolerance, 0.05);
    assert.equal(parsed.checkInterference, false);
  });

  it('treats overlapping assembly panels as a fatal error and respects configurable tolerance', async () => {
    const asmPath = resolve(tempDir, 'clashing.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const panelA = part('Panel A', () => {
  lasercutoutSquare({ thickness: 3, material: 'thin', x: 20, y: 10 });
});

export const panelB = part('Panel B', () => {
  lasercutoutSquare({ thickness: 3, material: 'thick', x: 20, y: 10 });
});

export const main = assembly('Main', () => {
  insert(panelA).name('Panel A').grounded();
  // Overlap by 0.5 mm in X -> 0.5 * 10 * 3 = 15 mm³
  insert(panelB).translate(19.5, 0, 0).name('Panel B').grounded();
});
`,
    );

    // Fails by default (tolerance 0.01 mm³)
    await assert.rejects(
      exportFlatSvg({
        workspace: resolve(ROOT, 'examples'),
        entry: asmPath,
      }),
      /overlapping geometry[\s\S]*Panel A <-> Panel B/i,
    );

    // Fails in multi-material export as well (cross-material clash detected)
    await assert.rejects(
      exportFlatSvgsByMaterial({
        workspace: resolve(ROOT, 'examples'),
        entry: asmPath,
      }),
      /overlapping geometry[\s\S]*Panel A <-> Panel B/i,
    );

    // Passes when tolerance exceeds the 15 mm³ overlap
    const relaxed = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      interferenceTolerance: 20,
    });
    assert.equal(relaxed.panels.length, 2);

    // Passes when interference checking is disabled
    const skipped = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      checkInterference: false,
    });
    assert.equal(skipped.panels.length, 2);

    // Rejects negative tolerance
    await assert.rejects(
      exportFlatSvg({
        workspace: resolve(ROOT, 'examples'),
        entry: asmPath,
        interferenceTolerance: -0.1,
      }),
      /interferenceTolerance/i,
    );
  });

  it('checks lasercutBend panels in their bent 3D shape so unbent flat strips do not false-positive', async () => {
    const asmPath = resolve(tempDir, 'bent-clear.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, part } from 'fluidcad/core';
import { lasercutBend, lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const bentStrip = part('Bent Strip', () => {
  const t = 3;
  const body = lasercutoutSquare({
    thickness: t,
    x: 60,
    y: 20,
    livingHinges: [{ x: 25, y: 0, width: 9, height: 20, pitch: 1.5, bridge: 4, slotWidth: 0.4 }],
  });
  // Negative angle bends +X upward toward +Z, clearing the block at x=50..65, z=0..3
  lasercutBend(body, { thickness: t, x: 25, width: 9, angle: -90, steps: 8 });
});

export const blocker = part('Blocker', () => {
  lasercutoutSquare({ thickness: 3, x: 15, y: 20 });
});

export const main = assembly('Main', () => {
  insert(bentStrip).name('Bent Strip').grounded();
  // Occupies where the unbent flat strip would have been, but clear of the 90°-bent strip
  insert(blocker).translate(50, 0, 0).name('Blocker').grounded();
});
`,
    );

    const res = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      pack: true,
    });
    assert.equal(res.panels.length, 2);
  });

  it('splits sheets by material, unbends lasercutBend, and extracts subpaths', async () => {
    const asmPath = resolve(tempDir, 'multi-sheet.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, part } from 'fluidcad/core';
import { lasercutBend, lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const thinStrip = part('Thin Strip', () => {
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

export const thickPlate = part('Thick Plate', () => {
  lasercutoutSquare({
    thickness: 9.02,
    material: 'thick',
    x: 40,
    y: 25,
    circlesRemove: [{ radius: 4, x: 20, y: 12.5 }],
  });
});

export const main = assembly('Main', () => {
  insert(thinStrip).grounded();
  insert(thickPlate).translate(0, 40, 0).grounded();
});
`,
    );

    const { sheets } = await exportFlatSvgsByMaterial({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      pack: true,
      margin: 0,
    });
    assert.deepEqual(Object.keys(sheets).sort(), ['thick', 'thin']);
    assert.equal(sheets.thin.panels.length, 1);
    // Unbent developed length must match 70 mm (not bent length)
    assertClose(Math.max(sheets.thin.panels[0].width, sheets.thin.panels[0].height), 70, 0.05);
    assert.equal(readSvgSubpaths(sheets.thin.svg).length, 1);

    assert.equal(sheets.thick.panels.length, 1);
    // Outer rectangle + circular hole -> 2 closed subpaths
    assert.equal(readSvgSubpaths(sheets.thick.svg).length, 2);
  });

  it('splits sheets by material even when two materials share the same thickness', async () => {
    const asmPath = resolve(tempDir, 'materials.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const ply = part('Ply', () => {
  lasercutoutSquare({ thickness: 3, material: 'plywood', x: 50, y: 20 });
});

export const felt = part('Felt', () => {
  lasercutoutSquare({ thickness: 3, material: 'felt', x: 30, y: 15 });
});

export const main = assembly('Main', () => {
  insert(ply).grounded();
  insert(felt).translate(0, 30, 0).grounded();
});
`,
    );

    const { sheets } = await exportFlatSvgsByMaterial({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      margin: 0,
    });
    assert.deepEqual(Object.keys(sheets).sort(), ['felt', 'plywood']);
    assert.equal(sheets.felt.panels.length, 1);
    assertClose(sheets.felt.panels[0].width, 30, 0.05);
    assertClose(sheets.felt.panels[0].height, 15, 0.05);
    assert.equal(sheets.plywood.panels.length, 1);
    assertClose(sheets.plywood.panels[0].width, 50, 0.05);
  });

  it('exports multiple materials in a single render via exportFlatSvgsByMaterial and CLI {material} template', async () => {
    const asmPath = resolve(tempDir, 'split-materials.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, part } from 'fluidcad/core';
import { lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const thinA = part('Thin A', () => {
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

export const thinB = part('Thin B', () => {
  lasercutoutSquare({ thickness: 3, material: 'thin', x: 30, y: 15 });
});

export const thickA = part('Thick A', () => {
  lasercutoutSquare({ thickness: 9, material: 'thick', x: 40, y: 25 });
});

export const main = assembly('Main', () => {
  insert(thinA).grounded();
  insert(thinB).translate(0, 30, 0).grounded();
  insert(thickA).translate(60, 0, 0).grounded();
});
`,
    );

    const multi = await exportFlatSvgsByMaterial({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      pack: true,
      margin: 0,
    });
    assert.deepEqual(Object.keys(multi.sheets).sort(), ['thick', 'thin']);
    assert.equal(multi.sheets.thin.panels.length, 2);
    assert.equal(multi.sheets.thick.panels.length, 1);
    assert.ok(readPanelOffsets(multi.sheets.thin.svg)?.thin_a);
    // Thin sheet has 2 outer rectangles + 1 circular hole = 3 closed contours
    assert.equal(readSvgSubpaths(multi.sheets.thin.svg).length, 3);

    // Also test CLI with {material} output template
    const outTemplate = resolve(tempDir, 'cli_{material}.svg');
    execFileSync(
      process.execPath,
      [
        resolve(ROOT, 'dist', 'cli.js'),
        '-w', resolve(ROOT, 'examples'),
        '-e', asmPath,
        '--pack',
        '-o', outTemplate,
      ],
      { encoding: 'utf8' },
    );
    assert.ok(existsSync(resolve(tempDir, 'cli_thin.svg')));
    assert.ok(existsSync(resolve(tempDir, 'cli_thick.svg')));
    const thinCliSvg = readFileSync(resolve(tempDir, 'cli_thin.svg'), 'utf8');
    assert.ok(readPanelOffsets(thinCliSvg)?.thin_a);
    assert.equal(readSvgSubpaths(thinCliSvg).length, 3);
  });
});
