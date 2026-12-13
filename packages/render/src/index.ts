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
  geometryBox,
  localBounds,
  repeatGridLayout,
  worldBounds,
  worldTransform,
  type ParentIndex,
  type RepeatGridLayout,
} from './geometry/bounds';
export { DEFAULT_HIT_TOLERANCE_PX, hitTest, type HitOptions, type HitResult } from './hit-test';
export { loadCanvasKit, loadChromeFont } from './canvaskit/load';
export { Renderer, type DeviceSize, type OverlayState, type RendererOptions } from './renderer';
export type { BackendChoice, BackendKind } from './canvaskit/surface';
export { FrameScheduler, type SchedulerOptions } from './scheduler';
export { drawScene } from './draw/draw-scene';
export {
  ARTBOARD_TITLE_COLOR,
  ARTBOARD_TITLE_COLOR_HOVER,
  ARTBOARD_TITLE_COLOR_SELECTED,
  ARTBOARD_TITLE_FONT_FAMILY,
  ARTBOARD_TITLE_FONT_SIZE,
  ARTBOARD_TITLE_FONT_WEIGHT,
  ARTBOARD_TITLE_GAP,
  ARTBOARD_TITLE_HIT_PAD,
  ARTBOARD_TITLE_MIN_WIDTH,
  ARTBOARD_TITLE_OFFSET_X,
  HANDLE_ALL_MIN_BOX,
  HANDLE_FILL,
  HANDLE_HIT_SIZE,
  HANDLE_HIT_SLOP,
  HANDLE_MIN_BOX,
  HANDLE_SIZE,
  HANDLE_STROKE,
  HANDLE_STROKE_WIDTH,
  HOVER_COLOR,
  HOVER_STROKE_WIDTH,
  PASTEBOARD_COLOR,
  SELECTION_COLOR,
  SELECTION_ITEM_ALPHA,
  SELECTION_ITEM_STROKE_WIDTH,
  SELECTION_MIN_BOX,
  SELECTION_STROKE_WIDTH,
} from './draw/theme';
export {
  drawOverlay,
  hitTestOverlay,
  layoutArtboardTitles,
  layoutHover,
  layoutSelection,
  sanitizeTitle,
  titleStatesFor,
  truncateTitle,
  type ArtboardTitle,
  type ChromeShape,
  type Handle,
  type HandleId,
  type HoverLayout,
  type OverlayFont,
  type OverlayHit,
  type OverlayInput,
  type OverlayLayout,
  type Quad,
  type SelectionLayout,
  type TitleState,
} from './draw/overlay';
export type {
  DrawBackend,
  FrameInfo,
  OverlayStroke,
  PaintSpec,
  RGBA,
  ShaderSpec,
  ShapeSpec,
  StrokeSpec,
  TextSpec,
} from './draw/backend';
export type { CanvasKit } from 'canvaskit-wasm';
