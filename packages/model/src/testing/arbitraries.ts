import fc from 'fast-check';
import { sequentialIds } from '../ids';
import {
  ANIMATIONS,
  CONTAINER_TYPES,
  EASINGS,
  NODE_TYPES,
  SCHEMA_VERSION,
  type BpDocument,
  type CharacterStyle,
  type Color,
  type Effect,
  type GradientStop,
  type Interaction,
  type Layout,
  type Matrix,
  type Node,
  type NodeType,
  type Page,
  type Paint,
  type PluginData,
  type Resource,
  type Stroke,
  type TextRun,
} from '../schema';

// Records and dictionaries are plain objects (fast-check can otherwise emit null-prototype ones).
type Model<T> = { [K in keyof T]: fc.Arbitrary<T[K]> };
/** Record with only `requiredKeys` always present; other keys are either set or absent (never `undefined`). */
const record = <T, K extends keyof T>(model: Model<T>, requiredKeys: K[]) =>
  fc.record(model, { requiredKeys, noNullPrototype: true }) as unknown as fc.Arbitrary<
    Pick<T, K> & Partial<Omit<T, K>>
  >;
const all = <T>(model: Model<T>): fc.Arbitrary<T> => fc.record(model, { noNullPrototype: true }) as fc.Arbitrary<T>;

const noNegZero = (n: number) => (Object.is(n, -0) ? 0 : n);

/** Any finite double, `-0` mapped to `0`. */
export const arbNumber = (): fc.Arbitrary<number> => fc.double({ noNaN: true, noDefaultInfinity: true }).map(noNegZero);
export const arbNonNegative = (): fc.Arbitrary<number> =>
  fc.double({ min: 0, noNaN: true, noDefaultInfinity: true }).map(noNegZero);
export const arbUnit = (): fc.Arbitrary<number> => fc.double({ min: 0, max: 1, noNaN: true }).map(noNegZero);

/** Arbitrary UTF-16 strings, including lone surrogates. */
const arbText = (maxLength = 12) => fc.string({ unit: 'binary', maxLength });

export const arbColor = (): fc.Arbitrary<Color> =>
  fc
    .uint8Array({ minLength: 4, maxLength: 4 })
    .map((bytes) => '#' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''));

const arbResourceId = () =>
  fc
    .uint8Array({ minLength: 32, maxLength: 32 })
    .map((b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''));

const arbMatrix = (): fc.Arbitrary<Matrix> =>
  fc.tuple(arbNumber(), arbNumber(), arbNumber(), arbNumber(), arbNumber(), arbNumber());
const arbPoint = () => fc.tuple(arbNumber(), arbNumber());

const arbPluginData = (): fc.Arbitrary<PluginData> =>
  fc.dictionary(
    fc.string({ maxLength: 6 }),
    fc.dictionary(fc.string({ maxLength: 6 }), arbText(), { noNullPrototype: true }),
    {
      maxKeys: 2,
      noNullPrototype: true,
    },
  );

const arbStops = (): fc.Arbitrary<GradientStop[]> =>
  fc
    .array(all({ offset: arbUnit(), color: arbColor() }), { maxLength: 4 })
    .map((stops) => [...stops].sort((a, b) => a.offset - b.offset));

function arbPaint(resourceIds: readonly string[]): fc.Arbitrary<Paint> {
  const visible = fc.boolean();
  const options: fc.Arbitrary<Paint>[] = [
    all({ type: fc.constant('solid' as const), visible, color: arbColor() }),
    all({ type: fc.constant('linear' as const), visible, start: arbPoint(), end: arbPoint(), stops: arbStops() }),
    all({ type: fc.constant('radial' as const), visible, center: arbPoint(), radius: arbPoint(), stops: arbStops() }),
    all({ type: fc.constant('angular' as const), visible, center: arbPoint(), angle: arbNumber(), stops: arbStops() }),
  ];
  if (resourceIds.length > 0) {
    options.push(
      all({
        type: fc.constant('image' as const),
        visible,
        resourceId: fc.constantFrom(...resourceIds),
        scaleMode: fc.constantFrom('cover' as const, 'contain' as const, 'stretch' as const),
      }),
    );
  }
  return fc.oneof(...options);
}

function arbStroke(resourceIds: readonly string[]): fc.Arbitrary<Stroke> {
  return all({
    visible: fc.boolean(),
    paint: arbPaint(resourceIds),
    width: arbNonNegative(),
    align: fc.constantFrom('inside' as const, 'center' as const, 'outside' as const),
    cap: fc.constantFrom('butt' as const, 'round' as const, 'square' as const),
    join: fc.constantFrom('miter' as const, 'round' as const, 'bevel' as const),
    miterLimit: arbNonNegative(),
    dash: fc.array(arbNonNegative(), { maxLength: 3 }),
    dashOffset: arbNumber(),
  });
}

