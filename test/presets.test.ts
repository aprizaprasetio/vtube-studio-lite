import { describe, expect, test } from 'bun:test';
import { placement, toPreset } from '../src/presets';

describe('placement', () => {
  test('full body keeps the model centered and fills the view', () => {
    const p = placement('full', 1000, 800, 1000, 800);
    expect(p.scale).toBeCloseTo(1);
    expect(p.x).toBe(500);
    expect(p.y).toBe(400);
  });

  test('half body zooms to the waist and keeps it above the bottom edge', () => {
    const p = placement('half', 1000, 800, 1000, 800);
    expect(p.scale).toBeCloseTo(1.8);
    expect(p.x).toBe(500);
    expect(p.y).toBeCloseTo(400 + 800 * 1.8 * 0.18);
    expect(p.y).toBeGreaterThan(400);
    expect(p.y).toBeLessThan(placement('bust', 1000, 800, 1000, 800).y);
  });

  test('custom uses the full body base and lets the caller scale it', () => {
    const base = placement('custom', 1000, 800, 1000, 800);
    const scaled = placement('custom', 1000, 800, 1000, 800, 1.5);
    expect(base.scale).toBeCloseTo(1);
    expect(base.x).toBe(500);
    expect(base.y).toBe(400);
    expect(scaled.scale).toBeCloseTo(1.5);
  });

  test('bust up zooms on the head and shoulders', () => {
    const p = placement('bust', 1000, 800, 1000, 800);
    expect(p.scale).toBeCloseTo(2.6);
    expect(p.x).toBe(500);
    // the head sits at 20% of the model height; the model centre moves below the screen centre
    expect(p.y).toBeCloseTo(400 + 800 * 2.6 * 0.3);
    expect(p.y).toBeGreaterThan(400);
  });

  test('user zoom scales the preset and offsets move it by screen fractions', () => {
    const base = placement('half', 1000, 800, 1000, 800);
    const moved = placement('half', 1000, 800, 1000, 800, 1.5, 0.1, -0.25);
    expect(moved.scale).toBeCloseTo(base.scale * 1.5);
    expect(moved.x).toBeCloseTo(base.x + 100);
    expect(moved.y).toBeCloseTo(base.y + 800 * base.scale * 0.5 * (0.5 - 0.32) - 200);
  });
});

describe('toPreset', () => {
  test('keeps the known views and maps stale names', () => {
    expect(toPreset('full')).toBe('full');
    expect(toPreset('half')).toBe('half');
    expect(toPreset('bust')).toBe('bust');
    expect(toPreset('custom')).toBe('custom');
    // the old facecam view is the bust up one
    expect(toPreset('facecam')).toBe('bust');
    expect(toPreset('')).toBe('full');
    expect(toPreset(null)).toBe('full');
  });
});
