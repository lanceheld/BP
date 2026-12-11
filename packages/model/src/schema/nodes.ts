import { z } from 'zod';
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

/** Every node type, in schema order. */
export const NODE_TYPES = NodeSchema.options.map((o) => o.shape.type.value) as NodeType[];

/** Node types that own `children` (slice 2 adds rows here). */
export const CONTAINER_TYPES: ReadonlySet<NodeType> = new Set<NodeType>(['artboard', 'group']);
export type ContainerNode = Extract<Node, { children: string[] }>;

export function isContainer(node: Node): node is ContainerNode {
  return CONTAINER_TYPES.has(node.type);
}