const arbEffect = (): fc.Arbitrary<Effect> =>
  fc.oneof(
    all({
      type: fc.constantFrom('dropShadow' as const, 'innerShadow' as const),
      visible: fc.boolean(),
      color: arbColor(),
      x: arbNumber(),
      y: arbNumber(),
      blur: arbNonNegative(),
    }),
    all({
      type: fc.constant('backgroundBlur' as const),
      visible: fc.boolean(),
      amount: arbNonNegative(),
      brightness: arbNumber(),
      opacity: arbUnit(),
    }),
    all({ type: fc.constant('objectBlur' as const), visible: fc.boolean(), amount: arbNonNegative() }),
  );

function arbInteraction(id: string, ctx: Context): fc.Arbitrary<Interaction> {
  const actions: fc.Arbitrary<Interaction['action']>[] = [
    fc.constant({ type: 'previous' as const }),
    all({ type: fc.constant('scrollTo' as const), destinationId: fc.constantFrom(...ctx.nodeIds) }),
  ];
  if (ctx.artboardIds.length > 0) {
    actions.push(
      all({
        type: fc.constantFrom('transition' as const, 'autoAnimate' as const, 'overlay' as const),
        destinationId: fc.constantFrom(...ctx.artboardIds),
        animation: fc.constantFrom(...ANIMATIONS),
        easing: fc.constantFrom(...EASINGS),
        duration: arbNonNegative(),
      }),
    );
  }
  return all({
    id: fc.constant(id),
    trigger: record(
      {
        type: fc.constantFrom(
          'tap' as const,
          'drag' as const,
          'hover' as const,
          'time' as const,
          'keypress' as const,
          'voice' as const,
        ),
        delay: arbNonNegative(),
        key: arbText(3),
        utterance: arbText(),
      },
      ['type'],
    ) as fc.Arbitrary<Interaction['trigger']>,
    action: fc.oneof(...actions),
  });
}

function arbLayout(childCount: number): fc.Arbitrary<Layout> {
  return record(
    {
      padding: all({
        enabled: fc.boolean(),
        top: arbNumber(),
        right: arbNumber(),
        bottom: arbNumber(),
        left: arbNumber(),
      }),
      stack: record(
        {
          axis: fc.constantFrom('horizontal' as const, 'vertical' as const),
          spacing: arbNumber(),
          gaps: fc.array(arbNumber(), {
            minLength: Math.max(0, childCount - 1),
            maxLength: Math.max(0, childCount - 1),
          }),
        },
        ['axis', 'spacing'],
      ),
    },
    [],
  ) as fc.Arbitrary<Layout>;
}

const arbCharacterStyle = (): fc.Arbitrary<CharacterStyle> =>
  record(
    {
      fontFamily: arbText(),
      fontStyle: arbText(),
      fontSize: fc.double({ min: Number.MIN_VALUE, noNaN: true, noDefaultInfinity: true }),
      color: arbColor(),
      letterSpacing: arbNumber(),
      lineHeight: arbNonNegative(),
      underline: fc.boolean(),
      strikethrough: fc.boolean(),
      textTransform: fc.constantFrom('none' as const, 'uppercase' as const, 'lowercase' as const, 'titlecase' as const),
      baseline: fc.constantFrom('normal' as const, 'superscript' as const, 'subscript' as const),
    },
    [
      'fontFamily',
      'fontStyle',
      'fontSize',
      'color',
      'letterSpacing',
      'underline',
      'strikethrough',
      'textTransform',
      'baseline',
    ],
  ) as fc.Arbitrary<CharacterStyle>;

/** Text plus runs whose UTF-16 lengths sum to `text.length`. */
const arbTextAndRuns = (): fc.Arbitrary<{ text: string; runs: TextRun[] }> =>
  arbText(20).chain((text) => {
    if (text.length === 0) {
      return fc.constant({ text, runs: [] });
    }
    return fc
      .uniqueArray(fc.integer({ min: 1, max: Math.max(1, text.length - 1) }), { maxLength: 3 })
      .map((cuts) => [0, ...cuts.filter((c) => c < text.length).sort((a, b) => a - b), text.length])
      .chain((bounds) =>
        fc.tuple(...bounds.slice(1).map(() => arbCharacterStyle())).map((styles) => ({
          text,
          runs: styles.map((style, i) => ({ length: (bounds[i + 1] as number) - (bounds[i] as number), style })),
        })),
      );
  });

