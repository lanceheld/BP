/** A flattened run of points in a node's local space. */
export interface Contour {
  /** x0, y0, x1, y1, … */
  readonly points: Float64Array;
  readonly closed: boolean;
}

/** One or more contours; the common form bounds and hit tests work on. */
export interface Outline {
  readonly contours: readonly Contour[];
}
