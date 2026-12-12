/// <reference types="vite/client" />
import * as prettier from 'prettier';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DocumentSchema } from './schema';

const SCHEMA_FILE = '../schema/bp-document.schema.json';

/** The JSON Schema generated from the zod schemas, formatted like the committed file. */
async function generated(): Promise<string> {
  const json = JSON.stringify({ title: 'Blank Page document', ...z.toJSONSchema(DocumentSchema) }, null, 2);
  const options = await prettier.resolveConfig(import.meta.url);
  return prettier.format(json, { ...options, parser: 'json' });
}

describe('generated JSON Schema', () => {
  // Fails if the committed file drifts from the zod schemas. Regenerate with `pnpm schema:generate`.
  it('matches packages/model/schema/bp-document.schema.json', async () => {
    await expect(await generated()).toMatchFileSnapshot(SCHEMA_FILE);
  });

  it('describes the document root', async () => {
    const schema = JSON.parse(await generated());
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(expect.arrayContaining(['schemaVersion', 'id', 'pages', 'nodes', 'resources']));
    expect(Object.keys(schema.properties).sort()).toEqual([
      'assets',
      'flows',
      'gridDefaults',
      'homeArtboardId',
      'id',
      'nodes',
      'pages',
      'pluginData',
      'resources',
      'schemaVersion',
    ]);
    expect(Object.keys(schema.$defs)).toEqual(
      expect.arrayContaining([
        'Guide',
        'LayoutGrid',
        'Margins',
        'SquareGrid',
        'GridSettings',
        'ColorAsset',
        'CharacterStyleAsset',
        'Assets',
        'Flow',
      ]),
    );
    expect(schema.required).not.toEqual(expect.arrayContaining(['assets', 'flows']));
  });
});
