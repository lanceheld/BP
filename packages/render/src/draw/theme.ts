/** Canvas chrome colors. A dark theme swaps these tokens, not the draw code. */
export const PASTEBOARD_COLOR = '#e5e5e5ff';

// ---- Selection chrome (ADR 0008, UI/UX spec for #7 slice 3c). Values by observation, not measured: retune here. ----

/** The selection accent: box, per-item outlines, handle stroke and the selected artboard title. */
export const SELECTION_COLOR = '#1473e6ff';
/** CSS px. The bounding box (single or union). */
export const SELECTION_STROKE_WIDTH = 1;
/** CSS px. The thin per-item outlines of a multi-selection. */
export const SELECTION_ITEM_STROKE_WIDTH = 1;
/** 0..1, multiplied into the per-item outline color. */
export const SELECTION_ITEM_ALPHA = 1;
/** CSS px. A box smaller than this on screen is drawn at this size, so a tiny selection never vanishes. */
export const SELECTION_MIN_BOX = 1;
/** CSS px. */
export const HOVER_STROKE_WIDTH = 1;
export const HOVER_COLOR = '#1473e6ff';
/** CSS px, outer size including the stroke. */
export const HANDLE_SIZE = 8;
export const HANDLE_FILL = '#ffffffff';
export const HANDLE_STROKE = '#1473e6ff';
/** CSS px, inside the outer size. */
export const HANDLE_STROKE_WIDTH = 1;
/** CSS px square centered on the handle; not drawn. */
export const HANDLE_HIT_SIZE = 12;
/** CSS px the hit square reaches past the drawn handle on each side. */
export const HANDLE_HIT_SLOP = (HANDLE_HIT_SIZE - HANDLE_SIZE) / 2;
/** CSS px. An edge handle shows only when its edge is at least this long on screen. */
export const HANDLE_MIN_BOX = 24;
/** CSS px. When both sides are shorter than this, no handles are drawn or hit. */
export const HANDLE_ALL_MIN_BOX = 16;

// ---- Grids and guides (ADR 0009, UI/UX spec for #7 slice 3d). Values by observation, not measured: retune here. ----

/** Ruler guides, page and artboard alike (one color unless UI/UX asks for two). */
export const GUIDE_COLOR = '#00b8c8ff';
/** CSS px. Drawn as `max(1, round(width × DPR))` whole device pixels, snapped like the selection box (ADR 0008 §4). */
export const GUIDE_STROKE_WIDTH = 1;
/** CSS px. Square-grid lines, snapped like guides. */
export const SQUARE_GRID_STROKE_WIDTH = 1;
/** CSS px. Square-grid cells smaller than this on screen draw only every 2^k-th line, so the grid stays readable. */
export const SQUARE_GRID_MIN_CELL = 8;
/** CSS px. Square-grid cells smaller than this on screen hide the grid: thinning would need a step past 64. */
export const SQUARE_GRID_HIDE_CELL = SQUARE_GRID_MIN_CELL / 64;
/**
 * Seed values for a newly turned-on grid (factories and `gridDefaults`, the tools' job). The renderer always draws
 * the colors and sizes stored in the model, never these.
 */
export const LAYOUT_GRID_DEFAULT_COLOR = '#ff4d6d2e';
/** Column count. */
export const LAYOUT_GRID_DEFAULT_COLUMNS = 12;
/** Document units. */
export const LAYOUT_GRID_DEFAULT_GUTTER = 20;
/** Document units, on every side. */
export const LAYOUT_GRID_DEFAULT_MARGIN = 20;
/** Faint black (8% alpha) so the grid reads on light and dark artboards without competing with content. */
export const SQUARE_GRID_DEFAULT_COLOR = '#00000014';
/** Document units. */
export const SQUARE_GRID_DEFAULT_SIZE = 8;

// ---- Prototype wires (ADR 0010, UI/UX spec for #7 slice 3e). Values by observation, not measured: verify against XD and retune here. ----

/** Wire curve, arrowhead and start dot fill: the selection accent. */
export const WIRE_COLOR = '#1473e6ff';
/** CSS px. A wire that is not selected (only seen in `'all'` mode). */
export const WIRE_WIDTH = 2;
/** CSS px. A wire whose source is selected (or inside a selected artboard). */
export const WIRE_WIDTH_SELECTED = 3;
/**
 * 0..1, multiplied into the color of wires that are not selected. WCAG contrast of WIRE_COLOR at this alpha over the
 * pasteboard (#e5e5e5): 3.19:1 at 0.9 (0.85 gives 2.99:1, 0.75 gives 2.60:1; full alpha is 3.61:1).
 */
export const WIRE_ALPHA_DIM = 0.9;
/** CSS px, along the curve's end. The tip touches the destination's left edge. */
export const WIRE_ARROW_SIZE = 8;
/** CSS px, the arrowhead's base. */
export const WIRE_ARROW_WIDTH = 8;
/** CSS px. The dot on the source's right edge, drawn only on selected-style wires. */
export const WIRE_START_DOT_RADIUS = 4;
export const WIRE_START_FILL = WIRE_COLOR;
export const WIRE_START_STROKE = '#ffffffff';
/** CSS px. */
export const WIRE_START_STROKE_WIDTH = 1;
/** CSS px below the destination artboard's top edge where the arrow lands (clamped to half its height). Verify against XD. */
export const WIRE_END_INSET = 40;
/** CSS px. The curve's horizontal handle length is clamped to this range (a wider curve is a gentler S). Verify against XD. */
export const WIRE_MIN_TANGENT = 40;
export const WIRE_MAX_TANGENT = 200;
// Reserved for the flow-start and home markers (ADR 0010 §6): FLOW_START_*, not defined yet.

// ---- Artboard titles (ADR 0007, UI/UX spec for #7 slice 3b) ----
// No XD captures were available: every value below is matched by eye, not measured, and may be retuned after a
// side-by-side check. Only these tokens change then, not the draw code.

/** The bundled chrome font's family (Source Sans 3, OFL-1.1). Decision, not by eye. */
export const ARTBOARD_TITLE_FONT_FAMILY = 'Source Sans 3';
/** Regular. Matched by eye. Selected titles keep this weight (no layout shift), only the color changes. */
export const ARTBOARD_TITLE_FONT_WEIGHT = 400;
/** CSS px, the same at every zoom (device px = size × DPR). Matched by eye. */
export const ARTBOARD_TITLE_FONT_SIZE = 12;
/** Mid gray, about 4.6:1 on the pasteboard (WCAG AA for small text). Matched by eye. */
export const ARTBOARD_TITLE_COLOR = '#6e6e6eff';
/** Hovered title. Matched by eye; drawn once the selection tool (#9) reports hover. */
export const ARTBOARD_TITLE_COLOR_HOVER = '#2c2c2cff';
/** Selected artboard's title: the selection accent. */
export const ARTBOARD_TITLE_COLOR_SELECTED = SELECTION_COLOR;
/** CSS px from the artboard's left edge to the text's left edge (flush). Matched by eye. */
export const ARTBOARD_TITLE_OFFSET_X = 0;
/** CSS px from the artboard's top edge up to the title's alphabetic baseline. Matched by eye. */
export const ARTBOARD_TITLE_GAP = 6;
/** Titles of artboards narrower than this on screen (CSS px) are hidden. Matched by eye. */
export const ARTBOARD_TITLE_MIN_WIDTH = 24;
/** CSS px the hit region extends past the text on the left, right and top. Decision. */
export const ARTBOARD_TITLE_HIT_PAD = 2;
