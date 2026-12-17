import { describe, expect, test } from 'bun:test';
import { powerPreference, toGpuMode } from '../src/gpu';

describe('toGpuMode', () => {
  test('keeps known modes and falls back to auto', () => {
    expect(toGpuMode('auto')).toBe('auto');
    expect(toGpuMode('integrated')).toBe('integrated');
    expect(toGpuMode('dedicated')).toBe('dedicated');
    expect(toGpuMode('')).toBe('auto');
    expect(toGpuMode(null)).toBe('auto');
    expect(toGpuMode('RTX 4090')).toBe('auto');
  });
});

describe('powerPreference', () => {
  test('maps modes to WebGL power preferences', () => {
    expect(powerPreference('auto')).toBe('default');
    expect(powerPreference('integrated')).toBe('low-power');
    expect(powerPreference('dedicated')).toBe('high-performance');
  });
});
