// While SCHEMA_VERSION is 1, no real document can be migrated, so `deserialize` is wrapped to report one.
import { serialize, type DeserializeResult } from '@bp/model';
import { sampleDocument } from '@bp/model/testing';
import { describe, expect, it, vi } from 'vitest';
import { assembleBp, withRealResources } from '../testing/zip';
import { BpFormatError } from './errors';
import { readBp } from './read';

const migratedFrom = vi.hoisted(() => ({ value: undefined as number | undefined, throws: false }));

vi.mock('@bp/model', async (importOriginal) => {
  const original = await importOriginal<typeof import('@bp/model')>();
  return {
    ...original,
    deserialize: (json: string): DeserializeResult => {
      if (migratedFrom.throws) {
        throw new TypeError('a bug inside deserialize');
      }
      const result = original.deserialize(json);
      return result.ok && migratedFrom.value !== undefined ? { ...result, migratedFrom: migratedFrom.value } : result;
    },
  };
});

async function file(schemaVersion: number): Promise<Uint8Array> {
  const { doc, resources } = await withRealResources(sampleDocument());
  return assembleBp({ document: serialize(doc), resources, manifest: (m) => ({ ...m, schemaVersion }) });
}

describe('manifest and document schemaVersion', () => {
  it('rejects a document migrated from a version other than the manifest says', async () => {
    migratedFrom.value = 0;
    const error: unknown = await readBp(await file(1)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BpFormatError);
    expect((error as BpFormatError).code).toBe('corrupt');
    expect((error as BpFormatError).detail.entry).toBe('manifest.json');
  });

  it('passes migratedFrom through when the versions agree', async () => {
    migratedFrom.value = 1;
    const result = await readBp(await file(1));
    expect(result.migratedFrom).toBe(1);
  });

  it('turns any unexpected exception into a corrupt BpFormatError', async () => {
    migratedFrom.value = undefined;
    const zip = await file(1);
    migratedFrom.throws = true;
    const error: unknown = await readBp(zip).catch((e: unknown) => e);
    migratedFrom.throws = false;
    expect(error).toBeInstanceOf(BpFormatError);
    expect((error as BpFormatError).code).toBe('corrupt');
    expect((error as BpFormatError).cause).toBeInstanceOf(TypeError);
  });
});
