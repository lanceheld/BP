import { z } from 'zod';
import { GridSettingsSchema, GuideSchema } from './grid';
import { EffectSchema, PaintSchema, ScaleModeSchema, StrokeSchema } from './paint';
import {
  BlendModeSchema,
  ColorSchema,
  describe,
  GroupBlendModeSchema,
  IdSchema,
  MatrixSchema,
  NodeIdSchema,
  NonNegativeSchema,
  NumberSchema,
  PluginDataSchema,
  ResourceIdSchema,
  UnitSchema,
} from './primitives';

// ---------------------------------------------------------------------------
// Shared value types
// ---------------------------------------------------------------------------

export const ConstraintsSchema = z
  .strictObject({
    left: z.boolean(),
    right: z.boolean(),
    top: z.boolean(),
    bottom: z.boolean(),
    fixWidth: z.boolean(),
    fixHeight: z.boolean(),
  })
  .meta({ id: 'Constraints' });
export type Constraints = z.infer<typeof ConstraintsSchema>;

export const Transform3dSchema = z
  .strictObject({ rotateX: NumberSchema, rotateY: NumberSchema, z: NumberSchema })
  .meta({ id: 'Transform3d' });
export type Transform3d = z.infer<typeof Transform3dSchema>;

export const LayoutSchema = z
  .strictObject({
    padding: z
      .strictObject({
        enabled: z.boolean(),
        top: NumberSchema,
        right: NumberSchema,
        bottom: NumberSchema,
        left: NumberSchema,
      })
      .optional(),
    stack: z
      .strictObject({
        axis: z.enum(['horizontal', 'vertical']),
        spacing: NumberSchema,
        /** Per-gap override, length = children − 1. */
        gaps: z.array(NumberSchema).optional(),
      })
      .optional(),
  })
  .meta({ id: 'Layout' });
export type Layout = z.infer<typeof LayoutSchema>;

export const ANIMATIONS = [
  'none',
  'dissolve',
  'slideLeft',
  'slideRight',
  'slideUp',
  'slideDown',
  'pushLeft',
  'pushRight',
  'pushUp',
  'pushDown',
] as const;
export const EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'snap', 'bounce', 'wind'] as const;

export const InteractionSchema = z
  .strictObject({
    id: IdSchema,
    trigger: z.strictObject({
      type: z.enum(['tap', 'drag', 'hover', 'time', 'keypress', 'voice']),
      delay: NonNegativeSchema.optional(),
      key: z.string().optional(),
      utterance: z.string().optional(),
    }),
    action: z.discriminatedUnion('type', [
      z.strictObject({
        type: z.enum(['transition', 'autoAnimate', 'overlay']),
        destinationId: NodeIdSchema,
        animation: z.enum(ANIMATIONS),
        easing: z.enum(EASINGS),
        /** Seconds. */
        duration: NonNegativeSchema,
      }),
      z.strictObject({ type: z.literal('previous') }),
      z.strictObject({ type: z.literal('scrollTo'), destinationId: NodeIdSchema }),
    ]),
  })
  .meta({ id: 'Interaction' });
export type Interaction = z.infer<typeof InteractionSchema>;

// ---------------------------------------------------------------------------
// Shared prop groups
// ---------------------------------------------------------------------------

const baseShape = {
  id: NodeIdSchema,
  name: z.string(),
  visible: z.boolean(),
  locked: z.boolean(),
  /** Maps the node's local space to its parent's (the page for roots). */
  transform: MatrixSchema,
  transform3d: Transform3dSchema.optional(),
  opacity: UnitSchema,
  blendMode: BlendModeSchema,
  effects: z.array(EffectSchema),
  /** Absent = auto. */
  constraints: ConstraintsSchema.optional(),
  /** "Mark for Export". */
  exportMark: z.boolean().optional(),
  interactions: z.array(InteractionSchema).optional(),
  pluginData: PluginDataSchema.optional(),
  /** Only on nodes inside a symbolInstance: the master node this copy mirrors (ADR 0002, slice 2a). */
  sourceId: NodeIdSchema.optional(),
};

const styledShape = {
  fills: z.array(PaintSchema),
  strokes: z.array(StrokeSchema),
};

const containerShape = {
  children: z.array(NodeIdSchema),
  layout: LayoutSchema.optional(),
};

const sizeShape = { width: NonNegativeSchema, height: NonNegativeSchema };

