import { canonicalStringify, IdSchema, NodeIdSchema, SCHEMA_VERSION, type BpDocument } from '@bp/model';
import { z } from 'zod';

/** Version of the container layout and manifest shape (ADR 0012 §2); independent of the model's `SCHEMA_VERSION`. */
export const FORMAT_VERSION = 1;

export const MANIFEST_PATH = 'manifest.json';
export const DOCUMENT_PATH = 'document.json';
export const DEFAULT_GENERATOR = 'Blank Page';
export const MAX_GENERATOR_LENGTH = 200;

/** The strict v1 manifest schema: unknown keys are errors. */
export const ManifestSchema = z.strictObject({
  format: z.literal('bp'),
  formatVersion: z.literal(FORMAT_VERSION),
  schemaVersion: z.int().min(1).max(SCHEMA_VERSION),
  generator: z.string().max(MAX_GENERATOR_LENGTH),
  document: z.strictObject({
    path: z.literal(DOCUMENT_PATH),
    byteLength: z.int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  artboards: z.array(z.strictObject({ id: NodeIdSchema, pageId: IdSchema })),
});
export type BpManifest = z.infer<typeof ManifestSchema>;

/** The manifest for `doc`, whose serialized UTF-8 bytes are `docBytes` with SHA-256 `sha256`. */
export function buildManifest(doc: BpDocument, docBytes: Uint8Array, sha256: string, generator: string): BpManifest {
  const artboards: BpManifest['artboards'] = [];
  for (const page of doc.pages) {
    for (const id of page.children) {
      if (doc.nodes[id]?.type === 'artboard') {
        artboards.push({ id, pageId: page.id });
      }
    }
  }
  return {
    format: 'bp',
    formatVersion: FORMAT_VERSION,
    schemaVersion: doc.schemaVersion,
    generator,
    document: { path: DOCUMENT_PATH, byteLength: docBytes.length, sha256 },
    artboards,
  };
}

/** Canonical, pretty-printed manifest JSON (ADR 0012 §1). */
export function stringifyManifest(manifest: BpManifest): string {
  return canonicalStringify(manifest, true);
}
