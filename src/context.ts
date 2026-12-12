const FLAT_EXPORT_KEY = Symbol.for('fluidcad-lasercut.flatExport');
const UNBEND_FOR_FLAT_KEY = Symbol.for('fluidcad-lasercut.unbendForFlat');
const BEND_STATE_KEY = Symbol.for('fluidcad-lasercut.bendState');
const ONLY_PART_NAMES_KEY = Symbol.for('fluidcad-lasercut.onlyPartNames');

export interface BendTracker {
  encountered: boolean;
  partNames: Set<string>;
  hasUnnamed: boolean;
}

type GlobalContext = typeof globalThis & {
  [FLAT_EXPORT_KEY]?: boolean;
  [UNBEND_FOR_FLAT_KEY]?: boolean;
  [BEND_STATE_KEY]?: BendTracker | null;
  [ONLY_PART_NAMES_KEY]?: ReadonlySet<string> | null;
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
export function markBendEncountered(partName?: string): void {
  const tracker = (globalThis as GlobalContext)[BEND_STATE_KEY];
  if (!tracker) {
    return;
  }
  tracker.encountered = true;
  if (partName) {
    tracker.partNames.add(partName);
  } else {
    tracker.hasUnnamed = true;
  }
}

/** Returns the bend-tracking summary from the active `withFlatExportContext`. */
export function getBendTracker(): BendTracker {
  return (
    (globalThis as GlobalContext)[BEND_STATE_KEY] ?? {
      encountered: false,
      partNames: new Set(),
      hasUnnamed: false,
    }
  );
}

/**
 * Returns true when `lasercutout()` should build geometry for `partName`.
 * During the unbend pass after interference checking, only previously bent parts need rebuilding.
 */
export function shouldBuildPart(partName?: string): boolean {
  const only = (globalThis as GlobalContext)[ONLY_PART_NAMES_KEY];
  if (!only) {
    return true;
  }
  return Boolean(partName && only.has(partName));
}

/** Run `fn` with flat-export and bend mode context active on `globalThis`. */
export async function withFlatExportContext<T>(
  options: { flatExport: boolean; unbend?: boolean; onlyPartNames?: ReadonlySet<string> },
  fn: () => Promise<T>,
): Promise<T> {
  const g = globalThis as GlobalContext;
  const prevFlat = g[FLAT_EXPORT_KEY];
  const prevUnbend = g[UNBEND_FOR_FLAT_KEY];
  const prevBendState = g[BEND_STATE_KEY];
  const prevOnly = g[ONLY_PART_NAMES_KEY];
  g[FLAT_EXPORT_KEY] = options.flatExport;
  g[UNBEND_FOR_FLAT_KEY] = options.unbend ?? options.flatExport;
  g[BEND_STATE_KEY] = { encountered: false, partNames: new Set(), hasUnnamed: false };
  g[ONLY_PART_NAMES_KEY] = options.onlyPartNames ?? null;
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
    if (prevBendState === undefined) {
      delete g[BEND_STATE_KEY];
    } else {
      g[BEND_STATE_KEY] = prevBendState;
    }
    if (prevOnly === undefined) {
      delete g[ONLY_PART_NAMES_KEY];
    } else {
      g[ONLY_PART_NAMES_KEY] = prevOnly;
    }
  }
}
