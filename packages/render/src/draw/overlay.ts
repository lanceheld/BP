import type { BpDocument, Id, NodeId } from '@bp/model';
import { scale, type Rect } from '../matrix';
import type { Point } from '../viewport';
import type { DrawBackend, FrameInfo, RGBA } from './backend';
import { parseColor } from './paint';
import {
  ARTBOARD_TITLE_COLOR,
  ARTBOARD_TITLE_COLOR_HOVER,
  ARTBOARD_TITLE_COLOR_SELECTED,
  ARTBOARD_TITLE_FONT_SIZE,
  ARTBOARD_TITLE_GAP,
  ARTBOARD_TITLE_HIT_PAD,
  ARTBOARD_TITLE_MIN_WIDTH,
  ARTBOARD_TITLE_OFFSET_X,
} from './theme';

// The screen-space overlay pass (ADR 0007): everything here is in CSS px and carries no CanvasKit types, so it is
// unit-tested with a fake font. Slice 3c adds selection chrome, handles and guides on top of the titles.

/** Glyph metrics in CSS px at the title size (ADR 0007 \u00A74). */
export interface OverlayFont {
  /** One advance per code point of `text` (a missing glyph measures as `.notdef`). */
  advances(text: string): ArrayLike<number>;
}

/** How a title is drawn. Only `default` is used until the selection tool (#9) reports hover and selection. */
export type TitleState = 'default' | 'hover' | 'selected';

export interface ArtboardTitle {
  readonly id: NodeId;
  /** Sanitized, possibly ending in "…". */
  readonly text: string;
  /** CSS px: the text's left edge, on the device pixel grid. */
  readonly x: number;
  /** CSS px: the alphabetic baseline, on the device pixel grid. */
  readonly baseline: number;
  /** CSS px: the drawn text's advance width. */
  readonly width: number;
  /** CSS px: the hit region, from the padded text box down to the artboard's top edge. */
  readonly box: Rect;
  readonly state: TitleState;
}

export interface OverlayInput {
  readonly doc: BpDocument | null;
  readonly pageId: Id;
  readonly frame: FrameInfo;
  /** `null` while the chrome font isn't loaded: titles are skipped. */
  readonly font: OverlayFont | null;
  /** Hover and selection state per artboard; absent ones are `default`. Nothing sets it until #9. */
  readonly titleStates?: ReadonlyMap<NodeId, TitleState>;
  // 3c adds selection, hover, guides and tool chrome here. It's an object so call sites don't change.
}

/** What a screen point hits in the overlay. 3c adds handle kinds. */
export type OverlayHit = { readonly kind: 'artboardTitle'; readonly id: NodeId };

const ELLIPSIS = '\u2026';
/** Longer names are cut before measuring, so a huge name in an untrusted file costs nothing per frame. */
export const MAX_TITLE_CODE_POINTS = 256;
/** Code units looked at before cleaning; enough for 256 code points even when every one is a surrogate pair. */
const MAX_RAW_CODE_UNITS = 4 * MAX_TITLE_CODE_POINTS;
/** The string caches are cleared when they grow past this many entries. */
const CACHE_LIMIT = 2048;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
// oxlint-disable-next-line no-control-regex -- replacing control characters is the point
const CONTROLS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
const SPACES = / {2,}/g;

const sanitized = new Map<string, string>();

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= CACHE_LIMIT) {
    cache.clear();
  }
  cache.set(key, value);
  return value;
}

/**
 * An artboard name as one safe line (ADR 0007 §7): at most 256 code points (a cut name ends in "…"), lone surrogates
 * as U+FFFD, no bidi controls, controls and line breaks as spaces, runs of spaces collapsed, trimmed.
 */
export function sanitizeTitle(name: string): string {
  const hit = sanitized.get(name);
  if (hit !== undefined) {
    return hit;
  }
  let cut = name.length > MAX_RAW_CODE_UNITS;
  let text = (cut ? name.slice(0, MAX_RAW_CODE_UNITS) : name)
    .replace(LONE_SURROGATE, '\uFFFD')
    .replace(BIDI_CONTROLS, '')
    .replace(CONTROLS, ' ')
    .replace(SPACES, ' ')
    .trim();
  const points = Array.from(text);
  if (points.length > MAX_TITLE_CODE_POINTS) {
    text = points.slice(0, MAX_TITLE_CODE_POINTS).join('').trimEnd();
    cut = true;
  }
  if (cut && text !== '') {
    text += ELLIPSIS;
  }
  return remember(sanitized, name, text);
}

