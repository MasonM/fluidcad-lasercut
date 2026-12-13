function parseEnvFlag(value: string | undefined): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === '') {
    return false;
  }
  return undefined;
}

/**
 * Returns true when `FLUIDCAD_LASERCUT_FLAT=1` is set in the environment.
 * Non-functional visualization parts can check this to stay out of flat SVG
 * cut exports and laser-cut interference checks.
 */
export function isFlatExport(): boolean {
  return parseEnvFlag(process.env.FLUIDCAD_LASERCUT_FLAT) === true;
}

/**
 * Returns true when `lasercutBend()` should keep panels flat (developed) rather
 * than applying the 3D faceted preview bend. Controlled by `FLUIDCAD_LASERCUT_UNBEND`,
 * defaulting to `isFlatExport()`.
 */
export function shouldUnbendForFlat(): boolean {
  const explicit = parseEnvFlag(process.env.FLUIDCAD_LASERCUT_UNBEND);
  if (explicit !== undefined) {
    return explicit;
  }
  return isFlatExport();
}
