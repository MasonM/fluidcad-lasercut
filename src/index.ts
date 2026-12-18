export { fingerJoint } from '../hub/features/finger-joint.feature.js';
export { livingHinge } from '../hub/features/living-hinge.feature.js';
export type { FingerJointFeatureOptions } from '../hub/features/finger-joint.feature.js';
export type { LivingHingeFeatureOptions } from '../hub/features/living-hinge.feature.js';

export { extrudePolygon } from './geometry.js';
export {
  addTabs,
  cutCircles,
  cutMetadata,
  cutRects,
  cutSvg,
  cutTabHoles,
  MATERIAL_PROPERTY,
  readSvgPaths,
} from './helpers.js';
export {
  processFlatManifest,
  processFlatManifestByMaterial,
  processFlatManifestFile,
  processFlatManifestFileByMaterial,
  processFlatSvg,
  processFlatSvgsByMaterial,
} from './postprocess-svg.js';
export { parseFlatSvg } from './svg-compose.js';
export { parseSvgDocument, readSvgSubpaths } from './svg.js';
export {
  DEFAULT_PACK_SPACING,
  MIN_PACK_SPACING,
  OFFSET_METADATA_ID,
  readPanelOffsets,
} from './pack.js';
export type { ExtractContoursOptions, SvgPoint } from './svg.js';
export type { ParsedFlatSvg } from './svg-compose.js';
export type {
  Bounds2D,
  CircleFeature,
  CutMetadataOptions,
  Cutout,
  Direction,
  FlatManifest,
  FlatManifestPart,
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
