import type { CanvasKit, Font, Typeface } from 'canvaskit-wasm';
import type { OverlayFont } from '../draw/overlay';
import { ARTBOARD_TITLE_FONT_SIZE } from '../draw/theme';

interface Shaped {
  readonly glyphs: Uint16Array;
  readonly advances: Float32Array;
}

/** Measured strings beyond this many are forgotten (they're JS memory; the blobs are bounded by the backend). */
const MEASURE_CACHE_LIMIT = 2048;

/**
 * The bundled chrome font (Source Sans 3 Regular) at the title size, for canvas chrome only (ADR 0007 §3). Text nodes
 * use Paragraph. Glyph IDs and advances are cached per string, so the drawn blob uses exactly the measured glyphs.
 * The typeface is CPU-side, so it survives a WebGL context loss.
 */
export class ChromeFont implements OverlayFont {
  private readonly shaped = new Map<string, Shaped>();
  private disposed = false;

  private constructor(
    private readonly typeface: Typeface,
    readonly font: Font,
  ) {}

  /** Parses font bytes; `null` when CanvasKit can't read them. */
  static fromData(ck: CanvasKit, data: ArrayBuffer, size: number = ARTBOARD_TITLE_FONT_SIZE): ChromeFont | null {
    const typeface = ck.Typeface.MakeTypefaceFromData(data);
    if (typeface === null) {
      return null;
    }
    const font = new ck.Font(typeface, size);
    // Grayscale AA (LCD AA can't work on an overlay), subpixel positions, so advances stay linear in size.
    font.setEdging(ck.FontEdging.AntiAlias);
    font.setSubpixel(true);
    font.setHinting(ck.FontHinting.Slight);
    return new ChromeFont(typeface, font);
  }

  advances(text: string): Float32Array {
    return this.shape(text).advances;
  }

  /** One glyph ID per code point; 0 (`.notdef`) for characters the font lacks. */
  glyphs(text: string): Uint16Array {
    return this.shape(text).glyphs;
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.shaped.clear();
      this.font.delete();
      this.typeface.delete();
    }
  }

  private shape(text: string): Shaped {
    let s = this.shaped.get(text);
    if (s === undefined) {
      const glyphs = Uint16Array.from(this.font.getGlyphIDs(text));
      s = { glyphs, advances: Float32Array.from(this.font.getGlyphWidths(glyphs)) };
      if (this.shaped.size >= MEASURE_CACHE_LIMIT) {
        this.shaped.clear();
      }
      this.shaped.set(text, s);
    }
    return s;
  }
}