/** [top-left, top-right, bottom-right, bottom-left]. */
export const CornerRadiusSchema = z
  .tuple([NonNegativeSchema, NonNegativeSchema, NonNegativeSchema, NonNegativeSchema])
  .meta({
    id: 'CornerRadius',
  });

// ---------------------------------------------------------------------------
// Node types (slice 1)
// ---------------------------------------------------------------------------

export const ArtboardSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    ...containerShape,
    ...sizeShape,
    type: z.literal('artboard'),
    clipContent: z.boolean(),
    /** Preview scroll viewport; scrolls when smaller than `height` (checked: `viewport_height_out_of_range`). */
    viewportHeight: z.number().positive().optional(),
    grid: GridSettingsSchema.optional(),
    /** In the artboard's local coordinates. */
    guides: z.array(GuideSchema).optional(),
  })
  .meta({ id: 'Artboard' });

export const GroupSchema = z
  .strictObject({
    ...baseShape,
    ...containerShape,
    type: z.literal('group'),
    blendMode: GroupBlendModeSchema,
    /** A child used as the clip shape ("Mask with Shape"). */
    maskId: NodeIdSchema.optional(),
  })
  .meta({ id: 'Group' });

export const RectangleSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    ...sizeShape,
    type: z.literal('rectangle'),
    cornerRadius: CornerRadiusSchema,
  })
  .meta({ id: 'Rectangle' });

export const EllipseSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    ...sizeShape,
    type: z.literal('ellipse'),
  })
  .meta({ id: 'Ellipse' });

export const PolygonSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    ...sizeShape,
    type: z.literal('polygon'),
    sides: z.int().min(3).max(100),
    cornerRadius: NonNegativeSchema,
    /** 0..1; 1 = plain polygon. */
    starRatio: UnitSchema,
  })
  .meta({ id: 'Polygon' });

export const LineSchema = z
  .strictObject({
    ...baseShape,
    strokes: styledShape.strokes,
    type: z.literal('line'),
    x1: NumberSchema,
    y1: NumberSchema,
    x2: NumberSchema,
    y2: NumberSchema,
  })
  .meta({ id: 'Line' });

const NUM = '-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?';
const SEGMENT = `(?:M ${NUM} ${NUM}|L ${NUM} ${NUM}|C ${NUM}(?: ${NUM}){5}|Q ${NUM}(?: ${NUM}){3}|Z)`;
/** Absolute `M L C Q Z` commands only, single spaces, starting with M (or empty). */
export const PATH_DATA_PATTERN = new RegExp(`^(?:M ${NUM} ${NUM}(?: ${SEGMENT})*)?$`);

export const PathSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    type: z.literal('path'),
    d: z.string().regex(PATH_DATA_PATTERN, {
      error: (iss) => `expected path data with absolute M/L/C/Q/Z commands, got ${describe(iss.input)}`,
    }),
    fillRule: z.enum(['nonzero', 'evenodd']),
  })
  .meta({ id: 'Path' });

export const CharacterStyleSchema = z
  .strictObject({
    fontFamily: z.string(),
    fontStyle: z.string(),
    fontSize: z.number().positive(),
    color: ColorSchema,
    /** 1/1000 em. */
    letterSpacing: NumberSchema,
    /** px; absent = auto. */
    lineHeight: NonNegativeSchema.optional(),
    underline: z.boolean(),
    strikethrough: z.boolean(),
    textTransform: z.enum(['none', 'uppercase', 'lowercase', 'titlecase']),
    baseline: z.enum(['normal', 'superscript', 'subscript']),
  })
  .meta({ id: 'CharacterStyle' });
export type CharacterStyle = z.infer<typeof CharacterStyleSchema>;

/** A styled span of text; `length` counts UTF-16 code units. Run lengths sum to `text.length`. */
export const TextRunSchema = z.strictObject({ length: z.int().positive(), style: CharacterStyleSchema }).meta({
  id: 'TextRun',
});
export type TextRun = z.infer<typeof TextRunSchema>;

export const TextFrameSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('point') }),
    z.strictObject({ type: z.literal('area'), width: NonNegativeSchema, height: NonNegativeSchema }),
    z.strictObject({ type: z.literal('autoHeight'), width: NonNegativeSchema }),
  ])
  .meta({ id: 'TextFrame' });
export type TextFrame = z.infer<typeof TextFrameSchema>;

export const TextSchema = z
  .strictObject({
    ...baseShape,
    strokes: styledShape.strokes,
    type: z.literal('text'),
    text: z.string(),
    runs: z.array(TextRunSchema),
    frame: TextFrameSchema,
    align: z.enum(['left', 'center', 'right']),
    paragraphSpacing: NonNegativeSchema,
  })
  .meta({ id: 'Text' });