const arbPathData = (): fc.Arbitrary<string> => {
  const n = () => arbNumber().map(String);
  const seg = fc.oneof(
    fc.tuple(n(), n()).map(([x, y]) => `M ${x} ${y}`),
    fc.tuple(n(), n()).map(([x, y]) => `L ${x} ${y}`),
    fc.array(n(), { minLength: 6, maxLength: 6 }).map((a) => `C ${a.join(' ')}`),
    fc.array(n(), { minLength: 4, maxLength: 4 }).map((a) => `Q ${a.join(' ')}`),
    fc.constant('Z'),
  );
  return fc
    .option(fc.tuple(n(), n(), fc.array(seg, { maxLength: 5 })), { nil: undefined })
    .map((p) => (p === undefined ? '' : [`M ${p[0]} ${p[1]}`, ...p[2]].join(' ')));
};

interface Context {
  nodeIds: readonly string[];
  artboardIds: readonly string[];
  resourceIds: readonly string[];
}

function arbNode(id: string, type: NodeType, children: readonly string[], ctx: Context): fc.Arbitrary<Node> {
  const blendModes = [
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
  ] as const;
  const base = record(
    {
      id: fc.constant(id),
      name: arbText(),
      visible: fc.boolean(),
      locked: fc.boolean(),
      transform: arbMatrix(),
      transform3d: all({ rotateX: arbNumber(), rotateY: arbNumber(), z: arbNumber() }),
      opacity: arbUnit(),
      blendMode:
        type === 'group' ? fc.constantFrom(...blendModes, 'passThrough' as const) : fc.constantFrom(...blendModes),
      effects: fc.array(arbEffect(), { maxLength: 2 }),
      constraints: all({
        left: fc.boolean(),
        right: fc.boolean(),
        top: fc.boolean(),
        bottom: fc.boolean(),
        fixWidth: fc.boolean(),
        fixHeight: fc.boolean(),
      }),
      exportMark: fc.boolean(),
      interactions: fc
        .integer({ min: 0, max: 2 })
        .chain((count) => fc.tuple(...Array.from({ length: count }, (_, i) => arbInteraction(`${id}-i${i + 1}`, ctx)))),
      pluginData: arbPluginData(),
    },
    ['id', 'name', 'visible', 'locked', 'transform', 'opacity', 'blendMode', 'effects'],
  );
  const fills = fc.array(arbPaint(ctx.resourceIds), { maxLength: 2 });
  const strokes = fc.array(arbStroke(ctx.resourceIds), { maxLength: 2 });
  const size = { width: arbNonNegative(), height: arbNonNegative() };
  const container = record({ children: fc.constant([...children]), layout: arbLayout(children.length) }, ['children']);

  let own: fc.Arbitrary<object>;
  switch (type) {
    case 'artboard':
      own = fc
        .tuple(container, all({ fills, strokes, ...size, clipContent: fc.boolean() }))
        .map(([c, o]) => ({ ...c, ...o }));
      break;
    case 'group':
      own = fc
        .tuple(
          container,
          children.length > 0 ? fc.option(fc.constantFrom(...children), { nil: undefined }) : fc.constant(undefined),
        )
        .map(([c, maskId]) => (maskId === undefined ? c : { ...c, maskId }));
      break;
    case 'rectangle':
      own = all({
        fills,
        strokes,
        ...size,
        cornerRadius: fc.tuple(arbNonNegative(), arbNonNegative(), arbNonNegative(), arbNonNegative()),
      });
      break;
    case 'ellipse':
      own = all({ fills, strokes, ...size });
      break;
    case 'polygon':
      own = all({
        fills,
        strokes,
        ...size,
        sides: fc.integer({ min: 3, max: 100 }),
        cornerRadius: arbNonNegative(),
        starRatio: arbUnit(),
      });
      break;
    case 'line':
      own = all({ strokes, x1: arbNumber(), y1: arbNumber(), x2: arbNumber(), y2: arbNumber() });
      break;
    case 'path':
      own = all({
        fills,
        strokes,
        d: arbPathData(),
        fillRule: fc.constantFrom('nonzero' as const, 'evenodd' as const),
      });
      break;
    case 'text':
      own = fc
        .tuple(
          arbTextAndRuns(),
          all({
            strokes,
            frame: fc.oneof(
              fc.constant({ type: 'point' as const }),
              all({ type: fc.constant('area' as const), width: arbNonNegative(), height: arbNonNegative() }),
              all({ type: fc.constant('autoHeight' as const), width: arbNonNegative() }),
            ),
            align: fc.constantFrom('left' as const, 'center' as const, 'right' as const),
            paragraphSpacing: arbNonNegative(),
          }),
        )
        .map(([t, o]) => ({ ...t, ...o }));
      break;
    case 'image':
      own = record(
        {
          strokes,
          ...size,
          resourceId: fc.constantFrom(...ctx.resourceIds),
          scaleMode: fc.constantFrom('cover' as const, 'contain' as const, 'stretch' as const),
          crop: all({ x: arbNumber(), y: arbNumber(), width: arbNonNegative(), height: arbNonNegative() }),
        },
        ['strokes', 'width', 'height', 'resourceId', 'scaleMode'],
      );
      break;
  }
  return fc.tuple(base, own).map(([b, o]) => ({ ...b, ...o, type }) as Node);
}

