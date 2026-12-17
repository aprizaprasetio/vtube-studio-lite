export type Preset = 'full' | 'half' | 'bust' | 'custom';

export const PRESETS: Record<Preset, { zoom: number; anchorY: number }> = {
  // whole body, fitted to the view
  full: { zoom: 1, anchorY: 0.5 },
  // waist up
  half: { zoom: 1.8, anchorY: 0.32 },
  // head and shoulders, for a corner cam
  bust: { zoom: 2.6, anchorY: 0.2 },
  // whole body base, scaled by the user's custom scale percent
  custom: { zoom: 1, anchorY: 0.5 },
};

/** Maps a stored, queried or pushed view name to a preset (older builds saved `facecam`). */
export function toPreset(value: string | null | undefined): Preset {
  if (value === 'half') return 'half';
  if (value === 'bust' || value === 'facecam') return 'bust';
  if (value === 'custom') return 'custom';
  return 'full';
}

/** Where to place a model of the given size, anchored at its centre, for a preset.
 *  `zoom` multiplies the preset framing; `offsetX`/`offsetY` shift the model by
 *  a fraction of the screen size. */
export function placement(
  preset: Preset,
  screenWidth: number,
  screenHeight: number,
  modelWidth: number,
  modelHeight: number,
  zoom = 1,
  offsetX = 0,
  offsetY = 0,
): { scale: number; x: number; y: number } {
  const { zoom: presetZoom, anchorY } = PRESETS[preset];
  const scale = Math.min(screenWidth / modelWidth, screenHeight / modelHeight) * presetZoom * zoom;
  return {
    scale,
    x: screenWidth / 2 + offsetX * screenWidth,
    y: screenHeight / 2 + modelHeight * scale * (0.5 - anchorY) + offsetY * screenHeight,
  };
}
