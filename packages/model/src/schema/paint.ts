import { z } from 'zod';
import { ColorSchema, NonNegativeSchema, NumberSchema, PointSchema, ResourceIdSchema, UnitSchema } from './primitives';

/** Gradient stop; `offset` is 0..1 and stops are sorted by offset (checked in checkReferences). */
export const GradientStopSchema = z
  .strictObject({ offset: UnitSchema, color: ColorSchema })
  .meta({ id: 'GradientStop' });
export type GradientStop = z.infer<typeof GradientStopSchema>;

export const ScaleModeSchema = z.enum(['cover', 'contain', 'stretch']).meta({ id: 'ScaleMode' });
export type ScaleMode = z.infer<typeof ScaleModeSchema>;

const visible = z.boolean();

/** Fill or stroke paint. Gradient points are in 0..1 of the node's bounding box. */
export const PaintSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ type: z.literal('solid'), visible, color: ColorSchema }),
    z.strictObject({
      type: z.literal('linear'),
      visible,
      start: PointSchema,
      end: PointSchema,
      stops: z.array(GradientStopSchema),
    }),
    z.strictObject({
      type: z.literal('radial'),
      visible,
      center: PointSchema,
      radius: PointSchema,
      stops: z.array(GradientStopSchema),
    }),
    z.strictObject({
      type: z.literal('angular'),
      visible,
      center: PointSchema,
      angle: NumberSchema,
      stops: z.array(GradientStopSchema),
    }),
    z.strictObject({ type: z.literal('image'), visible, resourceId: ResourceIdSchema, scaleMode: ScaleModeSchema }),
  ])
  .meta({ id: 'Paint' });
export type Paint = z.infer<typeof PaintSchema>;
export type PaintType = Paint['type'];

export const StrokeSchema = z
  .strictObject({
    visible,
    paint: PaintSchema,
    width: NonNegativeSchema,
    align: z.enum(['inside', 'center', 'outside']),
    cap: z.enum(['butt', 'round', 'square']),
    join: z.enum(['miter', 'round', 'bevel']),
    miterLimit: NonNegativeSchema,
    dash: z.array(NonNegativeSchema),
    dashOffset: NumberSchema,
  })
  .meta({ id: 'Stroke' });
export type Stroke = z.infer<typeof StrokeSchema>;

export const EffectSchema = z
  .discriminatedUnion('type', [
    z.strictObject({
      type: z.enum(['dropShadow', 'innerShadow']),
      visible,
      color: ColorSchema,
      x: NumberSchema,
      y: NumberSchema,
      blur: NonNegativeSchema,
    }),
    z.strictObject({
      type: z.literal('backgroundBlur'),
      visible,
      amount: NonNegativeSchema,
      brightness: NumberSchema,
      opacity: UnitSchema,
    }),
    z.strictObject({ type: z.literal('objectBlur'), visible, amount: NonNegativeSchema }),
  ])
  .meta({ id: 'Effect' });
export type Effect = z.infer<typeof EffectSchema>;
