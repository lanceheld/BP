import {
  solidPaint,
  solidStroke,
  type BlendMode,
  type BpDocument,
  type Effect,
  type Guide,
  type Interaction,
  type LayoutGrid,
  type Paint,
  type SquareGrid,
  type Stroke,
} from '@bp/model';
import type { ViewOptions } from '../draw/grids';
import { LAYOUT_GRID_DEFAULT_COLOR, SQUARE_GRID_DEFAULT_COLOR } from '../draw/theme';
import { multiply, rotate, translate } from '../matrix';
import type { Viewport } from '../viewport';
import { makeDoc, type TestDoc } from '../test-helpers';

/** One golden image: a document drawn at `width` x `height` CSS px (96 x 96 by default), by default at zoom 1 and DPR 1. */
export interface GoldenCase {
  /** The file name in `goldens/` without `.png`. */
  readonly name: string;
  readonly width?: number;
  readonly height?: number;
  /** Draw the screen-space overlay (artboard titles, bundled font) too. Off by default, so older cases don't change. */
  readonly overlay?: boolean;
  /** Selection and hover for the overlay (ADR 0008). Implies `overlay`. Default none, so older cases don't change. */
  readonly overlayState?: { readonly selection: readonly string[]; readonly hoverId?: string | null };
  /** Grid and guide view options (ADR 0009), merged over the defaults (all on). Implies `overlay`. Default none. */
  readonly viewOptions?: Partial<ViewOptions>;
  /** Device pixel ratio; the image is (width × dpr) x (height × dpr) pixels. Default 1. */
  readonly dpr?: number;
  /** Default: zoom 1, no pan. */
  readonly viewport?: Viewport;
  build(): BpDocument;
  /** pixelmatch color distance, 0..1 (default 0.05). An override needs a comment saying why. */
  readonly threshold?: number;
  /** Pixels allowed to differ (default 0). An override needs a comment saying why. */
  readonly maxDiffPixels?: number;
}

// ---- Small builders: everything has fixed ids and no images, and text only comes from the bundled font, so renders
// are reproducible. ----

const RED = '#e03030ff';
const BLUE = '#2060e0ff';
const GREEN = '#30a050ff';
const YELLOW = '#f0c020ff';
const NAVY = '#102060ff';
const WHITE = '#ffffffff';

const fills = (...colors: string[]): Paint[] => colors.map((c) => solidPaint(c));

function line(color: string, width: number, p: Partial<Stroke> = {}): Stroke {
  return { ...solidStroke(color, width), align: 'center', ...p };
}

const linear = (...colors: string[]): Paint => ({
  type: 'linear',
  visible: true,
  start: [0, 0],
  end: [1, 1],
  stops: colors.map((color, i) => ({ offset: i / (colors.length - 1), color })),
});

interface ShadowProps {
  color?: string;
  x?: number;
  y?: number;
  blur?: number;
}

const shadow = (p: ShadowProps = {}): Effect => ({
  type: 'dropShadow',
  visible: true,
  color: '#000000a0',
  x: 4,
  y: 6,
  blur: 12,
  ...p,
});
const innerShadow = (p: ShadowProps = {}): Effect => ({
  type: 'innerShadow',
  visible: true,
  color: '#000000a0',
  x: 4,
  y: 6,
  blur: 12,
  ...p,
});

/** Rotates around the center of a `w` x `h` box whose top-left is at `(x, y)`. */
function rotated(x: number, y: number, w: number, h: number, radians: number) {
  return multiply(translate(x + w / 2, y + h / 2), multiply(rotate(radians), translate(-w / 2, -h / 2)));
}

/** A white artboard for the effect and blend cases, so shadows and blends have something to land on. */
function artboard(t: TestDoc, width = 96, height = 96, id = 'board'): void {
  t.add('artboard', id, { width, height, fills: fills(WHITE), strokes: [] });
}

function rect(
  t: TestDoc,
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  props: Record<string, unknown> = {},
  parent?: string,
): void {
  t.add(
    'rectangle',
    id,
    { width, height, transform: [1, 0, 0, 1, x, y], fills: fills(BLUE), strokes: [], ...props } as never,
    parent,
  );
}

function ellipse(
  t: TestDoc,
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  props: Record<string, unknown> = {},
  parent?: string,
): void {
  t.add(
    'ellipse',
    id,
    { width, height, transform: [1, 0, 0, 1, x, y], fills: fills(BLUE), strokes: [], ...props } as never,
    parent,
  );
}

const one = (build: (t: TestDoc) => void) => (): BpDocument => {
  const t = makeDoc();
  build(t);
  return t.doc;
};

// ---- Node types drawn today ----

