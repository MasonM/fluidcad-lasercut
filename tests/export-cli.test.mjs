import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { modelName, parseCliArgs, parseLength } from '../dist/cli.js';
import { exportFlatSvg, resolveEntry } from '../dist/index.js';
import { assertClose } from './setup.mjs';

const ROOT = resolve(import.meta.dirname, '..');

describe('CLI parsing (pure)', () => {
  describe('parseLength', () => {
    it('parses valid positive and zero numbers and trims whitespace', () => {
      assert.equal(parseLength(undefined, '--spacing', true), undefined);
      assert.equal(parseLength('0', '--spacing', true), 0);
      assert.equal(parseLength(' 2.5 ', '--margin', true), 2.5);
      assert.equal(parseLength('0.1', '--stroke-width', false), 0.1);
    });

    it('rejects non-numeric, empty, negative, or non-finite values', () => {
      for (const bad of ['0', '-1', 'thin', '', '  ', 'NaN', 'Infinity']) {
        assert.throws(
          () => parseLength(bad, '--stroke-width', false),
          /Invalid --stroke-width ".*"\. Expected a number of millimetres greater than 0\./,
        );
      }
      for (const bad of ['-0.1', 'wide', '', '  ', 'NaN', 'Infinity']) {
        assert.throws(
          () => parseLength(bad, '--margin', true),
          /Invalid --margin ".*"\. Expected a number of millimetres, 0 or more\./,
        );
      }
    });
  });

  describe('modelName', () => {
    it('strips FluidCAD model suffixes and falls back to "model"', () => {
      assert.equal(modelName('/proj/stand.assembly.js'), 'stand');
      assert.equal(modelName('/proj/panels.part.js'), 'panels');
      assert.equal(modelName('/proj/legacy.fluid.js'), 'legacy');
      assert.equal(modelName('/proj/custom.js'), 'custom');
    });
  });

  describe('parseCliArgs', () => {
    it('parses FluidCAD-style short and long flags', () => {
      assert.deepEqual(
        parseCliArgs([
          '-w',
          './examples',
          '-e',
          'stand.assembly.js',
          '-o',
          'out.svg',
          '--spacing',
          '3.5',
          '--stroke-width',
          '0.1',
          '--margin',
          '0',
        ]),
        {
          help: false,
          workspace: './examples',
          entry: 'stand.assembly.js',
          out: 'out.svg',
          pack: false,
          spacing: 3.5,
          strokeWidth: 0.1,
          margin: 0,
        },
      );
    });

    it('returns help=true for -h / --help without validating other options', () => {
      assert.deepEqual(parseCliArgs(['--help']), { help: true });
      assert.deepEqual(parseCliArgs(['-h']), { help: true });
    });

    it('parses -p / --pack and enforces minimum pack spacing of 1 mm', () => {
      assert.equal(parseCliArgs(['-p']).pack, true);
      assert.equal(parseCliArgs(['--pack', '--spacing', '1']).spacing, 1);
      assert.throws(
        () => parseCliArgs(['--pack', '--spacing', '0.5']),
        /Pack spacing must be at least 1 mm/,
      );
      assert.throws(
        () => parseCliArgs(['-p', '--spacing', '0']),
        /Pack spacing must be at least 1 mm/,
      );
    });

    it('defaults all optional flags to undefined (and pack to false) when omitted', () => {
      assert.deepEqual(parseCliArgs([]), {
        help: false,
        workspace: undefined,
        entry: undefined,
        out: undefined,
        pack: false,
        spacing: undefined,
        strokeWidth: undefined,
        margin: undefined,
      });
    });

    it('rejects unexpected positional arguments', () => {
      assert.throws(() => parseCliArgs(['stand.assembly.js']), /Unexpected positional argument/);
    });
  });
});