export const CropSchema = z
  .strictObject({
    x: NumberSchema,
    y: NumberSchema,
    width: NonNegativeSchema,
    height: NonNegativeSchema,
  })
  .meta({ id: 'Crop' });

export const ImageSchema = z
  .strictObject({
    ...baseShape,
    strokes: styledShape.strokes,
    ...sizeShape,
    type: z.literal('image'),
    resourceId: ResourceIdSchema,
    scaleMode: ScaleModeSchema,
    crop: CropSchema.optional(),
  })
  .meta({ id: 'Image' });

// ---------------------------------------------------------------------------
// Node types (slice 2a)
// ---------------------------------------------------------------------------

/** Props a master state, an instance or a repeat-grid cell may override. */
export const OVERRIDABLE_PROPS = [
  'visible',
  'opacity',
  'transform',
  'fills',
  'strokes',
  'effects',
  'width',
  'height',
  'text',
  'resourceId',
] as const;
export type OverridableProp = (typeof OVERRIDABLE_PROPS)[number];

/** Values a symbol state sets on one node of its master. */
export const NodeOverrideSchema = z
  .strictObject({
    visible: z.boolean().optional(),
    opacity: UnitSchema.optional(),
    transform: MatrixSchema.optional(),
    fills: z.array(PaintSchema).optional(),
    strokes: z.array(StrokeSchema).optional(),
    effects: z.array(EffectSchema).optional(),
    width: NonNegativeSchema.optional(),
    height: NonNegativeSchema.optional(),
    text: z.string().optional(),
    resourceId: ResourceIdSchema.optional(),
  })
  .meta({ id: 'NodeOverride' });
export type NodeOverride = z.infer<typeof NodeOverrideSchema>;

const overriddenShape = Object.fromEntries(OVERRIDABLE_PROPS.map((k) => [k, z.literal(true).optional()])) as {
  [K in OverridableProp]: z.ZodOptional<z.ZodLiteral<true>>;
};
/** Which props of an instance copy are pinned (differ from the source), so master edits keep them. */
export const OverriddenPropsSchema = z.strictObject(overriddenShape).meta({ id: 'OverriddenProps' });
export type OverriddenProps = z.infer<typeof OverriddenPropsSchema>;

/** Per-cell data of a repeat grid (data drop): text and images only. */
export const CellOverrideSchema = z
  .strictObject({ text: z.string().optional(), resourceId: ResourceIdSchema.optional() })
  .meta({ id: 'CellOverride' });
export type CellOverride = z.infer<typeof CellOverrideSchema>;

/** "col,row", zero-based. */
export const CELL_KEY_PATTERN = /^(0|[1-9][0-9]{0,3}),(0|[1-9][0-9]{0,3})$/;
const CellKeySchema = z.string().regex(CELL_KEY_PATTERN, {
  error: (iss) => `expected a "col,row" cell key, got ${describe(iss.input)}`,
});

export const SymbolStateSchema = z
  .strictObject({ id: IdSchema, name: z.string(), overrides: z.record(NodeIdSchema, NodeOverrideSchema) })
  .meta({ id: 'SymbolState' });
export type SymbolState = z.infer<typeof SymbolStateSchema>;

export const ViewportSchema = z
  .strictObject({ x: NumberSchema, y: NumberSchema, width: NonNegativeSchema, height: NonNegativeSchema })
  .meta({ id: 'Viewport' });
export type Viewport = z.infer<typeof ViewportSchema>;

/** Most cells a repeat grid may have (`columns × rows`), checked by `grid_too_large`. */
export const MAX_GRID_CELLS = 10_000;
const gridCountSchema = z.int().min(1).max(1000);

export const BooleanGroupSchema = z
  .strictObject({
    ...baseShape,
    ...styledShape,
    type: z.literal('booleanGroup'),
    /** Operands in z-order; the first is the base for `subtract`. */
    children: z.array(NodeIdSchema).min(1),
    op: z.enum(['union', 'subtract', 'intersect', 'exclude']),
  })
  .meta({ id: 'BooleanGroup' });

export const RepeatGridSchema = z
  .strictObject({
    ...baseShape,
    ...sizeShape,
    type: z.literal('repeatGrid'),
    blendMode: GroupBlendModeSchema,
    /** The template cell is the grid's only child. */
    children: z.array(NodeIdSchema).length(1),
    columns: gridCountSchema,
    rows: gridCountSchema,
    colGap: NonNegativeSchema,
    rowGap: NonNegativeSchema,
    overrides: z.record(CellKeySchema, z.record(NodeIdSchema, CellOverrideSchema)),
  })
  .meta({ id: 'RepeatGrid' });