const arbResource = (id: string): fc.Arbitrary<Resource> =>
  record(
    {
      id: fc.constant(id),
      kind: fc.constantFrom('image' as const, 'video' as const, 'lottie' as const, 'font' as const),
      mime: fc.string({ maxLength: 10 }),
      byteLength: fc.nat(),
      width: arbNonNegative(),
      height: arbNonNegative(),
    },
    ['id', 'kind', 'mime', 'byteLength'],
  ) as fc.Arbitrary<Resource>;

export interface ArbDocumentOptions {
  /** Upper bound on the number of nodes (default 20). */
  maxNodes?: number;
  /** Upper bound on the number of pages (default 3). */
  maxPages?: number;
}

/**
 * Valid documents (ADR 0002, test approach): the tree shape is generated first (each node picks
 * a parent among earlier containers or a page; artboards only at page level), then props per
 * type. Ids come from `sequentialIds`; optional fields are omitted or set, never `undefined`.
 */
export function arbDocument({ maxNodes = 20, maxPages = 3 }: ArbDocumentOptions = {}): fc.Arbitrary<BpDocument> {
  const shape = all({
    pageCount: fc.integer({ min: 1, max: maxPages }),
    resourceIds: fc.uniqueArray(arbResourceId(), { maxLength: 3 }),
    nodes: fc.array(all({ type: fc.constantFrom(...NODE_TYPES), pick: fc.nat() }), { maxLength: maxNodes }),
  });

  return shape.chain(({ pageCount, resourceIds, nodes: specs }) => {
    const pageIds = sequentialIds('p');
    const pages: Page[] = Array.from({ length: pageCount }, (_, i) => ({
      id: pageIds(),
      name: `Page ${i + 1}`,
      children: [],
    }));
    const nodeIds = sequentialIds('n');
    const children = new Map<string, string[]>();
    const containers: string[] = [];
    const types: { id: string; type: NodeType }[] = [];
    for (const spec of specs) {
      const type: NodeType = spec.type === 'image' && resourceIds.length === 0 ? 'rectangle' : spec.type;
      const id = nodeIds();
      const parents = type === 'artboard' ? pageCount : pageCount + containers.length;
      const slot = spec.pick % parents;
      if (slot < pageCount) {
        (pages[slot] as Page).children.push(id);
      } else {
        children.get(containers[slot - pageCount] as string)?.push(id);
      }
      if (CONTAINER_TYPES.has(type)) {
        containers.push(id);
        children.set(id, []);
      }
      types.push({ id, type });
    }
    const ctx: Context = {
      nodeIds: types.map((t) => t.id),
      artboardIds: types.filter((t) => t.type === 'artboard').map((t) => t.id),
      resourceIds,
    };
    const nodeArbs = types.map(({ id, type }) => arbNode(id, type, children.get(id) ?? [], ctx));
    return record(
      {
        schemaVersion: fc.constant(SCHEMA_VERSION),
        id: fc.constant('doc1'),
        pages: fc.tuple(...pages.map((p) => arbText().map((name) => ({ ...p, name })))),
        nodes: fc.tuple(...nodeArbs).map((list) => Object.fromEntries(list.map((n) => [n.id, n]))),
        resources: fc
          .tuple(...resourceIds.map(arbResource))
          .map((list) => Object.fromEntries(list.map((r) => [r.id, r]))),
        pluginData: arbPluginData(),
      },
      ['schemaVersion', 'id', 'pages', 'nodes', 'resources'],
    ) as fc.Arbitrary<BpDocument>;
  });
}

/** Deep copy with object keys in reverse order at every level (same value, different key order). */
export function reverseKeyOrder<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(reverseKeyOrder) as T;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([k, v]) => [k, reverseKeyOrder(v)]),
    ) as T;
  }
  return value;
}
