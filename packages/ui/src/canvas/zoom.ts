// The zoom commands' math on the editor's document and the view store's state (#14, slice 14a;
// docs/ui/canvas-navigation.md). Pure: each returns the next viewport, or `null` when there is nothing to do.
import type { BpDocument, NodeId } from '@bp/model';
import {
  buildParentIndex,
  fitRect,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomStep,
  unionRect,
  viewCenter,
  worldBounds,
  zoomAt,
  type Rect,
  type Viewport,
} from '@bp/render';
import type { ViewState } from './viewStore';

function nodeVisible(doc: BpDocument, id: NodeId): boolean {
  return Object.hasOwn(doc.nodes, id) && doc.nodes[id]!.visible;
}

/** The page the canvas draws: the first one (as `CanvasView` does until pages are switchable, #22). */
function shownPage(doc: BpDocument) {
  return doc.pages[0];
}

/** Where keyboard and menu zooms are anchored: the canvas center, or its top-left corner before it has a size. */
function anchor(view: ViewState) {
  return view.size === null ? { x: 0, y: 0 } : viewCenter(view.size);
}

/** Zoom In (1) or Zoom Out (-1): the next step of the ladder, anchored at the canvas center. */
export function zoomStep(view: ViewState, direction: 1 | -1): Viewport {
  return zoomAt(view.viewport, anchor(view), nextZoomStep(view.viewport.zoom, direction));
}

/** A fixed zoom (100%, 200%), anchored at the canvas center. */
export function zoomTo(view: ViewState, zoom: number): Viewport {
  return zoomAt(view.viewport, anchor(view), zoom);
}

export function canZoomIn(view: ViewState): boolean {
  return view.viewport.zoom < MAX_ZOOM;
}

export function canZoomOut(view: ViewState): boolean {
  return view.viewport.zoom > MIN_ZOOM;
}

/** The union of the nodes' page-space bounds, stroke included; `null` when none has any. */
function unionBounds(doc: BpDocument, ids: readonly NodeId[]): Rect | null {
  const parents = buildParentIndex(doc);
  let box: Rect | null = null;
  for (const id of ids) {
    box = unionRect(box, worldBounds(doc, parents, id));
  }
  return box;
}

/** The visible top-level objects of the shown page: what Zoom to Fit fits. */
function visibleRoots(doc: BpDocument): NodeId[] {
  return (shownPage(doc)?.children ?? []).filter((id) => nodeVisible(doc, id));
}

/** Whether the shown page has anything visible for Zoom to Fit to fit. Stops at the first one: it runs on every edit. */
export function hasVisibleContent(doc: BpDocument): boolean {
  return (shownPage(doc)?.children ?? []).some((id) => nodeVisible(doc, id));
}

/** Zoom to Fit: everything visible on the shown page, centered. `null` with nothing to fit or no canvas size yet. */
export function zoomFit(view: ViewState, doc: BpDocument): Viewport | null {
  if (view.size === null) {
    return null;
  }
  const box = unionBounds(doc, visibleRoots(doc));
  return box === null ? null : fitRect(box, view.size);
}

/**
 * The view of a document just made from the Home screen (docs/ui/home-screen.md section 7): as Zoom to Fit, but never
 * above 100%. `null` as {@link zoomFit}.
 */
export function newArtboardView(view: ViewState, doc: BpDocument): Viewport | null {
  const fit = zoomFit(view, doc);
  return fit === null || fit.zoom <= 1 ? fit : zoomAt(fit, viewCenter(view.size!), 1);
}

/** Zoom to Selection: the selected objects, centered. `null` with no selection, no bounds or no canvas size yet. */
export function zoomSelection(view: ViewState, doc: BpDocument, ids: readonly NodeId[]): Viewport | null {
  if (view.size === null) {
    return null;
  }
  const box = unionBounds(doc, ids);
  return box === null ? null : fitRect(box, view.size);
}

/**
 * The zoom typed into the readout, as a factor (`150%` is 1.5), or `null` when it isn't accepted
 * (docs/ui/canvas-navigation.md section 6b). A percentage, `%` optional, with a decimal point, or a decimal comma
 * followed by one or two digits (so `1,600` isn't read as 1.6); zero is rejected. Not clamped: applying it does that.
 */
export function parseZoom(text: string): number | null {
  const match = /^\s*(\d+(?:\.\d*)?|\.\d+|\d*,\d{1,2})\s*%?\s*$/.exec(text);
  if (match === null) {
    return null;
  }
  const percent = Number(match[1]!.replace(',', '.'));
  return percent > 0 ? percent / 100 : null;
}

/** The zoom as the app bar shows it: whole percents, and one decimal below 10% (`2.5%`, `6.3%`, `150%`). */
export function formatZoom(zoom: number): string {
  const percent = zoom * 100;
  if (percent < 10) {
    return `${Number(percent.toFixed(1))}%`;
  }
  return `${Math.round(percent)}%`;
}