/** For each grapheme cluster, its end as [code unit offset, code point index], flattened. */
type Clusters = Int32Array;

const clusterCache = new Map<string, Clusters>();
let segmenter: Intl.Segmenter | null | undefined;

const JOINER = '\u200D';
const MARK = /^\p{M}$/u;

/** Cluster ends where the title may be cut: grapheme boundaries (code points with no mark or joiner as a fallback). */
function clustersOf(text: string): Clusters {
  const hit = clusterCache.get(text);
  if (hit !== undefined) {
    return hit;
  }
  if (segmenter === undefined) {
    segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
  }
  const ends: number[] = [];
  let cu = 0;
  let cp = 0;
  if (segmenter !== null) {
    for (const { segment } of segmenter.segment(text)) {
      cu += segment.length;
      for (let i = 0; i < segment.length; i += 1) {
        const unit = segment.charCodeAt(i);
        const prev = i === 0 ? 0 : segment.charCodeAt(i - 1);
        // A low surrogate after a high one continues the code point the high one started.
        if (!(unit >= 0xdc00 && unit <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff)) {
          cp += 1;
        }
      }
      ends.push(cu, cp);
    }
  } else {
    let prev = '';
    for (const ch of text) {
      if (cp > 0 && !MARK.test(ch) && ch !== JOINER && prev !== JOINER) {
        ends.push(cu, cp);
      }
      cu += ch.length;
      cp += 1;
      prev = ch;
    }
    if (cp > 0) {
      ends.push(cu, cp);
    }
  }
  return remember(clusterCache, text, Int32Array.from(ends));
}

/** Test seam: forget the segmenter so a test can run the fallback. */
export function resetTitleCaches(useSegmenter = true): void {
  sanitized.clear();
  clusterCache.clear();
  segmenter = useSegmenter ? undefined : null;
}

/**
 * Fits `text` into `maxWidth` CSS px: the full text if it fits, else the longest prefix of whole grapheme clusters,
 * trailing spaces trimmed, plus "…". `null` when not even one cluster and the ellipsis fit (UI/UX: no bare "…").
 */
export function truncateTitle(
  text: string,
  maxWidth: number,
  font: OverlayFont,
): { readonly text: string; readonly width: number } | null {
  if (text === '' || !(maxWidth > 0)) {
    return null;
  }
  const adv = font.advances(text);
  let total = 0;
  for (let i = 0; i < adv.length; i += 1) {
    total += adv[i] as number;
  }
  if (total <= maxWidth) {
    return { text, width: total };
  }
  const ellipsis = font.advances(ELLIPSIS)[0] ?? 0;
  const clusters = clustersOf(text);
  // Prefix widths only grow, so a shorter prefix plus the ellipsis also fits (no float surprises when trimming).
  const prefix: number[] = [];
  let width = 0;
  let cp = 0;
  for (let k = 0; k < clusters.length; k += 2) {
    const end = clusters[k + 1] as number;
    let w = width;
    for (; cp < end; cp += 1) {
      w += adv[cp] ?? 0;
    }
    if (w + ellipsis > maxWidth) {
      break;
    }
    width = w;
    prefix.push(w);
  }
  let last = prefix.length - 1;
  while (last >= 0 && text.slice(last === 0 ? 0 : (clusters[2 * last - 2] as number), clusters[2 * last]) === ' ') {
    last -= 1;
  }
  if (last < 0) {
    return null;
  }
  return { text: text.slice(0, clusters[2 * last]) + ELLIPSIS, width: (prefix[last] as number) + ellipsis };
}

/** Rounds a CSS-px coordinate to the device pixel grid, so text is crisp. */
function snap(v: number, dpr: number): number {
  return Math.round(v * dpr) / dpr;
}

/**
 * The titles a frame shows, in z-order (ADR 0007 \u00A74, UI/UX spec): visible top-level artboards with a non-empty name,
 * at least {@link ARTBOARD_TITLE_MIN_WIDTH} wide on screen, whose title strip is on the canvas. Each sits flush with
 * its artboard's left edge, baseline {@link ARTBOARD_TITLE_GAP} above its top edge, truncated to its screen width.
 */