const NODES: GoldenCase[] = [
  { name: 'node-rectangle', build: one((t) => rect(t, 'r', 12, 12, 72, 72, { fills: fills(BLUE) })) },
  {
    name: 'node-rectangle-rounded',
    build: one((t) =>
      rect(t, 'r', 12, 12, 72, 72, {
        cornerRadius: [4, 16, 28, 0],
        fills: fills(GREEN),
        strokes: [line(NAVY, 3)],
      }),
    ),
  },
  {
    name: 'node-ellipse',
    build: one((t) => ellipse(t, 'e', 8, 20, 80, 56, { fills: fills(YELLOW), strokes: [line(NAVY, 4)] })),
  },
  {
    name: 'node-polygon',
    build: one((t) => {
      t.add('polygon', 'tri', {
        width: 44,
        height: 44,
        sides: 3,
        transform: [1, 0, 0, 1, 2, 26],
        fills: fills(RED),
        strokes: [],
      });
      t.add('polygon', 'star', {
        width: 44,
        height: 44,
        sides: 5,
        starRatio: 0.45,
        transform: [1, 0, 0, 1, 50, 26],
        fills: fills(YELLOW),
        strokes: [line(NAVY, 2)],
      });
    }),
  },
  {
    name: 'node-line',
    build: one((t) => {
      t.add('line', 'a', {
        x1: 14,
        y1: 20,
        x2: 82,
        y2: 30,
        strokes: [line(RED, 10, { cap: 'round' })],
      });
      t.add('line', 'b', { x1: 14, y1: 60, x2: 82, y2: 76, strokes: [line(NAVY, 6, { cap: 'square' })] });
    }),
  },
  {
    name: 'node-path',
    build: one((t) =>
      t.add('path', 'p', {
        d: 'M 6 6 L 56 6 L 56 56 L 6 56 Z M 18 18 L 44 18 L 44 44 L 18 44 Z M 12 90 C 30 60 50 100 88 66',
        fillRule: 'evenodd',
        fills: fills(GREEN),
        strokes: [line(NAVY, 3, { cap: 'round' })],
      }),
    ),
  },
  {
    name: 'node-group-opacity',
    build: one((t) => {
      t.add('group', 'g', { opacity: 0.5 });
      rect(t, 'a', 10, 14, 50, 50, { fills: fills(RED) }, 'g');
      rect(t, 'b', 36, 32, 50, 50, { fills: fills(BLUE) }, 'g');
    }),
  },
  {
    name: 'node-group-masked',
    build: one((t) => {
      t.add('group', 'g', { maskId: 'm' });
      ellipse(t, 'm', 16, 16, 64, 64, {}, 'g');
      rect(t, 'a', 0, 0, 96, 48, { fills: fills(RED) }, 'g');
      rect(t, 'b', 0, 48, 96, 48, { fills: fills(BLUE) }, 'g');
    }),
  },
  {
    name: 'node-artboard-clip',
    build: one((t) => {
      t.add('artboard', 'ab', { width: 64, height: 64, transform: [1, 0, 0, 1, 16, 16], fills: fills('#fff4c0ff') });
      rect(t, 'r', 30, 30, 60, 60, { fills: fills(RED) }, 'ab');
    }),
  },
  {
    name: 'node-artboard-noclip',
    build: one((t) => {
      t.add('artboard', 'ab', {
        width: 64,
        height: 64,
        clipContent: false,
        transform: [1, 0, 0, 1, 16, 16],
        fills: fills('#fff4c0ff'),
      });
      rect(t, 'r', 30, 30, 60, 60, { fills: fills(RED) }, 'ab');
    }),
  },
  {
    name: 'node-scroll-group',
    build: one((t) => {
      t.add('scrollGroup', 's', { viewport: { x: 16, y: 16, width: 64, height: 64 } });
      rect(t, 'r', 0, 30, 96, 30, { fills: fills(GREEN) }, 's');
      ellipse(t, 'e', 40, 40, 80, 80, { fills: fills(YELLOW) }, 's');
    }),
  },
  {
    name: 'node-repeat-grid',
    build: one((t) => {
      rect(t, 'cell', 0, 0, 22, 22, { fills: fills(RED), cornerRadius: [6, 6, 6, 6] });
      t.doc.pages[0]?.children.splice(0);
      t.add('repeatGrid', 'grid', {
        children: ['cell'],
        width: 78,
        height: 50,
        columns: 3,
        rows: 2,
        colGap: 6,
        rowGap: 6,
        transform: [1, 0, 0, 1, 9, 23],
      });
    }),
  },
  {
    name: 'node-symbol-instance',
    build: one((t) => {
      t.add('symbolInstance', 'inst', { masterId: 'm', stateId: 's', transform: [1, 0, 0, 1, 10, 10] });
      rect(t, 'a', 0, 0, 50, 50, { fills: fills(GREEN) }, 'inst');
      ellipse(t, 'b', 24, 24, 50, 50, { fills: fills(YELLOW) }, 'inst');
    }),
  },
];

// ---- Fill types drawn ----

