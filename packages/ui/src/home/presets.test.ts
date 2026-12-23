import { validateDocument } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { createArtboardDocument, parseSize, PRESETS } from './presets';

describe('presets', () => {
  it('are the spec’s sizes and names', () => {
    expect(PRESETS.map(({ id, width, height, name }) => [id, width, height, name])).toEqual([
      ['iphone', 375, 812, 'iPhone – 1'],
      ['android', 360, 640, 'Android – 1'],
      ['web1920', 1920, 1080, 'Web 1920 – 1'],
      ['ipad', 768, 1024, 'iPad – 1'],
    ]);
  });

  it('make a valid document with one page and one artboard at 0, 0, with the model’s defaults', () => {
    const document = createArtboardDocument({ name: 'Custom Size – 1', width: 1, height: 16384 });

    expect(validateDocument(document).ok).toBe(true);
    expect(document.pages).toHaveLength(1);
    const [id] = document.pages[0]!.children;
    expect(Object.keys(document.nodes)).toEqual([id]);
    expect(document.nodes[id!]).toMatchObject({
      type: 'artboard',
      name: 'Custom Size – 1',
      width: 1,
      height: 16384,
      transform: [1, 0, 0, 1, 0, 0],
      clipContent: true,
      fills: [{ type: 'solid', color: '#ffffffff' }],
      children: [],
    });
  });
});

describe('parseSize', () => {
  it.each([
    ['1', 1],
    ['16384', 16384],
    [' 640 ', 640],
    ['007', 7],
  ])('accepts %j', (text, value) => {
    expect(parseSize(text)).toEqual({ value, problem: null });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['1.5', 'notWhole'],
    ['1,000', 'notWhole'],
    ['-1', 'notWhole'],
    ['+1', 'notWhole'],
    ['1e3', 'notWhole'],
    ['12px', 'notWhole'],
    ['1 000', 'notWhole'],
    ['abc', 'notWhole'],
    ['0', 'outOfRange'],
    ['16385', 'outOfRange'],
    ['99999999999999999999999', 'outOfRange'],
  ])('rejects %j as %s', (text, problem) => {
    expect(parseSize(text)).toEqual({ value: null, problem });
  });
});
