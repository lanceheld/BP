import type { Effect } from '@bp/model';
import { describe, expect, it } from 'vitest';
import {
  BLUR_SIGMA_PER_UNIT,
  MAX_OFFSET,
  MAX_SHADOWS_PER_KIND,
  MAX_SIGMA,
  effectOutset,
  effectsFor,
  growRect,
  isZeroOutset,
} from './effects';

interface ShadowProps {
  visible?: boolean;
  color?: string;
  x?: number;
  y?: number;
  blur?: number;
}

const drop = (p: ShadowProps = {}): Effect => ({
  type: 'dropShadow',
  visible: true,
  color: '#000000ff',
  x: 0,
  y: 0,
  blur: 0,
  ...p,
});
const inner = (p: ShadowProps = {}): Effect => ({
  type: 'innerShadow',
  visible: true,
  color: '#000000ff',
  x: 0,
  y: 0,
  blur: 0,
  ...p,
});
const objectBlur = (amount: number, visible = true): Effect => ({ type: 'objectBlur', visible, amount });
const glass = (p: { visible?: boolean; amount?: number; brightness?: number; opacity?: number } = {}): Effect => ({
  type: 'backgroundBlur',
  visible: true,
  amount: 8,
  brightness: 0,
  opacity: 1,
  ...p,
});

describe('effectsFor', () => {
  it('converts blur values to sigmas with the shared factor', () => {
    expect(BLUR_SIGMA_PER_UNIT).toBe(0.5);
    const plan = effectsFor([drop({ blur: 10, x: 2, y: 3 }), objectBlur(6), glass({ amount: 4 })]);
    expect(plan.filter?.dropShadows).toEqual([{ dx: 2, dy: 3, sigma: 5, color: [0, 0, 0, 1] }]);
    expect(plan.filter?.blurSigma).toBe(3);
    expect(plan.backdrop?.sigma).toBe(2);
  });

  it('has no filter and no outset for no effects', () => {
    const plan = effectsFor([]);
    expect(plan.filter).toBeNull();
    expect(plan.backdrop).toBeNull();
    expect(isZeroOutset(plan.outset)).toBe(true);
  });

  it('drops hidden effects, transparent shadows and zero blurs', () => {
    const plan = effectsFor([
      drop({ visible: false, blur: 4 }),
      drop({ color: '#00000000', blur: 4 }),
      inner({ visible: false }),
      objectBlur(0),
      objectBlur(5, false),
      glass({ visible: false }),
      glass({ amount: 0 }),
    ]);
    expect(plan.filter).toBeNull();
    expect(plan.backdrop).toBeNull();
  });

  it('keeps array order inside each kind', () => {
    const plan = effectsFor([drop({ x: 1 }), inner({ x: 5 }), drop({ x: 2 }), inner({ x: 6 })]);
    expect(plan.filter?.dropShadows.map((s) => s.dx)).toEqual([1, 2]);
    expect(plan.filter?.innerShadows.map((s) => s.dx)).toEqual([5, 6]);
  });

  it('combines several object blurs as sqrt of the summed squares', () => {
    expect(effectsFor([objectBlur(6), objectBlur(8)]).filter?.blurSigma).toBeCloseTo(5, 10);
  });

  it('uses the first visible background blur only, and clamps brightness', () => {
    const plan = effectsFor([
      glass({ visible: false, amount: 99 }),
      glass({ amount: 10, brightness: 250, opacity: 0.4 }),
      glass({ amount: 20 }),
    ]);
    expect(plan.backdrop).toEqual({ sigma: 5, brightness: 100, opacity: 0.4 });
    expect(effectsFor([glass({ brightness: -500 })]).backdrop?.brightness).toBe(-100);
    expect(plan.filter).toBeNull();
    expect(isZeroOutset(plan.outset)).toBe(true);
  });

  it('is cached by array identity', () => {
    const list = [drop({ blur: 4 })];
    expect(effectsFor(list)).toBe(effectsFor(list));
  });
});

