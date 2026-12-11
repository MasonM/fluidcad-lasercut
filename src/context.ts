const FLAT_EXPORT_KEY = Symbol.for('fluidcad-lasercut.flatExport');
const THICKNESS_FILTER_KEY = Symbol.for('fluidcad-lasercut.thicknessFilter');

/** Tolerance in mm when matching a panel's thickness against a `--thickness` filter. */
export const THICKNESS_MATCH_TOLERANCE = 1e-4;

type GlobalContext = typeof globalThis & {
  [FLAT_EXPORT_KEY]?: boolean;
  [THICKNESS_FILTER_KEY]?: number | null;
};

/**
 * Returns true while `exportFlatSvg()` is rendering a model for 2D flat laser-cut export.
 * Features like `lasercutBend()` use this to render bent 3D previews normally while exporting
 * flat developed strips during SVG generation.
 */
export function isFlatExport(): boolean {
  return (globalThis as GlobalContext)[FLAT_EXPORT_KEY] === true;
}

/** Returns the active sheet-thickness filter in mm during `exportFlatSvg`, or `null` if unfiltered. */
export function getThicknessFilter(): number | null {
  const value = (globalThis as GlobalContext)[THICKNESS_FILTER_KEY];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Returns true when no thickness filter is active or `thickness` matches the active filter. */
export function matchesThicknessFilter(thickness: number): boolean {
  const filter = getThicknessFilter();
  if (filter === null) {
    return true;
  }
  return Math.abs(thickness - filter) <= THICKNESS_MATCH_TOLERANCE;
}

/** Run `fn` with flat-export and optional thickness-filter context active on `globalThis`. */
export async function withFlatExportContext<T>(
  options: { flatExport: boolean; thicknessFilter?: number },
  fn: () => Promise<T>,
): Promise<T> {
  const g = globalThis as GlobalContext;
  const prevFlat = g[FLAT_EXPORT_KEY];
  const prevThickness = g[THICKNESS_FILTER_KEY];
  g[FLAT_EXPORT_KEY] = options.flatExport;
  g[THICKNESS_FILTER_KEY] = options.thicknessFilter ?? null;
  try {
    return await fn();
  } finally {
    if (prevFlat === undefined) {
      delete g[FLAT_EXPORT_KEY];
    } else {
      g[FLAT_EXPORT_KEY] = prevFlat;
    }
    if (prevThickness === undefined) {
      delete g[THICKNESS_FILTER_KEY];
    } else {
      g[THICKNESS_FILTER_KEY] = prevThickness;
    }
  }
}
