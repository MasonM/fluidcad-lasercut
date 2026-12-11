export type Direction = 'up' | 'down' | 'left' | 'right';

export type TabHoleDirection = Direction | 'mid' | number;

export type Point2D = readonly [number, number];

export interface Bounds2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface SimpleTab {
  /** Edge direction or custom Z rotation angle in degrees (0=up, 90=left, 180=down, 270=right). */
  direction: Direction | number;
  x: number;
  y: number;
  /** Tab [width, depth, height]. Defaults to [thickness, thickness, thickness]. */
  dimensions?: readonly [number, number, number];
}

export interface SimpleTabHole {
  /**
   * Direction the hole extends from (x, y), an angle in degrees, or `'mid'` for
   * an interior rectangular slot anchored at its bottom-left corner (x, y).
   */
  direction: TabHoleDirection;
  x: number;
  y: number;
  /** Hole [width, depth, height]. Defaults to [thickness, thickness, thickness]. */
  dimensions?: readonly [number, number, number];
  /** Optional Z rotation in degrees when `direction` is `'mid'`. */
  rotation?: number;
}

export interface FingerJoint {
  direction: Direction;
  /** True to start the edge with a protruding finger; false to start with a gap. */
  startWithTab: boolean;
  /** Number of fingers along the edge (positive integer). */
  fingers: number;
  /** Optional [depth, height]. Defaults to [thickness, thickness]. */
  dimensions?: readonly [number, number];
}

export interface CircleFeature {
  radius: number;
  x: number;
  y: number;
}

export interface Slit {
  /** Edge direction the slit opens onto (cuts inward from (x, y) by `length`), or angle in degrees. */
  direction: Direction | number;
  x: number;
  y: number;
  length: number;
  /** Slit width. Defaults to the panel thickness. */
  thickness?: number;
}

export interface Cutout {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional Z rotation in degrees around (x, y). */
  rotation?: number;
}

export interface LasercutoutFeatures {
  simpleTabs?: readonly SimpleTab[];
  simpleTabHoles?: readonly SimpleTabHole[];
  fingerJoints?: readonly FingerJoint[];
  circlesAdd?: readonly CircleFeature[];
  circlesRemove?: readonly CircleFeature[];
  slits?: readonly Slit[];
  cutouts?: readonly Cutout[];
}

export interface LasercutoutOptions extends LasercutoutFeatures {
  thickness: number;
  points: readonly Point2D[];
}

export interface LasercutoutSquareOptions extends LasercutoutFeatures {
  thickness: number;
  x: number;
  y: number;
}

export type BoxSideName = 'bottom' | 'top' | 'front' | 'back' | 'left' | 'right';

export type BoxSideCount = 3 | 4 | 5 | 6;

export type BoxSideFeatures = Pick<
  LasercutoutFeatures,
  'simpleTabHoles' | 'circlesAdd' | 'circlesRemove' | 'slits' | 'cutouts'
>;

export interface LasercutoutBoxOptions {
  thickness: number;
  x: number;
  y: number;
  z: number;
  /** Number of box sides (3, 4, 5, or 6). Defaults to 6. */
  sides?: BoxSideCount;
  /** Number of fingers per edge. Defaults to 2. */
  numFingers?: number;
  /** Assembly display name. Defaults to 'Lasercut Box'. */
  name?: string;
  /** Optional per-side cutouts/holes/slits/circles. */
  sideOptions?: Partial<Record<BoxSideName, BoxSideFeatures>>;
}

export interface ExportFlatSvgOptions {
  /** Workspace directory containing `init.js` (defaults to `process.cwd()`). */
  workspace?: string;
  /** Entry model file (`.assembly.js`, `.part.js`, or `.fluid.js`), resolved relative to `workspace`. Auto-detected if only one exists in `workspace`. */
  entry?: string;
  /** Gap in document units (mm) between panels in the flat layout. Defaults to 5. */
  spacing?: number;
  /** SVG stroke width in mm. Defaults to 0.25. */
  strokeWidth?: number;
  /** SVG page margin in mm. Defaults to 5. */
  margin?: number;
}

export interface PanelPlacement {
  name: string;
  instanceId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExportFlatSvgResult {
  svg: string;
  fileName: string;
  panels: PanelPlacement[];
  warnings?: string[];
}
