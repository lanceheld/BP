import { z } from 'zod';

/** Version of the document schema. Bumped with a migration whenever the schema changes (ADR 0002 §5). */
export const SCHEMA_VERSION = 1;
export type SchemaVersion = typeof SCHEMA_VERSION;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Opaque id shared by nodes, pages, interactions and documents. Nothing parses ids. */
export const IdSchema = z
  .string()
  .regex(ID_PATTERN, { error: (iss) => `expected an id matching [A-Za-z0-9_-]{1,64}, got ${describe(iss.input)}` })
  .meta({ id: 'Id' });
export type Id = z.infer<typeof IdSchema>;
export const NodeIdSchema = IdSchema;
export type NodeId = Id;

/** Resource ids are the lowercase hex SHA-256 of the bytes (dedup). */
export const ResourceIdSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, {
    error: (iss) => `expected a resource id (64 lowercase hex chars), got ${describe(iss.input)}`,
  })
  .meta({ id: 'ResourceId' });
export type ResourceId = z.infer<typeof ResourceIdSchema>;

/** '#rrggbbaa', lowercase, so documents are canonical and diffable. */
export const ColorSchema = z
  .string()
  .regex(/^#[0-9a-f]{8}$/, { error: (iss) => `expected '#rrggbbaa' color, got ${describe(iss.input)}` })
  .meta({ id: 'Color' });
export type Color = z.infer<typeof ColorSchema>;

/** A finite number (zod 4 rejects NaN and ±Infinity). */
export const NumberSchema = z.number();
export const NonNegativeSchema = z.number().min(0);
export const UnitSchema = z.number().min(0).max(1);

/** Affine matrix [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export const MatrixSchema = z
  .tuple([NumberSchema, NumberSchema, NumberSchema, NumberSchema, NumberSchema, NumberSchema])
  .meta({
    id: 'Matrix',
  });
export type Matrix = z.infer<typeof MatrixSchema>;

export const PointSchema = z.tuple([NumberSchema, NumberSchema]).meta({ id: 'Point' });
export type Point = z.infer<typeof PointSchema>;

const BLEND_MODES = [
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
/** Blend modes valid on every node. */
export const BlendModeSchema = z.enum(BLEND_MODES).meta({ id: 'BlendMode' });
export type BlendMode = z.infer<typeof BlendModeSchema>;
/** Groups additionally allow 'passThrough'. */
export const GroupBlendModeSchema = z.enum([...BLEND_MODES, 'passThrough']).meta({ id: 'GroupBlendMode' });
export type GroupBlendMode = z.infer<typeof GroupBlendModeSchema>;

/** Plugin-owned data, keyed by plugin id (reserved for #53). */
export const PluginDataSchema = z.record(z.string(), z.record(z.string(), z.string())).meta({ id: 'PluginData' });
export type PluginData = z.infer<typeof PluginDataSchema>;

/** Short, readable rendering of an unexpected input for error messages. */
export function describe(input: unknown): string {
  if (input === undefined) {
    return 'nothing';
  }
  if (typeof input === 'string') {
    // JSON.stringify escapes C0 controls; also escape DEL, C1 and the line/paragraph separators.
    return JSON.stringify(input.length > 40 ? `${input.slice(0, 40)}…` : input).replace(
      /[\u007f-\u009f\u2028\u2029]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    );
  }
  if (typeof input === 'number' || typeof input === 'boolean' || input === null) {
    return String(input);
  }
  return Array.isArray(input) ? 'an array' : `a ${typeof input}`;
}
