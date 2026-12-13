/** Canvas chrome colors. A dark theme swaps these tokens, not the draw code. */
export const PASTEBOARD_COLOR = '#e5e5e5ff';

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
/** Selected artboard's title. Matched by eye; becomes the selection accent token once #9 defines it. */
export const ARTBOARD_TITLE_COLOR_SELECTED = '#1473e6ff';
/** CSS px from the artboard's left edge to the text's left edge (flush). Matched by eye. */
export const ARTBOARD_TITLE_OFFSET_X = 0;
/** CSS px from the artboard's top edge up to the title's alphabetic baseline. Matched by eye. */
export const ARTBOARD_TITLE_GAP = 6;
/** Titles of artboards narrower than this on screen (CSS px) are hidden. Matched by eye. */
export const ARTBOARD_TITLE_MIN_WIDTH = 24;
/** CSS px the hit region extends past the text on the left, right and top. Decision. */
export const ARTBOARD_TITLE_HIT_PAD = 2;
