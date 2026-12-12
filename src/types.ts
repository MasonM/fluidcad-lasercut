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

export interface LivingHinge {
  /** Lower-left X of the bend zone in panel-local coordinates. */
  x: number;
  /** Lower-left Y of the bend zone in panel-local coordinates. */
  y: number;
  /** Developed width across the bend. */
  width: number;
  /** Height along the bend axis (typically spans the panel height). */
  height: number;
  /** Minimum spacing between alternating slot centres. Defaults to `thickness / 2`. */
  pitch?: number;
  /** Uncut material at the alternating ends of the slots. Defaults to `(thickness * 2) / 3`. */
  bridge?: number;
  /** Width of the removed slots (not kerf compensation). Defaults to `0.4`. */
  slotWidth?: number;
}

export interface LasercutBendOptions {
  /** Sheet thickness in mm. */
  thickness: number;
  /** Local X where the bend zone begins. */
  x: number;
  /** Developed length of the bend zone at mid-thickness. */
  width: number;
  /** Bend angle in degrees (strictly between -180 and 180; positive turns +X toward -Z). */
  angle: number;
  /** Number of faceted preview slices. Defaults to `24`. */
  steps?: number;
}

export interface SvgCutoutOptions {
  /** Path to an `.svg` file (resolved relative to the calling script, workspace root, or cwd). */
  file?: string;
  /** Inline SVG markup string (alternative to `file`). */
  svg?: string;
  /** X translation in mm applied after scaling and rotation. Defaults to `0`. */
  x?: number;
  /** Y translation in mm applied after scaling and rotation. Defaults to `0`. */
  y?: number;
  /** Uniform scale factor applied to the imported SVG. Defaults to `1`. */
  scale?: number;
  /** Counter-clockwise Z rotation in degrees. Defaults to `0`. */
  rotation?: number;
  /** Pixels-per-inch used when converting `px` SVG dimensions to mm. Defaults to `96`. */
  dpi?: number;
}

/** An SVG cutout specified either as a file path string or an options object. */
export type SvgCutout = string | SvgCutoutOptions;

export interface LasercutoutFeatures {
  /**
   * Additional 2D polygon unioned with the panel body after computing `fingerJoints` bounds
   * solely from `points` (matching `no_joint_points` in `lasercut.scad`).
   */
  noJointPoints?: readonly Point2D[];
  simpleTabs?: readonly SimpleTab[];
  simpleTabHoles?: readonly SimpleTabHole[];
  fingerJoints?: readonly FingerJoint[];
  circlesAdd?: readonly CircleFeature[];
  circlesRemove?: readonly CircleFeature[];
  slits?: readonly Slit[];
  livingHinges?: readonly LivingHinge[];
  cutouts?: readonly Cutout[];
  svgCutouts?: readonly SvgCutout[];
  /** Optional CSS color string applied to the panel solid in 3D preview. */
  color?: string;
  /** Optional material/sheet tag (e.g. `'thin'`, `'acrylic'`) for splitting sheets with `{material}` / `exportFlatSvgsByMaterial()`. */
  material?: string;
  /**
   * Unique panel identifier (`[A-Za-z0-9_-]+`) for artwork registration when packing.
   * Named panels stay unrotated, reserve their bounding rectangle during nesting, and
   * record their `[dx, dy]` translation in the output SVG's `lasercut-panel-offsets` metadata.
   */
  partId?: string;
  /** Reflect the panel in local X before flat layout / packing (useful for face-down cuts). */
  flipForCut?: boolean;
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
  'simpleTabHoles' | 'circlesAdd' | 'circlesRemove' | 'slits' | 'cutouts' | 'svgCutouts' | 'partId' | 'flipForCut'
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
  /** Pack/nest panels tightly onto a compact sheet (allows rotation for unnamed panels). Defaults to `false`. */
  pack?: boolean;
  /** Gap in document units (mm) between panels. Defaults to `2` when `pack` is true (min `1`), or `5` otherwise. */
  spacing?: number;
  /** SVG stroke width in mm. Defaults to 0.25. */
  strokeWidth?: number;
  /** SVG page margin in mm. Defaults to 5. */
  margin?: number;
  /**
   * Check 3D assembly panels for geometric overlap before exporting and fail if any pair clashes.
   * Defaults to `true`. Only applies to `.assembly.js` scenes.
   */
  checkInterference?: boolean;
  /**
   * Minimum shared volume in document units cubed (mm³) treated as a fatal overlap when
   * `checkInterference` is enabled. Defaults to `0.01`.
   */
  interferenceTolerance?: number;
}

export interface PanelPlacement {
  name: string;
  instanceId?: string;
  partId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipped?: boolean;
}

export interface ExportFlatSvgResult {
  svg: string;
  fileName: string;
  panels: PanelPlacement[];
  /** Translations `[dx, dy]` from panel-local (already flipped) SVG coordinates for named `partId` panels. */
  offsets?: Record<string, [number, number]>;
  warnings?: string[];
}

export type ExportFlatSvgsByMaterialOptions = ExportFlatSvgOptions;

export interface ExportFlatSvgsByMaterialResult {
  /** One flat SVG export result per material name (untagged panels use `'default'`). */
  sheets: Record<string, ExportFlatSvgResult>;
  warnings?: string[];
}
