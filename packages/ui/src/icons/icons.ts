/**
 * Original BP icon set (issue #10, slice 10c). Spec: docs/ui/icons.md.
 *
 * Every icon is drawn on a 24x24 canvas with a 1.5 stroke (set on the root svg by `<Icon>`),
 * round caps and joins, and `currentColor` only. Children carry geometry only; a shape that
 * needs mass sets `fill: 'currentColor'` and keeps the stroke.
 */

export type IconTag = 'path' | 'rect' | 'circle' | 'line';
export type IconNode = readonly [tag: IconTag, attrs: Readonly<Record<string, string | number>>];

const p = (d: string): IconNode => ['path', { d }];
const pf = (d: string): IconNode => ['path', { d, fill: 'currentColor' }];
const r = (x: number, y: number, width: number, height: number, rx = 0): IconNode =>
  rx ? ['rect', { x, y, width, height, rx }] : ['rect', { x, y, width, height }];
const c = (cx: number, cy: number, radius: number, filled = false): IconNode =>
  filled ? ['circle', { cx, cy, r: radius, fill: 'currentColor' }] : ['circle', { cx, cy, r: radius }];

export const ICONS = {
  // Tools
  'tool-select': [p('M5 4l13 6-5.5 2L10 18z'), p('M13 13l4.5 4.5')],
  'tool-rectangle': [r(4, 6, 16, 12, 2)],
  'tool-ellipse': [c(12, 12, 8)],
  'tool-polygon': [p('M12 3l7.5 4.5v9L12 21l-7.5-4.5v-9z')],
  'tool-line': [p('M7.5 16.5l9-9'), r(4.5, 16.5, 3, 3), r(16.5, 4.5, 3, 3)],
  'tool-pen': [p('M4 20l2-7.5 8-8 5.5 5.5-8 8z'), p('M4 20l4.9-4.9'), c(10, 14, 1.5)],
  'tool-text': [p('M5 7V5h14v2'), p('M12 5v14'), p('M9 19h6')],
  'tool-artboard': [r(6, 6, 12, 12, 1), p('M6 3v3'), p('M18 18v3')],
  'tool-zoom': [c(10.5, 10.5, 7), p('M15.5 15.5L20 20'), p('M10.5 8v5'), p('M8 10.5h5')],
  'tool-hand': [
    p(
      'M8 14V7a1.5 1.5 0 0 1 3 0V5a1.5 1.5 0 0 1 3 0v1a1.5 1.5 0 0 1 3 0v2a1.5 1.5 0 0 1 3 0v6c0 4-2.5 7-6 7h-1c-2.5 0-4-1.2-5.5-3.2L4.5 12.5a1.4 1.4 0 0 1 2.2-1.7L8 12.5z',
    ),
    p('M11 7v5'),
    p('M14 6v6'),
    p('M17 8v4'),
  ],
  // Panels
  'panel-assets': [p('M9 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v3'), r(9, 9, 11, 11, 2), c(14.5, 14.5, 2)],
  'panel-layers': [p('M12 3.5l8 4-8 4-8-4z'), p('M4 11.5l8 4 8-4'), p('M4 15.5l8 4 8-4')],
  'panel-plugins': [r(4, 8, 15, 13, 2), p('M9.5 8V4.5h4V8'), p('M19 11.5h2.5v4H19')],
  // App bar and commands
  'cmd-preview': [pf('M8 5.5v13l11-6.5z')],
  'cmd-preview-device': [r(7, 3, 10, 18, 2), p('M10.5 17.5h3')],
  'cmd-menu': [p('M4 6h16'), p('M4 12h16'), p('M4 18h16')],
  'cmd-share': [c(6, 12, 2.5), c(18, 6, 2.5), c(18, 18, 2.5), p('M8.3 10.9l7.4-3.8'), p('M8.3 13.1l7.4 3.8')],
  'cmd-export': [p('M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4'), p('M12 15V4'), p('M8 8l4-4 4 4')],
  'cmd-undo': [p('M9 5L4.5 9.5 9 14'), p('M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-4')],
  'cmd-redo': [p('M15 5l4.5 4.5L15 14'), p('M19.5 9.5H10a5.5 5.5 0 0 0 0 11h4')],
  'cmd-grid': [r(4, 4, 16, 16, 2), p('M9.5 4v16'), p('M14.5 4v16'), p('M4 9.5h16'), p('M4 14.5h16')],
  // Common glyphs
  'chevron-down': [p('M8 10l4 4 4-4')],
  'chevron-up': [p('M8 14l4-4 4 4')],
  'chevron-right': [p('M10 8l4 4-4 4')],
  'chevron-left': [p('M14 8l-4 4 4 4')],
  close: [p('M7 7l10 10'), p('M17 7L7 17')],
  add: [p('M12 7v10'), p('M7 12h10')],
  remove: [p('M7 12h10')],
  more: [c(6, 12, 1, true), c(12, 12, 1, true), c(18, 12, 1, true)],
  lock: [r(5, 11, 14, 9.5, 2), p('M8 11V8a4 4 0 0 1 8 0v3')],
  unlock: [r(5, 11, 14, 9.5, 2), p('M8 11V8a4 4 0 0 1 7.5-2')],
  eye: [p('M3 12c2-4 5-6 9-6s7 2 9 6c-2 4-5 6-9 6s-7-2-9-6z'), c(12, 12, 3)],
  'eye-off': [p('M3 12c2-4 5-6 9-6s7 2 9 6c-2 4-5 6-9 6s-7-2-9-6z'), c(12, 12, 3), p('M5 19L19 5')],
  search: [c(11, 11, 6.5), p('M16 16l4.5 4.5')],
  check: [p('M5 12.5l4.5 4.5L19 7.5')],
  trash: [
    p('M4 7h16'),
    p('M9.5 7V4.5h5V7'),
    p('M6.5 7v12a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5V7'),
    p('M10 11v6'),
    p('M14 11v6'),
  ],
} as const satisfies Record<string, readonly IconNode[]>;

export type IconId = keyof typeof ICONS;

export const ICON_IDS = Object.keys(ICONS) as IconId[];
