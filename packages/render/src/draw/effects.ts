import type { Effect } from '@bp/model';
import type { Rect } from '../matrix';
import type { FilterSpec, ShadowSpec } from './backend';
import { parseColor } from './paint';

/** Model blur values become Gaussian sigmas with this factor (CSS: blur radius = 2 sigma). ADR 0006 §1. */
export const BLUR_SIGMA_PER_UNIT = 0.5;

/** Most visible drop shadows, and most inner shadows, drawn per node; later ones are ignored (ADR 0006 §2). */
export const MAX_SHADOWS_PER_KIND = 4;

/** Sigmas are clamped to this (3 sigma = 300 px of blur covers any real use, and keeps the cost of a frame bounded). */
export const MAX_SIGMA = 100;

/** Shadow offsets are clamped to +-this many parent units. */
export const MAX_OFFSET = 100_000;

/** Brightness of a background blur is clamped to this many percent either way. */
export const MAX_BRIGHTNESS = 100;

/** How far an effect reaches past the content on each side, in parent units. */
export interface Outset {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const NO_OUTSET: Outset = { left: 0, top: 0, right: 0, bottom: 0 };

/** The first visible background blur of a node, with its tint opacity. */
export interface BackdropPlan {
  readonly sigma: number;
  /** Clamped to -100..100 (percent). */
  readonly brightness: number;
  /** The effect's own opacity, multiplied into the fills. */
  readonly opacity: number;
}

/** Every effect of a node, converted once. */
export interface EffectsPlan {
  /** `null` when no inner shadow, object blur or drop shadow is visible. */
  readonly filter: FilterSpec | null;
  readonly backdrop: BackdropPlan | null;
  /** The area the filters add around the content; all zero without a filter. */
  readonly outset: Outset;
}

const EMPTY: EffectsPlan = { filter: null, backdrop: null, outset: NO_OUTSET };

const cache = new WeakMap<readonly Effect[], EffectsPlan>();

const clamp = (v: number, lo: number, hi: number): number => (Number.isNaN(v) ? 0 : Math.max(lo, Math.min(hi, v)));
const sigmaOf = (units: number): number => clamp(units * BLUR_SIGMA_PER_UNIT, 0, MAX_SIGMA);

function shadowOf(e: Effect & { type: 'dropShadow' | 'innerShadow' }): ShadowSpec | null {
  const color = parseColor(e.color);
  if (!e.visible || !(color[3] > 0)) {
    return null;
  }
  return {
    dx: clamp(e.x, -MAX_OFFSET, MAX_OFFSET),
    dy: clamp(e.y, -MAX_OFFSET, MAX_OFFSET),
    sigma: sigmaOf(e.blur),
    color,
  };
}

function build(effects: readonly Effect[]): EffectsPlan {
  const innerShadows: ShadowSpec[] = [];
  const dropShadows: ShadowSpec[] = [];
  let variance = 0;
  let backdrop: BackdropPlan | null = null;
  for (const e of effects) {
    if (!e.visible) {
      continue;
    }
    switch (e.type) {
      case 'innerShadow':
      case 'dropShadow': {
        const s = shadowOf(e);
        const list = e.type === 'innerShadow' ? innerShadows : dropShadows;
        if (s !== null && list.length < MAX_SHADOWS_PER_KIND) {
          list.push(s);
        }
        break;
      }
      case 'objectBlur': {
        const sigma = sigmaOf(e.amount);
        variance += sigma * sigma;
        break;
      }
      case 'backgroundBlur':
        if (backdrop === null && e.amount > 0) {
          backdrop = {
            sigma: sigmaOf(e.amount),
            brightness: Math.max(-MAX_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, e.brightness)),
            opacity: e.opacity,
          };
        }
        break;
    }
  }
  const blurSigma = Math.min(MAX_SIGMA, Math.sqrt(variance));
  const hasFilter = innerShadows.length > 0 || dropShadows.length > 0 || blurSigma > 0;
  if (!hasFilter && backdrop === null) {
    return EMPTY;
  }
  if (!hasFilter) {
    return { filter: null, backdrop, outset: NO_OUTSET };
  }
  return {
    filter: { innerShadows, blurSigma, dropShadows },
    backdrop,
    outset: outsetOf(blurSigma, dropShadows),
  };
}

function outsetOf(blurSigma: number, drops: readonly ShadowSpec[]): Outset {
  const blur = 3 * blurSigma;
  let left = 0;
  let top = 0;
  let right = 0;
  let bottom = 0;
  for (const s of drops) {
    const r = 3 * s.sigma;
    left = Math.max(left, r - s.dx);
    right = Math.max(right, r + s.dx);
    top = Math.max(top, r - s.dy);
    bottom = Math.max(bottom, r + s.dy);
  }
  return {
    left: Math.ceil(blur + left),
    top: Math.ceil(blur + top),
    right: Math.ceil(blur + right),
    bottom: Math.ceil(blur + bottom),
  };
}

/** The draw plan for a node's `effects`, cached by array identity (nodes are immutable). */
export function effectsFor(effects: readonly Effect[]): EffectsPlan {
  if (effects.length === 0) {
    return EMPTY;
  }
  let plan = cache.get(effects);
  if (plan === undefined) {
    plan = build(effects);
    cache.set(effects, plan);
  }
  return plan;
}

/** How far the visible effects reach past the content (parent units, rounded up). */
export function effectOutset(effects: readonly Effect[]): Outset {
  return effectsFor(effects).outset;
}

export function isZeroOutset(o: Outset): boolean {
  return o.left === 0 && o.top === 0 && o.right === 0 && o.bottom === 0;
}

/** `r` grown by `o`. */
export function growRect(r: Rect, o: Outset): Rect {
  return { x: r.x - o.left, y: r.y - o.top, width: r.width + o.left + o.right, height: r.height + o.top + o.bottom };
}