const FILLS: GoldenCase[] = [
  { name: 'fill-solid', build: one((t) => rect(t, 'r', 12, 12, 72, 72, { fills: fills(GREEN) })) },
  {
    name: 'fill-linear',
    build: one((t) => rect(t, 'r', 12, 12, 72, 72, { fills: [linear(RED, YELLOW, BLUE)] })),
  },
  {
    name: 'fill-radial',
    build: one((t) =>
      rect(t, 'r', 6, 22, 84, 52, {
        fills: [
          {
            type: 'radial',
            visible: true,
            center: [0.5, 0.5],
            radius: [0.5, 0.5],
            stops: [
              { offset: 0, color: WHITE },
              { offset: 1, color: BLUE },
            ],
          },
        ],
      }),
    ),
  },
  {
    name: 'fill-stacked',
    build: one((t) => rect(t, 'r', 12, 12, 72, 72, { fills: fills('#e03030c0', '#30a050a0', '#2060e080') })),
  },
  {
    name: 'fill-hidden',
    build: one((t) => {
      rect(t, 'hidden', 4, 20, 40, 56, { fills: [{ ...solidPaint(RED), visible: false }] });
      rect(t, 'shown', 52, 20, 40, 56, { fills: [{ ...solidPaint(RED), visible: false }, solidPaint(GREEN)] });
    }),
  },
];

// ---- Strokes ----

const roundedBox = (align: 'inside' | 'center' | 'outside', radius: number) =>
  one((t) =>
    rect(t, 'r', 20, 20, 56, 56, {
      cornerRadius: [radius, radius, radius, radius],
      fills: fills(YELLOW),
      strokes: [line(NAVY, 12, { align })],
    }),
  );

const STROKES: GoldenCase[] = [
  { name: 'stroke-inside', build: roundedBox('inside', 0) },
  { name: 'stroke-center', build: roundedBox('center', 0) },
  { name: 'stroke-outside', build: roundedBox('outside', 14) },
  {
    name: 'stroke-open-path',
    build: one((t) =>
      t.add('path', 'p', {
        d: 'M 10 80 C 20 10 50 10 56 50 S 80 90 88 20',
        fills: [],
        strokes: [line(RED, 8, { cap: 'round', join: 'round' })],
      }),
    ),
  },
  {
    name: 'stroke-dash',
    build: one((t) =>
      ellipse(t, 'e', 12, 12, 72, 72, {
        fills: [],
        strokes: [line(NAVY, 4, { dash: [8, 6], dashOffset: 2, cap: 'round' })],
      }),
    ),
  },
  {
    name: 'stroke-gradient',
    build: one((t) =>
      rect(t, 'r', 16, 16, 64, 64, {
        fills: fills('#ffffffff'),
        strokes: [line('#000000ff', 12, { paint: linear(RED, BLUE) })],
      }),
    ),
  },
];

// ---- Blend modes: a gradient disc over RGB and gray ramps, so every mode gives a different image ----

const BLEND_MODES: readonly BlendMode[] = [
  'normal',
  'darken',
  'multiply',
  'colorBurn',
  'lighten',
  'screen',
  'colorDodge',
  'overlay',
  'softLight',
  'hardLight',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
];

const BOARD = { width: 160, height: 96 } as const;

function ramps(t: TestDoc): void {
  artboard(t, BOARD.width, BOARD.height);
  const rows: [string, string][] = [
    ['rr', '#ff0000ff'],
    ['rg', '#00ff00ff'],
    ['rb', '#0000ffff'],
    ['rk', '#ffffffff'],
  ];
  rows.forEach(([id, color], i) => {
    rect(
      t,
      id,
      0,
      i * 24,
      BOARD.width,
      24,
      {
        fills: [
          {
            type: 'linear',
            visible: true,
            start: [0, 0],
            end: [1, 0],
            stops: [
              { offset: 0, color: '#000000ff' },
              { offset: 1, color },
            ],
          },
        ],
      },
      'board',
    );
  });
}

const disc =
  (id: string, props: Record<string, unknown> = {}) =>
  (t: TestDoc, parent: string) =>
    ellipse(t, id, 40, 8, 80, 80, { fills: [linear('#ffcc33ff', '#aa33ccff')], ...props }, parent);

const blendCase = (name: string, build: (t: TestDoc) => void): GoldenCase => ({
  name,
  ...BOARD,
  build: one((t) => {
    ramps(t);
    build(t);
  }),
});

const BLENDS: GoldenCase[] = [
  ...BLEND_MODES.map((mode) => blendCase(`blend-${mode}`, (t) => disc('d', { blendMode: mode })(t, 'board'))),
  blendCase('blend-leaf-fill-and-stroke', (t) =>
    ellipse(
      t,
      'd',
      40,
      8,
      80,
      80,
      {
        blendMode: 'multiply',
        fills: fills('#ffcc33ff'),
        strokes: [line('#aa33ccff', 20)],
      },
      'board',
    ),
  ),
  blendCase('blend-group-multiply', (t) => {
    t.add('group', 'g', { blendMode: 'multiply' }, 'board');
    ellipse(t, 'a', 30, 10, 60, 60, { fills: fills('#ffcc33ff') }, 'g');
    ellipse(t, 'b', 70, 26, 60, 60, { fills: fills('#aa33ccff') }, 'g');
  }),
  blendCase('blend-group-normal-isolates', (t) => {
    t.add('group', 'g', { blendMode: 'normal' }, 'board');
    ellipse(t, 'a', 30, 10, 60, 60, { fills: fills('#ffcc33ff') }, 'g');
    ellipse(t, 'b', 70, 26, 60, 60, { fills: fills('#aa33ccff'), blendMode: 'multiply' }, 'g');
  }),
  blendCase('blend-group-pass-through', (t) => {
    t.add('group', 'g', { blendMode: 'passThrough' }, 'board');
    ellipse(t, 'a', 30, 10, 60, 60, { fills: fills('#ffcc33ff') }, 'g');
    ellipse(t, 'b', 70, 26, 60, 60, { fills: fills('#aa33ccff'), blendMode: 'multiply' }, 'g');
  }),
];

