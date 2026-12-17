import { describe, expect, test } from 'bun:test';
import { levelFromRms } from '../src/mouth';

describe('levelFromRms', () => {
  test('gates room noise, scales speech and clamps loud input', () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(0.005)).toBe(0);
    expect(levelFromRms(0.05)).toBeCloseTo(0.48);
    expect(levelFromRms(0.5)).toBe(1);
  });
});
