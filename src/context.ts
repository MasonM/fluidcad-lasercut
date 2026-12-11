const FLAT_EXPORT_KEY = Symbol.for('fluidcad-lasercut.flatExport');
const UNBEND_FOR_FLAT_KEY = Symbol.for('fluidcad-lasercut.unbendForFlat');
const BEND_ENCOUNTERED_KEY = Symbol.for('fluidcad-lasercut.bendEncountered');
const MATERIAL_FILTER_KEY = Symbol.for('fluidcad-lasercut.materialFilter');

type GlobalContext = typeof globalThis & {
  [FLAT_EXPORT_KEY]?: boolean;
  [UNBEND_FOR_FLAT_KEY]?: boolean;
  [BEND_ENCOUNTERED_KEY]?: boolean;
  [MATERIAL_FILTER_KEY]?: string | null;
};

/**
 * Returns true while `exportFlatSvg()` is rendering a model for laser-cut export.
 * Non-functional visualization parts can check this to stay out of exported cut sheets
 * and laser-cut interference checks.
 */
export function isFlatExport(): boolean {
  return (globalThis as GlobalContext)[FLAT_EXPORT_KEY] === true;
}

/**
 * Returns true when `lasercutBend()` should keep panels flat (developed) rather than
 * applying the 3D faceted preview bend. False during normal 3D preview and during
 * `exportFlatSvg()`'s 3D interference check pass.
 */
export function shouldUnbendForFlat(): boolean {
  const g = globalThis as GlobalContext;
  if (g[UNBEND_FOR_FLAT_KEY] !== undefined) {
    return g[UNBEND_FOR_FLAT_KEY] === true;
  }
  return g[FLAT_EXPORT_KEY] === true;
}

/** Record that the active render encountered a non-zero `lasercutBend()`. */
export function markBendEncountered(): void {
  (globalThis as GlobalContext)[BEND_ENCOUNTERED_KEY] = true;
}

/** Returns true if a non-zero `lasercutBend()` ran inside the active `withFlatExportContext`. */
export function wasBendEncountered(): boolean {
  return (globalThis as GlobalContext)[BEND_ENCOUNTERED_KEY] === true;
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

/** Run `fn` with flat-export, bend mode, and optional material filter context active on `globalThis`. */
export async function withFlatExportContext<T>(
  options: { flatExport: boolean; unbend?: boolean; materialFilter?: string },
  fn: () => Promise<T>,
): Promise<T> {
  const g = globalThis as GlobalContext;
  const prevFlat = g[FLAT_EXPORT_KEY];
  const prevUnbend = g[UNBEND_FOR_FLAT_KEY];
  const prevBendEncountered = g[BEND_ENCOUNTERED_KEY];
  const prevMaterial = g[MATERIAL_FILTER_KEY];
  g[FLAT_EXPORT_KEY] = options.flatExport;
  g[UNBEND_FOR_FLAT_KEY] = options.unbend ?? options.flatExport;
  g[BEND_ENCOUNTERED_KEY] = false;
  g[MATERIAL_FILTER_KEY] = options.materialFilter ?? null;
  try {
    return await fn();
  } finally {
    if (prevFlat === undefined) {
      delete g[FLAT_EXPORT_KEY];
    } else {
      g[FLAT_EXPORT_KEY] = prevFlat;
    }
    if (prevUnbend === undefined) {
      delete g[UNBEND_FOR_FLAT_KEY];
    } else {
      g[UNBEND_FOR_FLAT_KEY] = prevUnbend;
    }
    if (prevBendEncountered === undefined) {
      delete g[BEND_ENCOUNTERED_KEY];
    } else {
      g[BEND_ENCOUNTERED_KEY] = prevBendEncountered;
    }
    if (prevMaterial === undefined) {
      delete g[MATERIAL_FILTER_KEY];
    } else {
      g[MATERIAL_FILTER_KEY] = prevMaterial;
    }
  }
}