// ---- Effects ----

const withBoard = (build: (t: TestDoc) => void) =>
  one((t) => {
    artboard(t);
    build(t);
  });

const EFFECTS: GoldenCase[] = [
  {
    name: 'effect-drop-shadow',
    build: withBoard((t) => rect(t, 'r', 18, 18, 44, 44, { effects: [shadow()] }, 'board')),
  },
  {
    name: 'effect-drop-shadow-multiple',
    build: withBoard((t) =>
      rect(
        t,
        'r',
        26,
        26,
        44,
        44,
        {
          effects: [
            shadow({ color: '#ff0000c0', x: -8, y: -8, blur: 6 }),
            shadow({ color: '#0000ffc0', x: 8, y: 8, blur: 6 }),
          ],
        },
        'board',
      ),
    ),
  },
  {
    name: 'effect-drop-shadow-stroke-only',
    build: withBoard((t) =>
      rect(t, 'r', 20, 20, 44, 44, { fills: [], strokes: [line(RED, 6)], effects: [shadow({ blur: 8 })] }, 'board'),
    ),
  },
  {
    name: 'effect-drop-shadow-rotated',
    build: withBoard((t) =>
      rect(
        t,
        'r',
        0,
        0,
        40,
        40,
        { transform: rotated(28, 28, 40, 40, Math.PI / 6), effects: [shadow({ x: 10, y: 10, blur: 8 })] },
        'board',
      ),
    ),
  },
  {
    name: 'effect-inner-shadow',
    build: withBoard((t) =>
      rect(t, 'r', 16, 16, 64, 64, { fills: fills(YELLOW), effects: [innerShadow({ x: 4, y: 4, blur: 8 })] }, 'board'),
    ),
  },
  {
    name: 'effect-object-blur',
    build: withBoard((t) => {
      rect(
        t,
        'r',
        14,
        20,
        40,
        40,
        { fills: fills(RED), effects: [{ type: 'objectBlur', visible: true, amount: 8 }] },
        'board',
      );
      ellipse(t, 'e', 50, 40, 36, 36, { fills: fills(BLUE) }, 'board');
    }),
  },
  {
    name: 'effect-background-blur',
    build: withBoard((t) => {
      const colors = [RED, YELLOW, GREEN, BLUE, '#a030c0ff', NAVY];
      colors.forEach((c, i) => rect(t, `s${i}`, i * 16, 0, 8, 96, { fills: fills(c) }, 'board'));
      rect(
        t,
        'glass',
        20,
        20,
        56,
        56,
        {
          cornerRadius: [8, 8, 8, 8],
          fills: fills(WHITE),
          strokes: [line('#ffffffff', 2)],
          effects: [{ type: 'backgroundBlur', visible: true, amount: 10, brightness: 20, opacity: 0.5 }],
        },
        'board',
      );
    }),
  },
  {
    name: 'effect-combined',
    build: withBoard((t) =>
      rect(
        t,
        'r',
        20,
        18,
        48,
        48,
        {
          fills: fills(GREEN),
          effects: [
            innerShadow({ color: '#000000c0', x: -3, y: -3, blur: 6 }),
            { type: 'objectBlur', visible: true, amount: 3 },
            shadow({ x: 6, y: 8, blur: 10 }),
          ],
        },
        'board',
      ),
    ),
  },
  {
    name: 'effect-group-shadow',
    build: withBoard((t) => {
      t.add('group', 'g', { effects: [shadow({ x: 6, y: 6, blur: 8 })] }, 'board');
      rect(t, 'a', 14, 14, 40, 40, { fills: fills(RED) }, 'g');
      ellipse(t, 'b', 36, 34, 40, 40, { fills: fills(BLUE) }, 'g');
    }),
  },
  {
    name: 'effect-opacity',
    build: withBoard((t) => rect(t, 'r', 18, 18, 44, 44, { opacity: 0.5, effects: [shadow()] }, 'board')),
  },
  {
    name: 'effect-masked',
    build: withBoard((t) => {
      t.add('group', 'g', { maskId: 'm' }, 'board');
      ellipse(t, 'm', 10, 10, 76, 76, {}, 'g');
      rect(t, 'r', 24, 24, 56, 56, { fills: fills(YELLOW), effects: [shadow({ x: 10, y: 10, blur: 12 })] }, 'g');
    }),
  },
  {
    name: 'effect-artboard-clip',
    build: one((t) => {
      t.add('artboard', 'ab', { width: 64, height: 64, transform: [1, 0, 0, 1, 16, 16], fills: fills(WHITE) });
      rect(t, 'r', 8, 8, 36, 36, { fills: fills(RED), effects: [shadow({ x: 16, y: 16, blur: 16 })] }, 'ab');
    }),
  },
];

