import { solidPaint, solidStroke, type Paint, type Stroke } from '@bp/model';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { fillSpec, parseColor, shaderFor, strokeSpec } from './paint';

const box = { x: 10, y: 20, width: 100, height: 50 };

describe('parseColor', () => {
  it('reads #rrggbbaa as 0..1 channels', () => {
    expect(parseColor('#ff000000')).toEqual([1, 0, 0, 0]);
    expect(parseColor('#00000080')[3]).toBeCloseTo(128 / 255, 10);
  });

  it('round-trips every byte value', () => {
    const byte = fc.integer({ min: 0, max: 255 });
    fc.assert(
      fc.property(fc.tuple(byte, byte, byte, byte), (bytes) => {
        const hex = `#${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
        expect(parseColor(hex).map((c) => Math.round(c * 255))).toEqual(bytes);
      }),
    );
  });
});

const stops = [
  { offset: 0, color: '#ff0000ff' },
  { offset: 1, color: '#0000ffff' },
];

describe('shaderFor', () => {
  it('scales linear gradient points to the box', () => {
    const paint: Paint = { type: 'linear', visible: true, start: [0, 0], end: [1, 0.5], stops };
    expect(shaderFor(paint, box)).toEqual({
      type: 'linear',
      start: { x: 10, y: 20 },
      end: { x: 110, y: 45 },
      stops: [
        { offset: 0, color: [1, 0, 0, 1] },
        { offset: 1, color: [0, 0, 1, 1] },
      ],
    });
  });

  it('scales radial center and radius to the box', () => {
    const paint: Paint = { type: 'radial', visible: true, center: [0.5, 0.5], radius: [0.5, 1], stops };
    expect(shaderFor(paint, box)).toMatchObject({
      type: 'radial',
      center: { x: 60, y: 45 },
      radius: { x: 50, y: 50 },
    });
  });

  it('uses a solid color for a single stop and skips gradients without stops or radius', () => {
    const one = [{ offset: 0.3, color: '#00ff00ff' }];
    expect(shaderFor({ type: 'linear', visible: true, start: [0, 0], end: [1, 1], stops: one }, box)).toEqual({
      type: 'solid',
      color: [0, 1, 0, 1],
    });
    expect(shaderFor({ type: 'radial', visible: true, center: [0, 0], radius: [1, 1], stops: one }, box)).toEqual({
      type: 'solid',
      color: [0, 1, 0, 1],
    });
    expect(shaderFor({ type: 'linear', visible: true, start: [0, 0], end: [1, 1], stops: [] }, box)).toBeNull();
    expect(shaderFor({ type: 'radial', visible: true, center: [0, 0], radius: [0, 1], stops }, box)).toBeNull();
    expect(shaderFor({ type: 'radial', visible: true, center: [0, 0], radius: [1, 1], stops: [] }, box)).toBeNull();
  });

  it('skips angular and image paints', () => {
    expect(shaderFor({ type: 'angular', visible: true, center: [0.5, 0.5], angle: 0, stops }, box)).toBeNull();
    expect(shaderFor({ type: 'image', visible: true, resourceId: 'r1', scaleMode: 'cover' }, box)).toBeNull();
  });
});

describe('fillSpec', () => {
  it('skips hidden paints and zero opacity', () => {
    expect(fillSpec({ ...solidPaint('#ff0000ff'), visible: false }, box, 1)).toBeNull();
    expect(fillSpec(solidPaint('#ff0000ff'), box, 0)).toBeNull();
  });

  it('carries the opacity', () => {
    expect(fillSpec(solidPaint('#ff0000ff'), box, 0.5)).toEqual({
      style: 'fill',
      shader: { type: 'solid', color: [1, 0, 0, 1] },
      opacity: 0.5,
    });
  });
});

describe('strokeSpec', () => {
  const stroke: Stroke = { ...solidStroke('#000000ff', 4), cap: 'round', join: 'bevel', miterLimit: 7 };

  it('maps cap, join, miter limit and width', () => {
    expect(strokeSpec(stroke, box, 1, 8)?.stroke).toEqual({
      width: 8,
      cap: 'round',
      join: 'bevel',
      miterLimit: 7,
      dash: [],
      dashOffset: 0,
    });
  });

  it('repeats an odd dash list and drops an all-zero one', () => {
    expect(strokeSpec({ ...stroke, dash: [3, 1, 2], dashOffset: 1 }, box, 1, 4)?.stroke).toMatchObject({
      dash: [3, 1, 2, 3, 1, 2],
      dashOffset: 1,
    });
    expect(strokeSpec({ ...stroke, dash: [0, 0] }, box, 1, 4)?.stroke?.dash).toEqual([]);
  });

  it('skips hidden strokes, zero width, hidden paints and zero opacity', () => {
    expect(strokeSpec({ ...stroke, visible: false }, box, 1, 4)).toBeNull();
    expect(strokeSpec(stroke, box, 1, 0)).toBeNull();
    expect(strokeSpec({ ...stroke, paint: { ...stroke.paint, visible: false } }, box, 1, 4)).toBeNull();
    expect(strokeSpec(stroke, box, 0, 4)).toBeNull();
    expect(
      strokeSpec(
        { ...stroke, paint: { type: 'image', visible: true, resourceId: 'r', scaleMode: 'cover' } },
        box,
        1,
        4,
      ),
    ).toBeNull();
  });
});
