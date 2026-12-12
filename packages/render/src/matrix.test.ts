import { IDENTITY, type Matrix } from '@bp/model';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyToPoint,
  determinant,
  invert,
  matrixScale,
  multiply,
  rotate,
  scale,
  transformRect,
  translate,
  unionRect,
} from './matrix';

const arbMatrix = fc.tuple(
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.double({ min: -10, max: 10, noNaN: true }),
  fc.double({ min: -1000, max: 1000, noNaN: true }),
  fc.double({ min: -1000, max: 1000, noNaN: true }),
) as fc.Arbitrary<Matrix>;

const wellConditioned = arbMatrix.filter((m) => Math.abs(determinant(m)) > 0.1);

function close(a: readonly number[], b: readonly number[], eps = 1e-6): void {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(Math.abs(v - (b[i] as number))).toBeLessThanOrEqual(eps * Math.max(1, Math.abs(v))));
}

describe('matrix', () => {
  it('multiply applies the right operand first', () => {
    const m = multiply(translate(10, 0), scale(2));
    expect(applyToPoint(m, { x: 1, y: 1 })).toEqual({ x: 12, y: 2 });
  });

  it('IDENTITY is neutral', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbMatrix, (m) => {
        close(multiply(IDENTITY, m), m);
        close(multiply(m, IDENTITY), m);
      }),
    );
  });

  it('multiply is associative', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(wellConditioned, wellConditioned, wellConditioned, (a, b, c) => {
        close(multiply(multiply(a, b), c), multiply(a, multiply(b, c)), 1e-9);
      }),
    );
  });

  it('m · invert(m) is the identity', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(wellConditioned, (m) => {
        const inv = invert(m);
        expect(inv).not.toBeNull();
        close(multiply(m, inv as Matrix), IDENTITY, 1e-6);
        close(multiply(inv as Matrix, m), IDENTITY, 1e-6);
      }),
    );
  });

  it('inverse maps points back', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(
        wellConditioned,
        fc.double({ min: -100, max: 100, noNaN: true }),
        fc.double({ min: -100, max: 100, noNaN: true }),
        (m, x, y) => {
          const back = applyToPoint(invert(m) as Matrix, applyToPoint(m, { x, y }));
          close([back.x, back.y], [x, y], 1e-6);
        },
      ),
    );
  });

  it('invert returns null for singular and non-finite results', () => {
    expect(invert([1, 2, 2, 4, 0, 0])).toBeNull();
    expect(invert([0, 0, 0, 0, 5, 5])).toBeNull();
    expect(invert([Number.MAX_VALUE, 0, 0, Number.MAX_VALUE, Number.MAX_VALUE, 0])).toBeNull();
  });

  it('rotate turns a quarter circle', () => {
    const p = applyToPoint(rotate(Math.PI / 2), { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(0, 12);
    expect(p.y).toBeCloseTo(1, 12);
  });

  it('matrixScale is the uniform scale', () => {
    expect(matrixScale(multiply(rotate(1), scale(3)))).toBeCloseTo(3);
    expect(matrixScale(scale(-2, 2))).toBeCloseTo(2);
  });

  it('transformRect gives the box of the corners', () => {
    const r = transformRect(rotate(Math.PI / 4), { x: 0, y: 0, width: 10, height: 10 });
    expect(r.width).toBeCloseTo(10 * Math.SQRT2);
    expect(r.height).toBeCloseTo(10 * Math.SQRT2);
    expect(transformRect(scale(-1, 1), { x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: -4,
      y: 2,
      width: 3,
      height: 4,
    });
  });

  it('unionRect handles nulls and merges boxes', () => {
    const a = { x: 0, y: 0, width: 2, height: 2 };
    expect(unionRect(null, null)).toBeNull();
    expect(unionRect(a, null)).toBe(a);
    expect(unionRect(null, a)).toBe(a);
    expect(unionRect(a, { x: 5, y: -1, width: 1, height: 1 })).toEqual({ x: 0, y: -1, width: 6, height: 3 });
  });
});