// ---- Artboard titles (ADR 0007): the overlay pass with the bundled Source Sans 3 ----

function titled(t: TestDoc, id: string, name: string, x: number, y: number, width: number, height: number): void {
  t.add('artboard', id, { name, width, height, transform: [1, 0, 0, 1, x, y], fills: fills(WHITE), strokes: [] });
}

const TITLE_SIZE = { width: 160, height: 64, overlay: true } as const;

const TITLES: GoldenCase[] = [
  { name: 'title-basic', ...TITLE_SIZE, build: one((t) => titled(t, 'ab', 'Artboard 1', 8, 28, 144, 30)) },
  {
    name: 'title-truncated',
    ...TITLE_SIZE,
    build: one((t) => titled(t, 'ab', 'iPhone 15 Pro Max – Home screen', 8, 28, 72, 30)),
  },
  {
    // Zoom 0.5: the text keeps its size, and the half-width artboard cuts it shorter.
    name: 'title-zoom-out',
    ...TITLE_SIZE,
    viewport: { zoom: 0.5, panX: 0, panY: 0 },
    build: one((t) => titled(t, 'ab', 'Desktop – Landing page', 16, 56, 200, 60)),
  },
  {
    name: 'title-dpr2',
    ...TITLE_SIZE,
    dpr: 2,
    build: one((t) => titled(t, 'ab', 'Artboard 1', 8, 28, 144, 30)),
  },
  {
    // Cyrillic and Vietnamese have glyphs; the CJK character draws as the .notdef box (no fallback font, ADR 0007 §7).
    name: 'title-scripts',
    ...TITLE_SIZE,
    build: one((t) => {
      titled(t, 'ru', 'Главная', 8, 28, 64, 30);
      titled(t, 'vi', 'Tiếng Việt 中', 80, 28, 72, 30);
    }),
  },
];

// ---- Selection chrome (ADR 0008, UI/UX spec 3c): boxes, handles and hover over the bundled font ----

const CHROME_SIZE = { width: 160, height: 96, overlay: true } as const;

/** A tinted rectangle on the pasteboard, so the chrome has a backdrop that isn't white. */
function chromeRect(
  t: TestDoc,
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  props: Record<string, unknown> = {},
): void {
  rect(t, id, x, y, w, h, { fills: fills(YELLOW), ...props });
}

const SELECTION: GoldenCase[] = [
  {
    name: 'sel-single',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 30, 20, 100, 56)),
  },
  {
    name: 'sel-single-dpr2',
    ...CHROME_SIZE,
    dpr: 2,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 30, 20, 100, 56)),
  },
  {
    name: 'sel-rotated-30',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 0, 0, 90, 44, { transform: rotated(35, 26, 90, 44, Math.PI / 6) })),
  },
  {
    // A quarter turn takes the axis-aligned (snapped) path.
    name: 'sel-rotated-90',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 0, 0, 90, 44, { transform: rotated(35, 26, 90, 44, Math.PI / 2) })),
  },
  {
    name: 'sel-multi',
    ...CHROME_SIZE,
    overlayState: { selection: ['a', 'b', 'c'] },
    build: one((t) => {
      chromeRect(t, 'a', 14, 18, 44, 36);
      chromeRect(t, 'b', 70, 40, 40, 40, { fills: fills(GREEN) });
      chromeRect(t, 'c', 0, 0, 30, 30, { fills: fills(RED), transform: rotated(112, 16, 30, 30, Math.PI / 5) });
    }),
  },
  {
    name: 'sel-group',
    ...CHROME_SIZE,
    overlayState: { selection: ['g'] },
    build: one((t) => {
      t.add('group', 'g');
      rect(t, 'a', 20, 20, 50, 30, { fills: fills(YELLOW) }, 'g');
      rect(t, 'b', 60, 40, 70, 36, { fills: fills(GREEN) }, 'g');
    }),
  },
  {
    // The outline sits outside the fill, and the title turns blue.
    name: 'sel-artboard',
    ...CHROME_SIZE,
    overlayState: { selection: ['ab'] },
    build: one((t) => titled(t, 'ab', 'Artboard 1', 20, 24, 120, 56)),
  },
  {
    name: 'sel-locked',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 30, 20, 100, 56, { locked: true })),
  },
  {
    // About 20 px wide: corners only.
    name: 'sel-small-edge-hidden',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 70, 20, 20, 56)),
  },
  {
    // About 10 px: the outline only.
    name: 'sel-tiny-no-handles',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 70, 40, 10, 10)),
  },
  {
    name: 'sel-offscreen-partial',
    ...CHROME_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', -30, -20, 90, 60)),
  },
  {
    name: 'hover-node',
    ...CHROME_SIZE,
    overlayState: { selection: [], hoverId: 'r' },
    build: one((t) => chromeRect(t, 'r', 30, 20, 100, 56)),
  },
  {
    name: 'hover-artboard-title',
    ...CHROME_SIZE,
    overlayState: { selection: [], hoverId: 'ab' },
    build: one((t) => titled(t, 'ab', 'Artboard 1', 20, 24, 120, 56)),
  },
  {
    // The selection wins: no hover outline on the selected node, the other one gets it.
    name: 'hover-and-selected',
    ...CHROME_SIZE,
    overlayState: { selection: ['a'], hoverId: 'a' },
    build: one((t) => {
      chromeRect(t, 'a', 14, 20, 60, 56);
      chromeRect(t, 'b', 90, 20, 56, 56, { fills: fills(GREEN) });
    }),
  },
  {
    // Zoom 0.25: the chrome stays 1 px and 8 px while the 400 x 224 node shrinks to 100 x 56.
    name: 'sel-zoom-out',
    ...CHROME_SIZE,
    viewport: { zoom: 0.25, panX: 30, panY: 20 },
    overlayState: { selection: ['r'] },
    build: one((t) => chromeRect(t, 'r', 0, 0, 400, 224)),
  },
];

