export { fingerJoint } from '../hub/features/finger-joint.feature.js';
export { livingHinge } from '../hub/features/living-hinge.feature.js';
export { bendSheet } from '../hub/features/bend-sheet.feature.js';
export type { FingerJointFeatureOptions } from '../hub/features/finger-joint.feature.js';
export type { LivingHingeFeatureOptions } from '../hub/features/living-hinge.feature.js';
export type { BendSheetFeatureOptions } from '../hub/features/bend-sheet.feature.js';

export { extrudePolygon } from './geometry.js';
export {
  addRects,
  addTabs,
  cutCircles,
  cutMetadata,
  cutRects,
  cutSvg,
  cutTabHoles,
  MATERIAL_PROPERTY,
} from './helpers.js';
export { processFlatSvg, processFlatSvgsByMaterial } from './postprocess-svg.js';
export { FLUIDCAD_METADATA_ID, parseFluidCadSvg } from './svg-compose.js';
export { readSvgSubpaths } from './svg.js';
export {
  DEFAULT_PACK_SPACING,
  MIN_PACK_SPACING,
  OFFSET_METADATA_ID,
  readPanelOffsets,
} from './pack.js';
export type { ExtractContoursOptions, SvgPoint } from './svg.js';
export type {
  FluidCadExportGroupMetadata,
  ParsedFluidCadPanel,
  ParsedFluidCadSvg,
} from './svg-compose.js';
export type {
  Bounds2D,
  CircleFeature,
  CutMetadataOptions,
  Cutout,
  Direction,
  PanelPlacement,
  Point2D,
  ProcessFlatSvgOptions,
  ProcessFlatSvgResult,
  ProcessFlatSvgsByMaterialOptions,
  ProcessFlatSvgsByMaterialResult,
  SimpleTab,
  SimpleTabHole,
  SvgCutout,
  SvgCutoutOptions,
  TabHoleDirection,
} from './types.js';
