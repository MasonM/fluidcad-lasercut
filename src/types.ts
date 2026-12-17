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

export interface CircleFeature {
  radius: number;
  x: number;
  y: number;
}

export interface Cutout {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional Z rotation in degrees around (x, y). */
  rotation?: number;
  /** Optional extrusion thickness override (defaults to the helper's `thickness` argument). */
  thickness?: number;
}

export interface SvgCutoutOptions {
  /** Path to an `.svg` file (resolved relative to the calling script, project root, or cwd). */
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

export interface CutMetadataOptions {
  /**
   * Unique panel identifier (`[A-Za-z0-9_-]+`) for artwork registration when packing.
   * Named panels stay unrotated, reserve their bounding rectangle during nesting, and
   * record their `[dx, dy]` translation in the output SVG's `lasercut-panel-offsets` metadata.
   */
  partId?: string;
  /** Reflect the panel in local X before flat layout / packing (useful for face-down cuts). */
  flipForCut?: boolean;
  /** Optional dynamic material tag overriding `part().material()` for `{material}` sheet splitting. */
  material?: string;
}

/** One entry in the JSON manifest written by `fluidcad export svg --flat [--slabs] --manifest`. */
export interface FlatManifestPart {
  /** Part label as named by FluidCAD (e.g. `"Case Front"`, `"Key 2"`). */
  part: string;
  /** Path to the part's flat SVG file, relative to the manifest JSON file. */
  file: string;
  /** Number of instances of this part to cut. */
  quantity: number;
  /** Optional configuration name on an assembly insert. */
  configuration?: string;
  /** Assembly instances belonging to this part template. */
  instances?: ReadonlyArray<{ id: string; name: string }>;
  /** Material id from FluidCAD's `part().material()`, or `null` if untagged. */
  material: string | null;
  /** Custom `property()` values published inside the part (including `cutMetadata()`). */
  properties?: Record<string, unknown>;
  thickness: number;
  /** Flat pattern bounding size in document units. */
  size: { width: number; height: number };
  /**
   * Flat's lower-left corner measured from the part's own origin along the flat's x and y axes
   * (adding `origin` to a flat-file point maps it back to part-frame coordinates).
   */
  origin: readonly [number, number];
}

/** Manifest JSON written by `fluidcad export svg --flat [--slabs] --manifest`. */
export interface FlatManifest {
  unit: string;
  parts: readonly FlatManifestPart[];
}

export interface ProcessFlatSvgOptions {
  /** Pack/nest panels tightly onto a compact sheet (allows rotation for unnamed panels). Defaults to `false`. */
  pack?: boolean;
  /** Gap in document units (mm) between panels. Defaults to `2` when `pack` is true (min `1`), or `5` otherwise. */
  spacing?: number;
  /** SVG stroke width in mm. Defaults to 0.25. */
  strokeWidth?: number;
  /** SVG page margin in mm. Defaults to 5. */
  margin?: number;
  /** Optional SVG `<title>` override. Defaults to the input title (or `'Drawing'`). */
  title?: string;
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

export interface ProcessFlatSvgResult {
  svg: string;
  panels: PanelPlacement[];
  /** Translations `[dx, dy]` from panel-local (already flipped) SVG coordinates for named `partId` panels. */
  offsets?: Record<string, [number, number]>;
}

export type ProcessFlatSvgsByMaterialOptions = ProcessFlatSvgOptions;

export interface ProcessFlatSvgsByMaterialResult {
  /** One flat SVG result per material name (untagged panels use `'default'`). */
  sheets: Record<string, ProcessFlatSvgResult>;
}
