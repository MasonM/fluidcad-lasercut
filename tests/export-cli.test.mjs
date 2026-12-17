import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { extrude, insert, part, sketch } from 'fluidcad/core';
import { rect } from 'fluidcad/shapes';
import { parseCliArgs, parseLength, svgBaseName } from '../dist/cli.js';
import {
  cutCircles,
  cutMetadata,
  processFlatManifest,
  processFlatSvg,
  readPanelOffsets,
} from '../dist/index.js';
import {
  assertClose,
  exportCurrentFlatManifest,
  setupOC,
  writeFlatManifestToDir,
} from './setup.mjs';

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
    it('strips manifest and svg suffixes and falls back to "drawing"', () => {
      assert.equal(svgBaseName('/proj/stand-flat-manifest.json'), 'stand');
      assert.equal(svgBaseName('/proj/stand-manifest.json'), 'stand');
      assert.equal(svgBaseName('/proj/stand-flat.svg'), 'stand');
      assert.equal(svgBaseName('/proj/panels.svg'), 'panels');
      assert.equal(svgBaseName('/proj/monochord_lasercut-flat-manifest.json'), 'monochord_lasercut');
    });
  });

  describe('parseCliArgs', () => {
    it('parses positional input path and short/long options', () => {
      assert.deepEqual(
        parseCliArgs([
          'stand-flat-manifest.json',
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
          input: 'stand-flat-manifest.json',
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
      assert.equal(parseCliArgs(['in.json', '-p']).pack, true);
      assert.equal(parseCliArgs(['in.json', '--pack', '--spacing', '1']).spacing, 1);
      assert.throws(
        () => parseCliArgs(['in.json', '--pack', '--spacing', '0.5']),
        /Pack spacing must be at least 1 mm/,
      );
      assert.throws(
        () => parseCliArgs(['in.json', '-p', '--spacing', '0']),
        /Pack spacing must be at least 1 mm/,
      );
    });

    it('defaults optional flags to undefined (and pack to false) when omitted', () => {
      assert.deepEqual(parseCliArgs(['in.json']), {
        help: false,
        input: 'in.json',
        out: undefined,
        pack: false,
        spacing: undefined,
        strokeWidth: undefined,
        margin: undefined,
      });
    });

    it('rejects missing or extra positional arguments', () => {
      assert.throws(() => parseCliArgs([]), /Missing input path/);
      assert.throws(() => parseCliArgs(['a.json', 'b.json']), /Unexpected extra positional argument/);
    });
  });
});

describe('processFlatManifest & CLI integration (assembly)', () => {
  setupOC({ assembly: true });

  let tempDir;

  before(() => {
    tempDir = mkdtempSync(resolve(tmpdir(), 'fluidcad-lasercut-post-'));
  });

  after(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('expands manifest quantities and post-processes with configurable spacing and styling', () => {
    const support = part('Support Panel', () => {
      sketch('xy', () => rect([0, 0], 100, 75));
      const body = extrude(3.1);
      cutCircles(body, 3.1, [{ radius: 8, x: 50, y: 20 }]);
    });
    const strut = part('Strut Panel', () => {
      sketch('xy', () => rect([0, 0], 100, 180));
      extrude(3.1);
    });
    const lid = part('Lid Panel', () => {
      sketch('xy', () => rect([0, 0], 100, 200));
      const body = extrude(3.1);
      cutCircles(body, 3.1, [{ radius: 25, x: 50, y: 100 }]);
    });

    insert(support).rotate('x', 90).name('Support Left').grounded();
    insert(support).rotate('x', 90).translate(0, 190, 0).name('Support Right').grounded();
    insert(strut).translate(0, 10, 35).name('Strut Panel').grounded();
    insert(lid).translate(0, 0, 75).name('Lid Panel').grounded();

    const exported = exportCurrentFlatManifest('stand');
    // Support Panel is deduplicated in manifest with quantity 2.
    assert.equal(exported.manifest.parts.length, 3);
    assert.equal(exported.manifest.parts[0].quantity, 2);

    const result = processFlatManifest(exported.manifest, exported.partSvgs, {
      spacing: 5,
      strokeWidth: 0.2,
      margin: 3,
    });

    assert.equal(result.panels.length, 4);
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

    // Run CLI binary directly on the manifest JSON file
    const manifestPath = writeFlatManifestToDir(tempDir, 'stand', exported);
    const outSvg = resolve(tempDir, 'cli-output.svg');
    execFileSync(
      process.execPath,
      [
        resolve(ROOT, 'dist', 'cli.js'),
        manifestPath,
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

    // Also verify CLI works on a single flat SVG file directly
    const singleSvgPath = resolve(tempDir, exported.manifest.parts[0].file);
    const singleOut = resolve(tempDir, 'single-output.svg');
    execFileSync(
      process.execPath,
      [resolve(ROOT, 'dist', 'cli.js'), singleSvgPath, '-o', singleOut],
      { encoding: 'utf8' },
    );
    assert.ok(readFileSync(singleOut, 'utf8').includes('<circle '));
  });

  it('rejects negative spacing and empty SVGs/manifests', () => {
    const plate = part('Plate', () => {
      sketch('xy', () => rect([0, 0], 40, 25));
      extrude(3);
    });
    insert(plate).grounded();
    const { manifest, partSvgs } = exportCurrentFlatManifest('plate');

    assert.throws(() => processFlatManifest(manifest, partSvgs, { spacing: -1 }), /spacing/i);
    assert.throws(
      () => processFlatManifest({ unit: 'mm', parts: [] }, {}),
      /no panels/i,
    );
    assert.throws(
      () => processFlatSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>'),
      /no panels/i,
    );
  });
});

describe('processFlatManifest (single-part .part.js scene)', () => {
  setupOC();

  it('preserves exact panel bounds, circles, and partId/flipForCut from a part() manifest', () => {
    part('Plate', () => {
      cutMetadata({ partId: 'single_plate', flipForCut: true });
      sketch('xy', () => rect([0, 0], 40, 25));
      const body = extrude(3);
      cutCircles(body, 3, [{ radius: 4, x: 20, y: 12.5 }]);
    });

    const { manifest, partSvgs } = exportCurrentFlatManifest('plate');
    const result = processFlatManifest(manifest, partSvgs, { margin: 0 });

    assert.equal(result.panels.length, 1);
    assertClose(result.panels[0].width, 40);
    assertClose(result.panels[0].height, 25);
    assert.equal(result.panels[0].partId, 'single_plate');
    assert.equal(result.panels[0].flipped, true);
    assert.ok(result.svg.includes('<circle '));
    assert.ok(readPanelOffsets(result.svg).single_plate);
  });
});
