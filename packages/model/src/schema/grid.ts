import { z } from 'zod';
import { ColorSchema, NonNegativeSchema, NumberSchema } from './primitives';

/** A ruler guide. `vertical` guides sit at x = position, `horizontal` ones at y = position. Addressed by index. */
export const GuideSchema = z
  .strictObject({ orientation: z.enum(['vertical', 'horizontal']), position: NumberSchema })
  .meta({ id: 'Guide' });
export type Guide = z.infer<typeof GuideSchema>;

export const MarginsSchema = z
  .strictObject({
    top: NonNegativeSchema,
    right: NonNegativeSchema,
    bottom: NonNegativeSchema,
    left: NonNegativeSchema,
  })
  .meta({ id: 'Margins' });
export type Margins = z.infer<typeof MarginsSchema>;

/** Column width is derived: (width − left − right − (columns − 1) · gutter) / columns. */
export const LayoutGridSchema = z
  .strictObject({
    visible: z.boolean(),
    columns: z.int().min(1).max(100),
    gutter: NonNegativeSchema,
    margins: MarginsSchema,
    color: ColorSchema,
  })
  .meta({ id: 'LayoutGrid' });
export type LayoutGrid = z.infer<typeof LayoutGridSchema>;

export const SquareGridSchema = z
  .strictObject({ visible: z.boolean(), size: z.number().min(1), color: ColorSchema })
  .meta({ id: 'SquareGrid' });
export type SquareGrid = z.infer<typeof SquareGridSchema>;

/** `{}` is valid and means "none"; factories never write it. */
export const GridSettingsSchema = z
  .strictObject({ layout: LayoutGridSchema.optional(), square: SquareGridSchema.optional() })
  .meta({ id: 'GridSettings' });
export type GridSettings = z.infer<typeof GridSettingsSchema>;
