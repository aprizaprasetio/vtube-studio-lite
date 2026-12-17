export type GpuMode = 'auto' | 'integrated' | 'dedicated';

export const toGpuMode = (value: string | null): GpuMode =>
  value === 'integrated' || value === 'dedicated' ? value : 'auto';

export const powerPreference = (mode: GpuMode): WebGLPowerPreference =>
  mode === 'integrated' ? 'low-power' : mode === 'dedicated' ? 'high-performance' : 'default';
