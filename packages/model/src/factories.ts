import { randomIds, type IdGenerator } from './ids';
import {
  SCHEMA_VERSION,
  type BpDocument,
  type CharacterStyle,
  type Matrix,
  type Node,
  type NodeOf,
  type NodeType,
  type Page,
  type Paint,
  type Stroke,
} from './schema';

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export const DEFAULT_CHARACTER_STYLE: CharacterStyle = {
  fontFamily: 'sans-serif',
  fontStyle: 'Regular',
  fontSize: 20,
  color: '#000000ff',
  letterSpacing: 0,
  underline: false,
  strikethrough: false,
  textTransform: 'none',
  baseline: 'normal',
};

export function solidPaint(color: string): Paint {
  return { type: 'solid', visible: true, color };
}

export function solidStroke(color = '#707070ff', width = 1): Stroke {
  return {
    visible: true,
    paint: solidPaint(color),
    width,
    align: 'inside',
    cap: 'butt',
    join: 'miter',
    miterLimit: 4,
    dash: [],
    dashOffset: 0,
  };
}

export function createPage(name = 'Page 1', ids: IdGenerator = randomIds): Page {
  return { id: ids(), name, children: [] };
}

/** A new, valid document with one empty page. */
export function createDocument(ids: IdGenerator = randomIds): BpDocument {
  const id = ids();
  return { schemaVersion: SCHEMA_VERSION, id, pages: [createPage('Page 1', ids)], nodes: {}, resources: {} };
}

function base(id: string, name: string) {
  return {
    id,
    name,
    visible: true,
    locked: false,
    transform: [...IDENTITY] as Matrix,
    opacity: 1,
    blendMode: 'normal' as const,
    effects: [],
  };
}

const DEFAULTS: { [T in NodeType]: (id: string) => NodeOf<T> } = {
  artboard: (id) => ({
    ...base(id, 'Artboard'),
    type: 'artboard',
    fills: [solidPaint('#ffffffff')],
    strokes: [],
    children: [],
    width: 375,
    height: 812,
    clipContent: true,
  }),
  group: (id) => ({ ...base(id, 'Group'), type: 'group', children: [] }),
  rectangle: (id) => ({
    ...base(id, 'Rectangle'),
    type: 'rectangle',
    fills: [solidPaint('#ffffffff')],
    strokes: [solidStroke()],
    width: 100,
    height: 100,
    cornerRadius: [0, 0, 0, 0],
  }),
  ellipse: (id) => ({
    ...base(id, 'Ellipse'),
    type: 'ellipse',
    fills: [solidPaint('#ffffffff')],
    strokes: [solidStroke()],
    width: 100,
    height: 100,
  }),
  polygon: (id) => ({
    ...base(id, 'Polygon'),
    type: 'polygon',
    fills: [solidPaint('#ffffffff')],
    strokes: [solidStroke()],
    width: 100,
    height: 100,
    sides: 3,
    cornerRadius: 0,
    starRatio: 1,
  }),
  line: (id) => ({ ...base(id, 'Line'), type: 'line', strokes: [solidStroke()], x1: 0, y1: 0, x2: 100, y2: 0 }),
  path: (id) => ({
    ...base(id, 'Path'),
    type: 'path',
    fills: [],
    strokes: [solidStroke()],
    d: '',
    fillRule: 'nonzero',
  }),
  text: (id) => ({
    ...base(id, 'Text'),
    type: 'text',
    strokes: [],
    text: '',
    runs: [],
    frame: { type: 'point' },
    align: 'left',
    paragraphSpacing: 0,
  }),
  image: (id) => ({
    ...base(id, 'Image'),
    type: 'image',
    strokes: [],
    width: 100,
    height: 100,
    resourceId: '',
    scaleMode: 'cover',
  }),
  booleanGroup: (id) => ({
    ...base(id, 'Boolean Group'),
    type: 'booleanGroup',
    fills: [solidPaint('#ffffffff')],
    strokes: [solidStroke()],
    children: [],
    op: 'union',
  }),
  repeatGrid: (id) => ({
    ...base(id, 'Repeat Grid'),
    type: 'repeatGrid',
    children: [],
    width: 100,
    height: 100,
    columns: 1,
    rows: 1,
    colGap: 0,
    rowGap: 0,
    overrides: {},
  }),
  // `states` and `defaultStateId` are filled in by createNode (one default state) unless given.
  symbolMaster: (id) => ({
    ...base(id, 'Component'),
    type: 'symbolMaster',
    children: [],
    states: [],
    defaultStateId: '',
  }),
  symbolInstance: (id) => ({
    ...base(id, 'Component'),
    type: 'symbolInstance',
    children: [],
    masterId: '',
    stateId: '',
    overridden: {},
  }),
  scrollGroup: (id) => ({
    ...base(id, 'Scroll Group'),
    type: 'scrollGroup',
    children: [],
    axis: 'vertical',
    viewport: { x: 0, y: 0, width: 100, height: 100 },
  }),
  video: (id) => ({
    ...base(id, 'Video'),
    type: 'video',
    strokes: [],
    width: 100,
    height: 100,
    resourceId: '',
    autoplay: false,
    loop: false,
  }),
  lottie: (id) => ({
    ...base(id, 'Lottie'),
    type: 'lottie',
    strokes: [],
    width: 100,
    height: 100,
    resourceId: '',
    autoplay: false,
    loop: false,
  }),
};

/** Props accepted by {@link createNode}; distributes over a union of types. */
export type NodeProps<T extends NodeType> = T extends NodeType ? Partial<Omit<NodeOf<T>, 'type'>> : never;

/**
 * A node of `type` with documented defaults, overridden by `props`. `undefined` props are
 * dropped so optional fields stay absent. Required references have no default, so these throw a
 * `TypeError` when they are missing: `image`/`video`/`lottie` without `resourceId`,
 * `booleanGroup` without `children`, `repeatGrid` without exactly one child (the template cell)
 * and `symbolInstance` without `masterId`/`stateId`. A `symbolMaster` without `states` gets one,
 * `{ id: ids(), name: 'Default State', overrides: {} }`, which is also its `defaultStateId`.
 */
export function createNode<T extends NodeType>(
  type: T,
  props: NodeProps<T> = {} as NodeProps<T>,
  ids: IdGenerator = randomIds,
): NodeOf<T> {
  const defined = Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined));
  const node = { ...DEFAULTS[type](typeof props.id === 'string' ? props.id : ids()), ...defined, type } as Node;
  switch (node.type) {
    case 'image':
    case 'video':
    case 'lottie':
      if (node.resourceId === '') {
        throw new TypeError(`createNode("${node.type}") needs a resourceId`);
      }
      break;
    case 'booleanGroup':
      if (node.children.length === 0) {
        throw new TypeError('createNode("booleanGroup") needs at least one child');
      }
      break;
    case 'repeatGrid':
      if (node.children.length !== 1) {
        throw new TypeError('createNode("repeatGrid") needs exactly one child (the template cell)');
      }
      break;
    case 'symbolInstance':
      if (node.masterId === '' || node.stateId === '') {
        throw new TypeError('createNode("symbolInstance") needs a masterId and a stateId');
      }
      break;
    case 'symbolMaster':
      if (!('states' in defined)) {
        node.states = [{ id: ids(), name: 'Default State', overrides: {} }];
      }
      if (node.defaultStateId === '' && node.states[0] !== undefined) {
        node.defaultStateId = node.states[0].id;
      }
      break;
    default:
      break;
  }
  return node as NodeOf<T>;
}
