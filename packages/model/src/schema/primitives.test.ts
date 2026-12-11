import { describe as suite, expect, it } from 'vitest';
import { ColorSchema, describe, IdSchema, ResourceIdSchema, SCHEMA_VERSION } from './primitives';

suite('primitives', () => {
  it('starts at schema version 1', () => {
    expect(SCHEMA_VERSION).toBe(1);
  });

  it.each([
    [undefined, 'nothing'],
    ['red', '"red"'],
    ['x'.repeat(50), JSON.stringify('x'.repeat(40) + '…')],
    [3, '3'],
    [true, 'true'],
    [null, 'null'],
    [[1], 'an array'],
    [{ a: 1 }, 'a object'],
    ['a\nb\u0085c\u2028d', '"a\\nb\\u0085c\\u2028d"'],
  ])('describes %j as %s', (input, expected) => {
    expect(describe(input)).toBe(expected);
  });

  it.each([
    [IdSchema, 'has space', 'expected an id matching [A-Za-z0-9_-]{1,64}, got "has space"'],
    [IdSchema, 'x'.repeat(65), /^expected an id/],
    [ResourceIdSchema, 'ABC', 'expected a resource id (64 lowercase hex chars), got "ABC"'],
    [ColorSchema, '#fff', `expected '#rrggbbaa' color, got "#fff"`],
  ] as const)('%# rejects %j with a readable message', (schema, input, message) => {
    const result = schema.safeParse(input);
    expect(result.error?.issues[0]?.message).toMatch(message);
  });
});