describe('resolveEntry', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-entry-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves an explicit relative or absolute entry path', () => {
    const examplesDir = resolve(ROOT, 'examples');
    const expected = resolve(examplesDir, 'stand.assembly.js');
    assert.equal(resolveEntry(examplesDir, 'stand.assembly.js'), expected);
    assert.equal(resolveEntry(examplesDir, expected), expected);
  });

  it('throws when an explicit entry file does not exist', () => {
    assert.throws(() => resolveEntry(tempDir, 'missing.part.js'), /Entry file not found/);
  });

  it('auto-detects the sole .part.js, .assembly.js, or .fluid.js file', () => {
    for (const fileName of ['one.part.js', 'two.assembly.js', 'three.fluid.js']) {
      const ws = resolve(tempDir, fileName.replace(/\./g, '_'));
      mkdirSync(ws, { recursive: true });
      writeFileSync(resolve(ws, fileName), '');
      writeFileSync(resolve(ws, 'init.js'), '');
      writeFileSync(resolve(ws, 'shared.params.js'), '');
      assert.equal(resolveEntry(ws), resolve(ws, fileName));
    }
  });

  it('throws when zero or multiple model files exist and no --entry is given', () => {
    const emptyWs = resolve(tempDir, 'empty');
    mkdirSync(emptyWs, { recursive: true });
    assert.throws(() => resolveEntry(emptyWs), /No \.part\.js, \.assembly\.js or \.fluid\.js/);

    assert.throws(() => resolveEntry(resolve(ROOT, 'examples')), /Multiple model files found/);
  });
});

describe('exportFlatSvg & CLI integration', () => {
  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-export-'));
    symlinkSync(resolve(ROOT, 'node_modules'), resolve(tempDir, 'node_modules'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('exports the example assembly (panels + 6-sided box) as a non-overlapping 1:1 SVG', async () => {
    const result = await exportFlatSvg({
      workspace: resolve(ROOT, 'examples'),
      entry: 'stand.assembly.js',
      spacing: 5,
      strokeWidth: 0.2,
      margin: 3,
    });

    // 3 standalone panels + 6 box sides = 9 panels
    assert.equal(result.panels.length, 9);
    assert.ok(result.svg.includes('<svg '));
    assert.ok(result.svg.includes('<circle '));
    assert.ok(result.svg.includes('stroke-width="0.2"'));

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

  it('exports all README example models cleanly', async () => {
    const cases = [
      { entry: 'basic-shapes.part.js', expectedPanels: 2 },
      { entry: 'simple-tabs.assembly.js', expectedPanels: 4 },
      { entry: 'finger-joints.assembly.js', expectedPanels: 4 },
      { entry: 'boxes.assembly.js', expectedPanels: 18 },
      { entry: 'features.assembly.js', expectedPanels: 3 },
      { entry: 'svg-cutouts.part.js', expectedPanels: 1 },
      { entry: 'box-features.assembly.js', expectedPanels: 6, expectedOffsetKey: 'enclosure_lid' },
      { entry: 'packing.assembly.js', expectedPanels: 5, pack: true, expectedOffsetKey: 'faceplate' },
    ];

    for (const c of cases) {
      const result = await exportFlatSvg({
        workspace: resolve(ROOT, 'examples'),
        entry: c.entry,
        pack: c.pack ?? false,
      });
      assert.equal(result.panels.length, c.expectedPanels, `${c.entry} panel count`);
      assert.ok(result.svg.includes('<svg '), `${c.entry} valid SVG`);
      if (c.expectedOffsetKey) {
        assert.ok(result.offsets?.[c.expectedOffsetKey], `${c.entry} offset metadata`);
      }
    }
  });

  it('exports a single-part .part.js file with exact panel bounds', async () => {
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

  it('rejects negative spacing and workspaces missing init.js', async () => {
    await assert.rejects(
      exportFlatSvg({
        workspace: resolve(ROOT, 'examples'),
        entry: 'stand.assembly.js',
        spacing: -1,
      }),
      /spacing/i,
    );

    const noInitWs = resolve(tempDir, 'no-init');
    mkdirSync(noInitWs, { recursive: true });
    writeFileSync(resolve(noInitWs, 'only.part.js'), 'export const x = 1;');
    await assert.rejects(
      exportFlatSvg({ workspace: noInitWs }),
      /no init\.js/i,
    );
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