// ---- Grids and guides (ADR 0009, UI/UX spec 3d): the bottom of the overlay pass ----

const GRID_SIZE = { width: 160, height: 96, overlay: true } as const;

function layoutGrid(p: Partial<LayoutGrid> = {}): LayoutGrid {
  return {
    visible: true,
    columns: 4,
    gutter: 8,
    margins: { top: 0, right: 0, bottom: 0, left: 0 },
    color: LAYOUT_GRID_DEFAULT_COLOR,
    ...p,
  };
}

function squareGrid(p: Partial<SquareGrid> = {}): SquareGrid {
  return { visible: true, size: 8, color: SQUARE_GRID_DEFAULT_COLOR, ...p };
}

const vGuide = (position: number): Guide => ({ orientation: 'vertical', position });
const hGuide = (position: number): Guide => ({ orientation: 'horizontal', position });

interface GridBoard {
  readonly name?: string;
  readonly transform?: readonly number[];
  readonly width?: number;
  readonly height?: number;
  readonly layout?: LayoutGrid;
  readonly square?: SquareGrid;
  readonly guides?: Guide[];
}

/** A white, untitled artboard at (8, 8), 144 x 80, carrying the given grids and guides. */
function gridBoard(t: TestDoc, p: GridBoard = {}, id = 'ab'): void {
  t.add('artboard', id, {
    name: p.name ?? '',
    width: p.width ?? 144,
    height: p.height ?? 80,
    transform: (p.transform ?? [1, 0, 0, 1, 8, 8]) as never,
    fills: fills(WHITE),
    strokes: [],
    grid: { ...(p.layout ? { layout: p.layout } : {}), ...(p.square ? { square: p.square } : {}) },
    ...(p.guides ? { guides: p.guides } : {}),
  } as never);
}

function pageGuides(t: TestDoc, guides: Guide[]): void {
  const page = t.doc.pages[0];
  if (page !== undefined) {
    page.guides = guides;
  }
}

/** Everything at once, for the view-off case. */
const everything = one((t) => {
  gridBoard(t, {
    layout: layoutGrid({ color: '#ff4d6d60' }),
    square: squareGrid({ color: '#00000030' }),
    guides: [vGuide(50), hGuide(30)],
  });
  pageGuides(t, [vGuide(130)]);
});

