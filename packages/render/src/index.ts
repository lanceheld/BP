export {
  applyToPoint,
  determinant,
  invert,
  multiply,
  rotate,
  scale,
  transformRect,
  translate,
  unionRect,
  type Rect,
} from './matrix';
export {
  clampZoom,
  DEFAULT_VIEWPORT,
  deviceMatrix,
  documentToScreen,
  MAX_ZOOM,
  MIN_ZOOM,
  panBy,
  screenToDocument,
  viewMatrix,
  zoomAt,
  type Point,
  type Viewport,
} from './viewport';
export { flattenPath, parsePathData, type PathCommand } from './geometry/path-data';
export { estimateTextSize, localOutline, type Contour, type Outline, type TextMeasurer } from './geometry/outline';
export {
  buildParentIndex,
  localBounds,
  repeatGridLayout,
  worldBounds,
  worldTransform,
  type ParentIndex,
  type RepeatGridLayout,
} from './geometry/bounds';
export { DEFAULT_HIT_TOLERANCE_PX, hitTest, type HitOptions, type HitResult } from './hit-test';
