import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  exportFlatSvg,
  lasercutBend,
  lasercutoutSquare,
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

describe('thickness filtering, param overrides, unbent export & readSvgSubpaths', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-ext-'));
    symlinkSync(resolve(ROOT, 'node_modules'), resolve(tempDir, 'node_modules'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses -t/--thickness and repeatable -D/--param CLI flags', () => {
    const parsed = parseCliArgs([
      '-e', 'model.assembly.js',
      '--pack',
      '-t', '3.2',
      '-D', 'inner_length=644',
      '-D', 'show_back=false',
      '--param', 'label=test',
    ]);
    assert.equal(parsed.thickness, 3.2);
    assert.deepEqual(parsed.params, { inner_length: 644, show_back: false, label: 'test' });
  });

  it('exports only matching thickness, applies param overrides, and unbends lasercutBend', async () => {
    const asmPath = resolve(tempDir, 'multi-sheet.assembly.js');
    writeFileSync(
      asmPath,
      `
import { assembly, insert, param, part } from 'fluidcad/core';
import { lasercutBend, lasercutoutSquare } from ${JSON.stringify(resolve(ROOT, 'dist', 'index.js'))};

export const thinStrip = part('Thin Strip', () => {
  const len = param('strip_len', 50);
  const thin = param('thin_th', 3.2);
  const body = lasercutoutSquare({
    thickness: thin,
    x: len,
    y: 16,
    livingHinges: [{ x: 20, y: 0, width: 9, height: 16, pitch: 1.5, bridge: 3, slotWidth: 0.4 }],
  });
  lasercutBend(body, { thickness: thin, x: 20, width: 9, angle: -45, steps: 6 });
});

export const thickPlate = part('Thick Plate', () => {
  const thick = param('thick_th', 9.02);
  lasercutoutSquare({
    thickness: thick,
    x: 40,
    y: 25,
    circlesRemove: [{ radius: 4, x: 20, y: 12.5 }],
  });
});

export const main = assembly('Main', () => {
  const len = param('strip_len', 50);
  const thin = param('thin_th', 3.2);
  const thick = param('thick_th', 9.02);
  insert(thinStrip, { strip_len: len, thin_th: thin }).grounded();
  insert(thickPlate, { thick_th: thick }).translate(0, 40, 0).grounded();
});
`,
    );

    const thinExport = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      pack: true,
      thickness: 3.2,
      params: { strip_len: 70 },
      margin: 0,
    });
    assert.equal(thinExport.panels.length, 1);
    // Unbent developed length must match overridden strip_len=70 (not bent length)
    assertClose(Math.max(thinExport.panels[0].width, thinExport.panels[0].height), 70, 0.05);
    const thinSubpaths = readSvgSubpaths(thinExport.svg);
    assert.equal(thinSubpaths.length, 1);

    const thickExport = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: asmPath,
      pack: true,
      thickness: 9.02,
      margin: 0,
    });
    assert.equal(thickExport.panels.length, 1);
    // Outer rectangle + circular hole -> 2 closed subpaths
    const thickSubpaths = readSvgSubpaths(thickExport.svg);
    assert.equal(thickSubpaths.length, 2);
  });
});