export const SymbolMasterSchema = z
  .strictObject({
    ...baseShape,
    ...containerShape,
    type: z.literal('symbolMaster'),
    blendMode: GroupBlendModeSchema,
    states: z.array(SymbolStateSchema).min(1),
    defaultStateId: IdSchema,
  })
  .meta({ id: 'SymbolMaster' });

export const SymbolInstanceSchema = z
  .strictObject({
    ...baseShape,
    ...containerShape,
    type: z.literal('symbolInstance'),
    blendMode: GroupBlendModeSchema,
    masterId: NodeIdSchema,
    stateId: IdSchema,
    overridden: z.record(NodeIdSchema, OverriddenPropsSchema),
  })
  .meta({ id: 'SymbolInstance' });

export const ScrollGroupSchema = z
  .strictObject({
    ...baseShape,
    ...containerShape,
    type: z.literal('scrollGroup'),
    blendMode: GroupBlendModeSchema,
    axis: z.enum(['vertical', 'horizontal', 'both']),
    /** Children are clipped to this rectangle (local coordinates). */
    viewport: ViewportSchema,
  })
  .meta({ id: 'ScrollGroup' });

const mediaShape = {
  ...baseShape,
  strokes: styledShape.strokes,
  ...sizeShape,
  resourceId: ResourceIdSchema,
  autoplay: z.boolean(),
  loop: z.boolean(),
};

export const VideoSchema = z.strictObject({ ...mediaShape, type: z.literal('video') }).meta({ id: 'Video' });

export const LottieSchema = z.strictObject({ ...mediaShape, type: z.literal('lottie') }).meta({ id: 'Lottie' });

export const NodeSchema = z
  .discriminatedUnion('type', [
    ArtboardSchema,
    GroupSchema,
    RectangleSchema,
    EllipseSchema,
    PolygonSchema,
    LineSchema,
    PathSchema,
    TextSchema,
    ImageSchema,
    BooleanGroupSchema,
    RepeatGridSchema,
    SymbolMasterSchema,
    SymbolInstanceSchema,
    ScrollGroupSchema,
    VideoSchema,
    LottieSchema,
  ])
  .meta({ id: 'Node' });

export type Node = z.infer<typeof NodeSchema>;
export type NodeType = Node['type'];
export type NodeOf<T extends NodeType> = Extract<Node, { type: T }>;
export type ArtboardNode = NodeOf<'artboard'>;
export type GroupNode = NodeOf<'group'>;
export type RectangleNode = NodeOf<'rectangle'>;
export type EllipseNode = NodeOf<'ellipse'>;
export type PolygonNode = NodeOf<'polygon'>;
export type LineNode = NodeOf<'line'>;
export type PathNode = NodeOf<'path'>;
export type TextNode = NodeOf<'text'>;
export type ImageNode = NodeOf<'image'>;
export type BooleanGroupNode = NodeOf<'booleanGroup'>;
export type RepeatGridNode = NodeOf<'repeatGrid'>;
export type SymbolMasterNode = NodeOf<'symbolMaster'>;
export type SymbolInstanceNode = NodeOf<'symbolInstance'>;
export type ScrollGroupNode = NodeOf<'scrollGroup'>;
export type VideoNode = NodeOf<'video'>;
export type LottieNode = NodeOf<'lottie'>;

/** Every node type, in schema order. */
export const NODE_TYPES = NodeSchema.options.map((o) => o.shape.type.value) as NodeType[];

/** The keys each node type may have, derived from the schema (used by `override_not_applicable`). */
export const NODE_KEYS = Object.fromEntries(
  NodeSchema.options.map((o) => [o.shape.type.value, new Set(Object.keys(o.shape))]),
) as unknown as Record<NodeType, ReadonlySet<string>>;

/** Node types that own `children`. */
export const CONTAINER_TYPES: ReadonlySet<NodeType> = new Set<NodeType>([
  'artboard',
  'group',
  'booleanGroup',
  'repeatGrid',
  'symbolMaster',
  'symbolInstance',
  'scrollGroup',
]);
export type ContainerNode = Extract<Node, { children: string[] }>;

export function isContainer(node: Node): node is ContainerNode {
  return CONTAINER_TYPES.has(node.type);
}
