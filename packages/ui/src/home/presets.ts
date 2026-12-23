// The Home screen's artboard sizes and the document each makes (docs/ui/home-screen.md sections 4, 5 and 7). No React.
import { createDocument, createNode, type BpDocument } from '@bp/model';

/** What a new artboard is made with. */
export interface ArtboardSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
}

export interface Preset extends ArtboardSpec {
  readonly id: 'iphone' | 'android' | 'web1920' | 'ipad';
  /** The tile's label. `name` is the artboard's. */
  readonly label: string;
}

/** The one list of presets, so that a size is corrected in one place. */
export const PRESETS: readonly Preset[] = [
  { id: 'iphone', label: 'iPhone', width: 375, height: 812, name: 'iPhone – 1' },
  { id: 'android', label: 'Android', width: 360, height: 640, name: 'Android – 1' },
  { id: 'web1920', label: 'Web 1920', width: 1920, height: 1080, name: 'Web 1920 – 1' },
  { id: 'ipad', label: 'iPad', width: 768, height: 1024, name: 'iPad – 1' },
];

export const CUSTOM_ARTBOARD_NAME = 'Custom Size – 1';
export const CUSTOM_DEFAULTS = { width: '1280', height: '800' } as const;
export const MIN_ARTBOARD_SIZE = 1;
export const MAX_ARTBOARD_SIZE = 16384;

export type SizeProblem = 'empty' | 'notWhole' | 'outOfRange';

export type ParsedSize =
  { readonly value: number; readonly problem: null } | { readonly value: null; readonly problem: SizeProblem };

/** A typed width or height: digits only, spaces around them ignored. Never clamped or rewritten. */
export function parseSize(text: string): ParsedSize {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { value: null, problem: 'empty' };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return { value: null, problem: 'notWhole' };
  }
  const value = Number(trimmed);
  return value >= MIN_ARTBOARD_SIZE && value <= MAX_ARTBOARD_SIZE
    ? { value, problem: null }
    : { value: null, problem: 'outOfRange' };
}

/** A new document: one page with one artboard of `spec` at 0, 0, everything else at the model's defaults. */
export function createArtboardDocument({ name, width, height }: ArtboardSpec): BpDocument {
  const document = createDocument();
  const artboard = createNode('artboard', { name, width, height });
  document.nodes[artboard.id] = artboard;
  document.pages[0]!.children.push(artboard.id);
  return document;
}
