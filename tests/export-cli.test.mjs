import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { insert, part } from 'fluidcad/core';
import { parseCliArgs, parseLength, svgBaseName } from '../dist/cli.js';
import {
  lasercutoutBox,
  lasercutoutSquare,
  processFlatSvg,
  readPanelOffsets,
} from '../dist/index.js';
import { assertClose, exportCurrentFlatSvg, setupOC } from './setup.mjs';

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

  describe('svgBaseName', () => {
    it('strips -flat.svg and .svg suffixes and falls back to "drawing"', () => {
      assert.equal(svgBaseName('/proj/stand-flat.svg'), 'stand');
      assert.equal(svgBaseName('/proj/panels.svg'), 'panels');
      assert.equal(svgBaseName('/proj/monochord_lasercut-flat.svg'), 'monochord_lasercut');
    });
  });

  describe('parseCliArgs', () => {
    it('parses positional input SVG and short/long options', () => {
      assert.deepEqual(
        parseCliArgs([
          'stand-flat.svg',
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
          input: 'stand-flat.svg',
          out: 'out.svg',
          pack: false,
          spacing: 3.5,
          strokeWidth: 0.1,
          margin: 0,
        },
      );
    });

    it('returns help=true for -h / --help without requiring an input file', () => {
      assert.deepEqual(parseCliArgs(['--help']), { help: true });
      assert.deepEqual(parseCliArgs(['-h']), { help: true });
    });

    it('parses -p / --pack and enforces minimum pack spacing of 1 mm', () => {
      assert.equal(parseCliArgs(['in.svg', '-p']).pack, true);
      assert.equal(parseCliArgs(['in.svg', '--pack', '--spacing', '1']).spacing, 1);
      assert.throws(
        () => parseCliArgs(['in.svg', '--pack', '--spacing', '0.5']),
        /Pack spacing must be at least 1 mm/,
      );
      assert.throws(
        () => parseCliArgs(['in.svg', '-p', '--spacing', '0']),
        /Pack spacing must be at least 1 mm/,
      );
    });

    it('defaults optional flags to undefined (and pack to false) when omitted', () => {
      assert.deepEqual(parseCliArgs(['in.svg']), {
        help: false,
        input: 'in.svg',
        out: undefined,
        pack: false,
        spacing: undefined,
        strokeWidth: undefined,
        margin: undefined,
      });
    });

    it('rejects missing or extra positional arguments', () => {
      assert.throws(() => parseCliArgs([]), /Missing input SVG path/);
      assert.throws(() => parseCliArgs(['a.svg', 'b.svg']), /Unexpected extra positional argument/);
    });
  });
});

describe('processFlatSvg & CLI integration (assembly)', () => {
  setupOC({ assembly: true });

  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-post-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('post-processes a FluidCAD flat assembly SVG (panels + 6-sided box) with configurable spacing and styling', () => {
    const support = part('Support Panel', () => {
      lasercutoutSquare({
        thickness: 3.1,
        x: 100,
        y: 75,
        circlesRemove: [{ radius: 8, x: 50, y: 20 }],
      });
    });
    const strut = part('Strut Panel', () => {
      lasercutoutSquare({ thickness: 3.1, x: 100, y: 180 });
    });
    const box = lasercutoutBox({
      name: 'Top Box',
      thickness: 3.1,
      x: 100,
      y: 200,
      z: 50,
      sides: 6,
      sideOptions: { top: { circlesRemove: [{ radius: 25, x: 50, y: 100 }] } },
    });

    insert(support).rotate('x', 90).name('Support Left').grounded();
    insert(support).rotate('x', 90).translate(0, 190, 0).name('Support Right').grounded();
    insert(strut).translate(0, 10, 35).name('Strut Panel').grounded();
    insert(box).translate(0, 0, 75).grounded();

    const flatSvg = exportCurrentFlatSvg('stand');
    const result = processFlatSvg(flatSvg, {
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

    // Run CLI binary directly on the flat SVG file
    const inSvg = resolve(tempDir, 'stand-flat.svg');
    const outSvg = resolve(tempDir, 'cli-output.svg');
    writeFileSync(inSvg, flatSvg, 'utf8');
    execFileSync(
      process.execPath,
      [
        resolve(ROOT, 'dist', 'cli.js'),
        inSvg,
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

    const cliSvg = readFileSync(outSvg, 'utf8');
    assert.ok(cliSvg.includes('<svg '));
    assert.ok(cliSvg.includes('stroke-width="0.1"'));
  });

  it('rejects negative spacing and empty SVGs', () => {
    const plate = part('Plate', () => {
      lasercutoutSquare({ thickness: 3, x: 40, y: 25 });
    });
    insert(plate).grounded();
    const flatSvg = exportCurrentFlatSvg('plate');

    assert.throws(() => processFlatSvg(flatSvg, { spacing: -1 }), /spacing/i);
    assert.throws(
      () => processFlatSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'),
      /no panels/i,
    );
  });
});

describe('processFlatSvg (single-part .part.js scene)', () => {
  setupOC();

  it('preserves exact panel bounds, circles, and partId/flipForCut from a part() scene SVG', () => {
    part('Plate', () => {
      lasercutoutSquare({
        thickness: 3,
        x: 40,
        y: 25,
        circlesRemove: [{ radius: 4, x: 20, y: 12.5 }],
        partId: 'single_plate',
        flipForCut: true,
      });
    });

    const flatSvg = exportCurrentFlatSvg('plate');
    const result = processFlatSvg(flatSvg, { margin: 0 });

    assert.equal(result.panels.length, 1);
    assertClose(result.panels[0].width, 40);
    assertClose(result.panels[0].height, 25);
    assert.equal(result.panels[0].partId, 'single_plate');
    assert.equal(result.panels[0].flipped, true);
    assert.ok(result.svg.includes('<circle '));
    assert.ok(readPanelOffsets(result.svg).single_plate);
  });
});
