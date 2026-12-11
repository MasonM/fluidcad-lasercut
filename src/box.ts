import { Assembly, PartDefinition } from 'fluidcad';
import { assembly, insert } from 'fluidcad/core';
import { lasercutoutSquare } from './panel.js';
import type {
  BoxSideCount,
  BoxSideFeatures,
  BoxSideName,
  Direction,
  FingerJoint,
  LasercutoutBoxOptions,
  SimpleTab,
} from './types.js';

interface BoxPanelSpec {
  side: BoxSideName;
  width: number;
  height: number;
  fingerJoints: FingerJoint[];
  simpleTabs: SimpleTab[];
  rotate?: readonly ['x' | 'y' | 'z', number];
  position: readonly [number, number, number];
}

function fj(direction: Direction, startWithTab: boolean, fingers: number): FingerJoint {
  return { direction, startWithTab, fingers };
}

function st(direction: Direction, x: number, y: number): SimpleTab {
  return { direction, x, y };
}

function buildBoxLayout(
  thickness: number,
  x: number,
  y: number,
  z: number,
  sides: BoxSideCount,
  numFingers: number,
): BoxPanelSpec[] {
  const t = thickness;

  let offsetX = 0;
  let offsetY = t;
  let ix = x;
  let iy = y - t * 2;
  let iz = z - t * 2;

  let fjBottom: FingerJoint[] = [];
  let fjTop: FingerJoint[] = [];
  let fjFront: FingerJoint[] = [];
  let fjBack: FingerJoint[] = [];
  let fjLeft: FingerJoint[] = [];
  let fjRight: FingerJoint[] = [];

  let stBottom: SimpleTab[] = [];
  let stTop: SimpleTab[] = [];
  let stBack: SimpleTab[] = [];
  let stRight: SimpleTab[] = [];

  if (sides === 3) {
    iz = z - t;
    fjTop = [fj('up', false, numFingers), fj('down', true, numFingers)];
    fjFront = [fj('up', true, numFingers)];
    fjBack = [fj('up', true, numFingers)];
  } else if (sides === 4) {
    fjBottom = [fj('up', true, numFingers), fj('down', true, numFingers)];
    fjTop = [fj('up', false, numFingers), fj('down', true, numFingers)];
    fjFront = [fj('up', true, numFingers), fj('down', false, numFingers)];
    fjBack = [fj('up', true, numFingers), fj('down', true, numFingers)];
  } else if (sides === 5) {
    offsetX = t;
    ix = x - t;
    stBottom = [st('down', -t / 2, 0), st('down', -t / 2, y - t)];
    stTop = [st('down', -t / 2, 0)];
    stBack = [st('up', -t / 2, z - t * 2)];
    fjBottom = [fj('up', true, numFingers), fj('down', true, numFingers), fj('left', true, numFingers)];
    fjTop = [fj('up', false, numFingers), fj('down', true, numFingers), fj('left', true, numFingers)];
    fjFront = [fj('up', true, numFingers), fj('down', false, numFingers), fj('left', true, numFingers)];
    fjBack = [fj('up', true, numFingers), fj('down', true, numFingers), fj('left', true, numFingers)];
    fjLeft = [
      fj('up', false, numFingers),
      fj('down', true, numFingers),
      fj('left', false, numFingers),
      fj('right', true, numFingers),
    ];
  } else {
    // sides === 6
    offsetX = t;
    ix = x - t * 2;
    stBottom = [
      st('down', -t / 2, 0),
      st('down', -t / 2, y - t),
      st('right', x - t * 2, -t / 2),
    ];
    stTop = [st('down', -t / 2, 0), st('right', x - t * 2, -t / 2)];
    stBack = [st('up', -t / 2, z - t * 2), st('down', x - t * 1.5, 0)];
    stRight = [st('up', z - t * 1.5, y - t * 2)];
    fjBottom = [
      fj('up', true, numFingers),
      fj('down', true, numFingers),
      fj('left', true, numFingers),
      fj('right', false, numFingers),
    ];
    fjTop = [
      fj('up', false, numFingers),
      fj('down', true, numFingers),
      fj('left', true, numFingers),
      fj('right', false, numFingers),
    ];
    fjFront = [
      fj('up', true, numFingers),
      fj('down', false, numFingers),
      fj('left', true, numFingers),
      fj('right', false, numFingers),
    ];
    fjBack = [
      fj('up', true, numFingers),
      fj('down', true, numFingers),
      fj('left', true, numFingers),
      fj('right', false, numFingers),
    ];
    fjLeft = [
      fj('up', false, numFingers),
      fj('down', true, numFingers),
      fj('left', false, numFingers),
      fj('right', true, numFingers),
    ];
    fjRight = [
      fj('up', false, numFingers),
      fj('down', true, numFingers),
      fj('left', false, numFingers),
      fj('right', true, numFingers),
    ];
  }

  if (ix <= 0 || iy <= 0 || iz <= 0) {
    throw new Error(
      `Box dimensions (${x}x${y}x${z}) are too small for thickness ${thickness} with ${sides} sides.`,
    );
  }

  const specs: BoxPanelSpec[] = [];

  if (sides > 3) {
    specs.push({
      side: 'bottom',
      width: ix,
      height: iy,
      fingerJoints: fjBottom,
      simpleTabs: stBottom,
      position: [offsetX, offsetY, 0],
    });
  }

  specs.push({
    side: 'top',
    width: ix,
    height: iy,
    fingerJoints: fjTop,
    simpleTabs: stTop,
    position: [offsetX, offsetY, iz + t],
  });

  specs.push({
    side: 'front',
    width: ix,
    height: iz,
    fingerJoints: fjFront,
    simpleTabs: [],
    rotate: ['x', 90],
    position: [offsetX, offsetY, t],
  });

  specs.push({
    side: 'back',
    width: ix,
    height: iz,
    fingerJoints: fjBack,
    simpleTabs: stBack,
    rotate: ['x', 90],
    position: [offsetX, offsetY + iy + t, t],
  });

  if (sides > 4) {
    specs.push({
      side: 'left',
      width: iz,
      height: iy,
      fingerJoints: fjLeft,
      simpleTabs: [],
      rotate: ['y', -90],
      position: [offsetX, offsetY, t],
    });
  }

  if (sides > 5) {
    specs.push({
      side: 'right',
      width: iz,
      height: iy,
      fingerJoints: fjRight,
      simpleTabs: stRight,
      rotate: ['y', -90],
      position: [offsetX + ix + t, offsetY, t],
    });
  }

  return specs;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Create a finger-jointed laser-cut box as a FluidCAD `Assembly` with 3, 4, 5, or 6 sides.
 * Outer dimensions are `x` × `y` × `z` regardless of side count.
 * Insert the returned assembly into a `.assembly.js` file with `insert(box)`.
 */
export function lasercutoutBox(
  options: LasercutoutBoxOptions,
): Assembly<Partial<Record<BoxSideName, ReturnType<typeof insert>>>> {
  const {
    thickness,
    x,
    y,
    z,
    sides = 6,
    numFingers = 2,
    name = 'Lasercut Box',
    sideOptions = {},
  } = options;

  if (thickness <= 0) {
    throw new Error(`lasercutoutBox thickness must be positive, got ${thickness}.`);
  }
  if (![3, 4, 5, 6].includes(sides)) {
    throw new Error(`lasercutoutBox sides must be 3, 4, 5, or 6, got ${sides}.`);
  }
  if (!Number.isInteger(numFingers) || numFingers < 1) {
    throw new Error(`lasercutoutBox numFingers must be a positive integer, got ${numFingers}.`);
  }

  const specs = buildBoxLayout(thickness, x, y, z, sides, numFingers);

  // Use PartDefinition directly (sourceLocation = null) so library-created panel parts
  // are not flagged by FluidCAD's file-level PartRules export lint when called inside an assembly file.
  const panelDefs = specs.map((spec) => {
    const extra: BoxSideFeatures = sideOptions[spec.side] ?? {};
    const def = new PartDefinition(`${name} - ${capitalize(spec.side)}`, () => {
      lasercutoutSquare({
        thickness,
        x: spec.width,
        y: spec.height,
        fingerJoints: spec.fingerJoints,
        simpleTabs: spec.simpleTabs,
        simpleTabHoles: extra.simpleTabHoles,
        circlesAdd: extra.circlesAdd,
        circlesRemove: extra.circlesRemove,
        slits: extra.slits,
        cutouts: extra.cutouts,
        svgCutouts: extra.svgCutouts,
        partId: extra.partId,
        flipForCut: extra.flipForCut,
      });
    });
    return { spec, def };
  });

  return assembly(name, () => {
    const placed: Partial<Record<BoxSideName, ReturnType<typeof insert>>> = {};
    for (const { spec, def } of panelDefs) {
      const handle = insert(def);
      if (spec.rotate) {
        handle.rotate(spec.rotate[0], spec.rotate[1]);
      }
      handle.translate(spec.position[0], spec.position[1], spec.position[2]).grounded();
      placed[spec.side] = handle;
    }
    return placed;
  });
}