const GRIDS: GoldenCase[] = [
  { name: 'grid-layout', ...GRID_SIZE, build: one((t) => gridBoard(t, { layout: layoutGrid() })) },
  {
    // Fractional column edges (cw = 33.3) round to the device grid one by one.
    name: 'grid-layout-margins',
    ...GRID_SIZE,
    build: one((t) =>
      gridBoard(t, {
        layout: layoutGrid({ columns: 3, gutter: 10, margins: { top: 8, right: 12, bottom: 8, left: 12 } }),
      }),
    ),
  },
  {
    // The user-visible defaults (12 columns, gutter 20) don't fit 144 px: nothing is drawn, the artboard only.
    name: 'grid-layout-degenerate',
    ...GRID_SIZE,
    build: one((t) => gridBoard(t, { layout: layoutGrid({ columns: 12, gutter: 20 }) })),
  },
  { name: 'grid-square', ...GRID_SIZE, build: one((t) => gridBoard(t, { square: squareGrid() })) },
  { name: 'grid-square-dpr2', ...GRID_SIZE, dpr: 2, build: one((t) => gridBoard(t, { square: squareGrid() })) },
  {
    // Zoom 0.25: 8 px cells are 2 px on screen, so every 4th line is drawn (8 px apart), anchored at the origin.
    name: 'grid-square-lod',
    ...GRID_SIZE,
    viewport: { zoom: 0.25, panX: 8, panY: 8 },
    build: one((t) =>
      gridBoard(t, {
        width: 576,
        height: 320,
        transform: [1, 0, 0, 1, 0, 0],
        // The #00000040 color (25% alpha, darker than the default) is intentional: the thinned lines stay visible.
        square: squareGrid({ color: '#00000040' }),
      }),
    ),
  },
  {
    name: 'grid-both',
    ...GRID_SIZE,
    build: one((t) => gridBoard(t, { layout: layoutGrid(), square: squareGrid() })),
  },
  {
    // Both grids stored but turned off in the model: the artboard only.
    name: 'grid-hidden-flag',
    ...GRID_SIZE,
    build: one((t) => gridBoard(t, { layout: layoutGrid({ visible: false }), square: squareGrid({ visible: false }) })),
  },
  {
    name: 'grid-artboard-rotated-30',
    ...GRID_SIZE,
    build: one((t) =>
      gridBoard(t, {
        width: 96,
        height: 56,
        transform: rotated(32, 20, 96, 56, Math.PI / 6),
        layout: layoutGrid({ columns: 3, gutter: 8 }),
        square: squareGrid({ size: 16, color: '#00000030' }),
        guides: [vGuide(48)],
      }),
    ),
  },
  {
    // A quarter turn takes the axis-aligned (snapped) path.
    name: 'grid-artboard-rotated-90',
    ...GRID_SIZE,
    build: one((t) =>
      gridBoard(t, {
        width: 96,
        height: 56,
        transform: rotated(32, 20, 96, 56, Math.PI / 2),
        layout: layoutGrid({ columns: 3, gutter: 8 }),
        square: squareGrid({ size: 16, color: '#00000030' }),
        guides: [vGuide(48)],
      }),
    ),
  },
  {
    // The guide at x = -4 is outside the artboard and isn't drawn; the one on the edge (x = 144) is.
    name: 'guide-artboard',
    ...GRID_SIZE,
    build: one((t) => gridBoard(t, { guides: [vGuide(36), vGuide(100.4), hGuide(40), vGuide(-4), vGuide(144)] })),
  },
  {
    // Page guides cross the artboard and the pasteboard, the whole canvas.
    name: 'guide-page',
    ...GRID_SIZE,
    build: one((t) => {
      gridBoard(t);
      pageGuides(t, [vGuide(60), hGuide(70.6), vGuide(156)]);
    }),
  },
  {
    name: 'guide-dpr2',
    ...GRID_SIZE,
    dpr: 2,
    build: one((t) => {
      gridBoard(t, { guides: [vGuide(36), hGuide(40)] });
      pageGuides(t, [vGuide(60), hGuide(70.6)]);
    }),
  },
  {
    // Z-order: columns, then guides, then the title and the selection box and handles on top.
    name: 'guide-under-selection',
    ...GRID_SIZE,
    overlayState: { selection: ['r'] },
    build: one((t) => {
      gridBoard(t, {
        name: 'Artboard 1',
        transform: [1, 0, 0, 1, 8, 20],
        height: 68,
        layout: layoutGrid({ color: '#ff4d6d60' }),
        guides: [vGuide(50)],
      });
      rect(t, 'r', 30, 14, 60, 36, { fills: fills(YELLOW) }, 'ab');
      pageGuides(t, [hGuide(50)]);
    }),
  },
  {
    name: 'grid-guides-view-off',
    ...GRID_SIZE,
    viewOptions: { showGuides: false, showLayoutGrids: false, showSquareGrids: false },
    build: everything,
  },
];

// ---- Prototype wires (ADR 0010, UI/UX spec 3e): above the selection box, below the handles ----

const WIRE_SIZE = { width: 200, height: 120, overlay: true } as const;

type LinkType = 'transition' | 'autoAnimate' | 'overlay' | 'scrollTo';

/** A tap interaction to `destinationId`. */
function tapTo(id: string, destinationId: string, type: LinkType = 'transition'): Interaction {
  const trigger = { type: 'tap' as const };
  return type === 'scrollTo'
    ? { id, trigger, action: { type, destinationId } }
    : { id, trigger, action: { type, destinationId, animation: 'none', easing: 'linear', duration: 0 } };
}

/** Two titled artboards: `a` (8, 30) 64 x 64 and `b` (128, 40) 64 x 72, so a wire from `a` lands on `b`'s left edge. */
function wireBoards(t: TestDoc, ax = 8, bx = 128): void {
  titled(t, 'a', 'Home', ax, 30, 64, 64);
  titled(t, 'b', 'Detail', bx, 40, 64, 72);
}

/** A yellow button 40 x 20 inside artboard `a`, linking to `b` unless told otherwise. */
function linkButton(
  t: TestDoc,
  interactions: Interaction[] = [tapTo('i1', 'b')],
  props: Record<string, unknown> = {},
): void {
  rect(t, 'btn', 8, 18, 40, 20, { fills: fills(YELLOW), interactions, ...props }, 'a');
}

const wiresSelected = { prototypeWires: 'selection' } as const;