describe('effectOutset', () => {
  it('grows a drop shadow by 3 sigma, shifted by the offset', () => {
    // sigma 2: reach 6.
    expect(effectOutset([drop({ blur: 4, x: 3, y: -2 })])).toEqual({ left: 3, top: 8, right: 9, bottom: 4 });
  });

  it('never goes negative for a large offset', () => {
    expect(effectOutset([drop({ blur: 2, x: 50, y: 50 })])).toEqual({ left: 0, top: 0, right: 53, bottom: 53 });
  });

  it('rounds up', () => {
    expect(effectOutset([drop({ blur: 1 })])).toEqual({ left: 2, top: 2, right: 2, bottom: 2 });
  });

  it('adds the object blur reach on every side, before the shadows', () => {
    // blur sigma 1 (reach 3) plus shadow sigma 2 (reach 6) at x = 4.
    expect(effectOutset([objectBlur(2), drop({ blur: 4, x: 4 })])).toEqual({ left: 5, top: 9, right: 13, bottom: 9 });
    expect(effectOutset([objectBlur(2)])).toEqual({ left: 3, top: 3, right: 3, bottom: 3 });
  });

  it('takes the union over several shadows', () => {
    const o = effectOutset([drop({ blur: 2, x: 10 }), drop({ blur: 2, x: -10 })]);
    expect(o).toEqual({ left: 13, top: 3, right: 13, bottom: 3 });
  });

  it('is zero for inner shadows and background blur', () => {
    expect(isZeroOutset(effectOutset([inner({ blur: 20, x: 5 }), glass()]))).toBe(true);
  });
});

describe('growRect', () => {
  it('adds the outset to each side', () => {
    expect(growRect({ x: 10, y: 10, width: 20, height: 20 }, { left: 1, top: 2, right: 3, bottom: 4 })).toEqual({
      x: 9,
      y: 8,
      width: 24,
      height: 26,
    });
  });
});

describe('limits', () => {
  it('keeps only the first 4 visible shadows of each kind', () => {
    const many = [
      ...Array.from({ length: 1000 }, (_, i) => drop({ x: i })),
      ...Array.from({ length: 1000 }, (_, i) => inner({ x: i })),
      drop({ visible: false }),
    ];
    const f = effectsFor(many).filter;
    expect(f?.dropShadows).toHaveLength(MAX_SHADOWS_PER_KIND);
    expect(f?.innerShadows).toHaveLength(MAX_SHADOWS_PER_KIND);
    expect(f?.dropShadows[0]?.dx).toBe(0);
  });

  it('counts hidden shadows before the cap, not after', () => {
    const list = [...Array.from({ length: 50 }, () => drop({ visible: false })), drop({ x: 7 })];
    expect(effectsFor(list).filter?.dropShadows).toHaveLength(1);
  });

  it('clamps huge and non-finite values and keeps the outset finite', () => {
    const big = 1e308;
    const plan = effectsFor([
      drop({ x: big, y: -big, blur: big }),
      inner({ x: big, y: big, blur: big }),
      objectBlur(big),
      objectBlur(big),
      glass({ amount: big, brightness: big }),
      drop({ x: Number.NaN, blur: Number.NaN }),
    ]);
    expect(plan.filter?.blurSigma).toBe(MAX_SIGMA);
    expect(plan.backdrop?.sigma).toBe(MAX_SIGMA);
    for (const s of [...(plan.filter?.dropShadows ?? []), ...(plan.filter?.innerShadows ?? [])]) {
      expect(Math.abs(s.dx)).toBeLessThanOrEqual(MAX_OFFSET);
      expect(Math.abs(s.dy)).toBeLessThanOrEqual(MAX_OFFSET);
      expect(s.sigma).toBeLessThanOrEqual(MAX_SIGMA);
    }
    const o = effectOutset([drop({ x: big, blur: big }), objectBlur(big)]);
    expect(Object.values(o).every(Number.isFinite)).toBe(true);
  });
});
