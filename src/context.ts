const FLAT_EXPORT_KEY = Symbol.for('fluidcad-lasercut.flatExport');
const MATERIAL_FILTER_KEY = Symbol.for('fluidcad-lasercut.materialFilter');

type GlobalContext = typeof globalThis & {
  [FLAT_EXPORT_KEY]?: boolean;
  [MATERIAL_FILTER_KEY]?: string | null;
};

/**
 * Returns true while `exportFlatSvg()` is rendering a model for 2D flat laser-cut export.
 * Features like `lasercutBend()` use this to render bent 3D previews normally while exporting
 * flat developed strips during SVG generation.
 */
export function isFlatExport(): boolean {
  return (globalThis as GlobalContext)[FLAT_EXPORT_KEY] === true;
}

/** Returns the active material filter during `exportFlatSvg`, or `null` if unfiltered. */
export function getMaterialFilter(): string | null {
  const value = (globalThis as GlobalContext)[MATERIAL_FILTER_KEY];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Returns true when no material filter is active or `material` matches the active filter. */
export function matchesMaterialFilter(material?: string): boolean {
  const filter = getMaterialFilter();
  if (filter === null) {
    return true;
  }
  return material === filter;
}

/** Run `fn` with flat-export and optional material filter context active on `globalThis`. */
export async function withFlatExportContext<T>(
  options: { flatExport: boolean; materialFilter?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const g = globalThis as GlobalContext;
  const prevFlat = g[FLAT_EXPORT_KEY];
  const prevMaterial = g[MATERIAL_FILTER_KEY];
  g[FLAT_EXPORT_KEY] = options.flatExport;
  g[MATERIAL_FILTER_KEY] = options.materialFilter ?? null;
  try {
    return await fn();
  } finally {
    if (prevFlat === undefined) {
      delete g[FLAT_EXPORT_KEY];
    } else {
      g[FLAT_EXPORT_KEY] = prevFlat;
    }
    if (prevMaterial === undefined) {
      delete g[MATERIAL_FILTER_KEY];
    } else {
      g[MATERIAL_FILTER_KEY] = prevMaterial;
    }
  }
}