const WIRES: GoldenCase[] = [
  {
    name: 'wire-transition',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t);
      linkButton(t);
    }),
  },
  {
    name: 'wire-dpr2',
    ...WIRE_SIZE,
    dpr: 2,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t);
      linkButton(t);
    }),
  },
  {
    // The destination is to the left of the source: the curve loops out the right and in from the left.
    name: 'wire-backward',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      titled(t, 'b', 'Detail', 28, 40, 64, 72);
      titled(t, 'a', 'Home', 128, 30, 64, 64);
      linkButton(t);
    }),
  },
  {
    name: 'wire-nested-source',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['g'] },
    build: one((t) => {
      wireBoards(t);
      t.add('group', 'g', { transform: [1, 0, 0, 1, 4, 6] } as never, 'a');
      rect(t, 'btn', 6, 14, 36, 18, { fills: fills(YELLOW), interactions: [tapTo('i1', 'b')] }, 'g');
      rect(t, 'dot', 14, 36, 20, 10, { fills: fills(GREEN) }, 'g');
    }),
  },
  {
    // The wire starts at the right edge of the rotated button's screen bounds.
    name: 'wire-rotated-source',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t);
      linkButton(t, [tapTo('i1', 'b')], { transform: rotated(8, 18, 40, 20, Math.PI / 6) });
    }),
  },
  {
    // Scroll-to lands on the target's left-edge midpoint.
    name: 'wire-scrollto',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t);
      rect(t, 'target', 12, 36, 40, 16, { fills: fills(GREEN) }, 'b');
      linkButton(t, [tapTo('i1', 'target', 'scrollTo')]);
    }),
  },
  {
    // The button links to the artboard it is on: the curve leaves right and comes back to the artboard's left edge.
    name: 'wire-own-artboard',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t, 40);
      linkButton(t, [tapTo('i1', 'a')]);
    }),
  },
  {
    // Selecting a screen shows its links (a to b and c); the link from c to b isn't drawn.
    name: 'wire-selection-artboard',
    ...WIRE_SIZE,
    viewOptions: wiresSelected,
    overlayState: { selection: ['a'] },
    build: one((t) => {
      wireBoards(t);
      titled(t, 'c', 'Other', 70, 4, 40, 24);
      linkButton(t, [tapTo('i1', 'b')]);
      rect(t, 'btn2', 8, 44, 30, 12, { fills: fills(RED), interactions: [tapTo('i2', 'c')] }, 'a');
      rect(t, 'fromC', 4, 4, 12, 8, { fills: fills(RED), interactions: [tapTo('i3', 'b')] }, 'c');
    }),
  },
  {
    // Every wire on the page, none selected: all in the dim style, no start dots.
    name: 'wire-all',
    ...WIRE_SIZE,
    viewOptions: { prototypeWires: 'all' },
    build: one((t) => {
      wireBoards(t);
      titled(t, 'c', 'Other', 70, 4, 40, 24);
      linkButton(t, [tapTo('i1', 'b')]);
      rect(t, 'btn2', 8, 44, 30, 12, { fills: fills(RED), interactions: [tapTo('i2', 'c')] }, 'a');
      rect(t, 'fromC', 4, 4, 12, 8, { fills: fills(RED), interactions: [tapTo('i3', 'b')] }, 'c');
    }),
  },
  {
    // Z-order: the wire is above the title and the selection box, the handles above the wire; one selected, one dim.
    name: 'wire-with-selection',
    ...WIRE_SIZE,
    viewOptions: { prototypeWires: 'all' },
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      wireBoards(t);
      titled(t, 'c', 'Other', 70, 4, 40, 24);
      linkButton(t, [tapTo('i1', 'b')]);
      rect(t, 'btn2', 8, 44, 30, 12, { fills: fills(RED), interactions: [tapTo('i2', 'c')] }, 'a');
    }),
  },
  {
    // Zoom 0.5: the curve and arrow keep their size and width while the artboards shrink.
    name: 'wire-zoom-out',
    ...WIRE_SIZE,
    viewport: { zoom: 0.5, panX: 20, panY: 10 },
    viewOptions: wiresSelected,
    overlayState: { selection: ['btn'] },
    build: one((t) => {
      titled(t, 'a', 'Home', 8, 60, 128, 128);
      titled(t, 'b', 'Detail', 256, 80, 128, 144);
      rect(t, 'btn', 16, 36, 80, 40, { fills: fills(YELLOW), interactions: [tapTo('i1', 'b')] }, 'a');
    }),
  },
  {
    // A missing, a hidden and a non-artboard destination draw nothing: the artboards only.
    name: 'wire-broken',
    ...WIRE_SIZE,
    viewOptions: { prototypeWires: 'all' },
    build: one((t) => {
      wireBoards(t);
      titled(t, 'hid', 'Hidden', 70, 4, 40, 24);
      (t.doc.nodes.hid as { visible: boolean }).visible = false;
      linkButton(t, [tapTo('i1', 'gone'), tapTo('i2', 'hid'), tapTo('i3', 'btn')]);
    }),
  },
];

export const GOLDEN_CASES: readonly GoldenCase[] = [
  ...NODES,
  ...FILLS,
  ...STROKES,
  ...BLENDS,
  ...EFFECTS,
  ...TITLES,
  ...SELECTION,
  ...GRIDS,
  ...WIRES,
];