export function layoutArtboardTitles(
  doc: BpDocument,
  pageId: Id,
  frame: FrameInfo,
  font: OverlayFont,
  states?: ReadonlyMap<NodeId, TitleState>,
): ArtboardTitle[] {
  const page = doc.pages.find((p) => p.id === pageId);
  const out: ArtboardTitle[] = [];
  if (page === undefined) {
    return out;
  }
  const { viewport: v, dpr, cssWidth, cssHeight } = frame;
  for (const id of page.children) {
    const node = doc.nodes[id];
    if (node === undefined || node.type !== 'artboard' || !node.visible) {
      continue;
    }
    // The bounding box of the transformed artboard (only translated in practice); the text always stays upright.
    const [a, b, c, d, e, f] = node.transform;
    const w = node.width;
    const h = node.height;
    const docX = e + Math.min(0, a * w) + Math.min(0, c * h);
    const docY = f + Math.min(0, b * w) + Math.min(0, d * h);
    const width = (Math.abs(a * w) + Math.abs(c * h)) * v.zoom;
    if (!(width >= ARTBOARD_TITLE_MIN_WIDTH)) {
      continue;
    }
    const edge = snap(docY * v.zoom + v.panY, dpr);
    const x = snap(docX * v.zoom + v.panX + ARTBOARD_TITLE_OFFSET_X, dpr);
    const baseline = edge - ARTBOARD_TITLE_GAP;
    const top = baseline - ARTBOARD_TITLE_FONT_SIZE - ARTBOARD_TITLE_HIT_PAD;
    // Cull with the widest the title could be, before measuring.
    if (
      edge < 0 ||
      top > cssHeight ||
      x - ARTBOARD_TITLE_HIT_PAD > cssWidth ||
      x + width + ARTBOARD_TITLE_HIT_PAD < 0
    ) {
      continue;
    }
    const text = sanitizeTitle(node.name);
    const fit = text === '' ? null : truncateTitle(text, width, font);
    if (fit === null) {
      continue;
    }
    out.push({
      id,
      text: fit.text,
      x,
      baseline,
      width: fit.width,
      box: { x: x - ARTBOARD_TITLE_HIT_PAD, y: top, width: fit.width + 2 * ARTBOARD_TITLE_HIT_PAD, height: edge - top },
      state: states?.get(id) ?? 'default',
    });
  }
  return out;
}

const TITLE_COLORS: Readonly<Record<TitleState, RGBA>> = {
  default: parseColor(ARTBOARD_TITLE_COLOR),
  hover: parseColor(ARTBOARD_TITLE_COLOR_HOVER),
  selected: parseColor(ARTBOARD_TITLE_COLOR_SELECTED),
};

const NO_TITLES: readonly ArtboardTitle[] = Object.freeze([]);

/**
 * The screen-space overlay pass, drawn after the document in CSS-px space (`scale(dpr)`, no viewport). Titles are
 * the bottom sub-pass; 3c draws selection, handles and guides after them in the same block. Returns the titles it
 * drew, which hit testing uses so the clickable area matches the pixels.
 */
export function drawOverlay(backend: DrawBackend, input: OverlayInput): readonly ArtboardTitle[] {
  if (input.doc === null || input.font === null) {
    return NO_TITLES;
  }
  const titles = layoutArtboardTitles(input.doc, input.pageId, input.frame, input.font, input.titleStates);
  if (titles.length === 0) {
    return NO_TITLES;
  }
  backend.save();
  backend.concat(scale(input.frame.dpr));
  for (const t of titles) {
    backend.drawText({ text: t.text, x: t.x, baseline: t.baseline, color: TITLE_COLORS[t.state] });
  }
  backend.restore();
  return titles;
}

/** The topmost title whose hit region contains `point` (CSS px). The artboard's top edge row isn't a title hit. */
export function hitTestOverlay(titles: readonly ArtboardTitle[], point: Point): OverlayHit | null {
  for (let i = titles.length - 1; i >= 0; i -= 1) {
    const { box, id } = titles[i] as ArtboardTitle;
    if (point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height) {
      return { kind: 'artboardTitle', id };
    }
  }
  return null;
}
