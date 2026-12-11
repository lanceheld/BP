import { z } from 'zod';
import { NodeSchema } from './nodes';
import {
  IdSchema,
  NodeIdSchema,
  NonNegativeSchema,
  PluginDataSchema,
  ResourceIdSchema,
  SCHEMA_VERSION,
} from './primitives';

export const PageSchema = z
  .strictObject({
    id: IdSchema,
    name: z.string(),
    /** Z-ordered roots (bottom first): artboards and loose pasteboard objects. */
    children: z.array(NodeIdSchema),
  })
  .meta({ id: 'Page' });
export type Page = z.infer<typeof PageSchema>;

export const RESOURCE_KINDS = ['image', 'video', 'lottie', 'font'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** Binary metadata; the bytes live in the .bp container (#8), never in the model. */
export const ResourceSchema = z
  .strictObject({
    id: ResourceIdSchema,
    kind: z.enum(RESOURCE_KINDS),
    mime: z.string(),
    byteLength: z.int().min(0),
    width: NonNegativeSchema.optional(),
    height: NonNegativeSchema.optional(),
  })
  .meta({ id: 'Resource' });
export type Resource = z.infer<typeof ResourceSchema>;

/** The whole document, normalized: pages list root ids, `nodes` holds every node of every page. */
export const DocumentSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** Stable document id (autosave/recovery key). */
  id: IdSchema,
  pages: z.array(PageSchema).min(1),
  nodes: z.record(NodeIdSchema, NodeSchema),
  resources: z.record(ResourceIdSchema, ResourceSchema),
  pluginData: PluginDataSchema.optional(),
});
/** Named `BpDocument` to avoid clashing with the DOM `Document` type. */
export type BpDocument = z.infer<typeof DocumentSchema>;
