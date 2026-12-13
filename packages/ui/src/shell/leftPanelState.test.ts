import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STATE,
  clampWidth,
  parseLeftPanelState,
  serializeLeftPanelState,
  stepWidth,
  togglePanel,
} from './leftPanelState';

describe('parseLeftPanelState', () => {
  it('returns defaults for missing, garbage, wrong version and non-object input', () => {
    for (const raw of [null, undefined, '', '{nope', '{"v":2,"open":"layers","width":300}', '[]', '5', 'null']) {
      expect(parseLeftPanelState(raw)).toEqual(DEFAULT_STATE);
    }
  });

  it('falls back per field', () => {
    expect(parseLeftPanelState('{"v":1,"open":"x","width":300}')).toEqual({ open: null, width: 300 });
    expect(parseLeftPanelState('{"v":1,"open":"layers","width":"wide"}')).toEqual({ open: 'layers', width: 240 });
    expect(parseLeftPanelState('{"v":1,"open":"layers","width":null}')).toEqual({ open: 'layers', width: 240 });
    expect(parseLeftPanelState('{"v":1}')).toEqual(DEFAULT_STATE);
  });

  it('clamps and rounds width', () => {
    expect(parseLeftPanelState('{"v":1,"open":null,"width":100}').width).toBe(200);
    expect(parseLeftPanelState('{"v":1,"open":null,"width":999}').width).toBe(400);
    expect(parseLeftPanelState('{"v":1,"open":null,"width":300.6}').width).toBe(301);
  });

  it('round-trips valid state', () => {
    const state = { open: 'plugins' as const, width: 320 };
    expect(parseLeftPanelState(serializeLeftPanelState(state))).toEqual(state);
  });
});

describe('serializeLeftPanelState', () => {
  it('writes the versioned shape', () => {
    expect(JSON.parse(serializeLeftPanelState({ open: 'layers', width: 240 }))).toEqual({
      v: 1,
      open: 'layers',
      width: 240,
    });
    expect(JSON.parse(serializeLeftPanelState({ open: null, width: 240 }))).toEqual({ v: 1, open: null, width: 240 });
  });
});

describe('togglePanel', () => {
  it('opens, switches and closes while keeping width', () => {
    const a = togglePanel({ open: null, width: 300 }, 'layers');
    expect(a).toEqual({ open: 'layers', width: 300 });
    expect(togglePanel(a, 'assets')).toEqual({ open: 'assets', width: 300 });
    expect(togglePanel(a, 'layers')).toEqual({ open: null, width: 300 });
  });
});

describe('clampWidth and stepWidth', () => {
  it('clamps, rounds and handles non-finite input', () => {
    expect(clampWidth(100)).toBe(200);
    expect(clampWidth(500)).toBe(400);
    expect(clampWidth(250.4)).toBe(250);
    expect(clampWidth(Number.NaN)).toBe(240);
    expect(clampWidth(Infinity)).toBe(240);
  });

  it('steps by 8, Shift by 32, Home/End jump, all clamped', () => {
    expect(stepWidth(240, 'ArrowRight')).toBe(248);
    expect(stepWidth(240, 'ArrowLeft')).toBe(232);
    expect(stepWidth(240, 'ArrowRight', true)).toBe(272);
    expect(stepWidth(240, 'ArrowLeft', true)).toBe(208);
    expect(stepWidth(204, 'ArrowLeft')).toBe(200);
    expect(stepWidth(396, 'ArrowRight')).toBe(400);
    expect(stepWidth(300, 'Home')).toBe(200);
    expect(stepWidth(300, 'End')).toBe(400);
  });
});
