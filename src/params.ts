// Maps MediaPipe face tracking output to Live2D Cubism 4 standard parameters.

export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

export interface Pose {
  yaw: number;
  pitch: number;
  roll: number;
}

export type Blendshapes = Record<string, number>;

export const PARAM_KEYS = [
  'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
  'ParamEyeLOpen', 'ParamEyeROpen',
  'ParamMouthOpenY', 'ParamMouthForm',
  'ParamBrowLY', 'ParamBrowRY',
] as const;

export type ParamId = (typeof PARAM_KEYS)[number];
export type Params = Record<ParamId, number>;

/**
 * Values that put the mouth and brows back at rest when face tracking stops.
 * The eyes are left out: the model's own blink takes them back (or the caller
 * parks them open when the model has no blink group).
 */
export function restingFaceParams(keepMouth = false): Partial<Params> {
  return {
    ParamMouthForm: 0,
    ParamBrowLY: 0,
    ParamBrowRY: 0,
    ...(keepMouth ? {} : { ParamMouthOpenY: 0 }),
  };
}

// the head and eyes follow the pointer; ParamAngleX/Y/Z are shared with face tracking
const LOOK_KEYS = [
  'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamEyeBallX', 'ParamEyeBallY',
] as const;

export type LookId = (typeof LOOK_KEYS)[number];
/** All parameters the app drives: face tracking + pointer look-at. */
export const ALL_PARAMS: readonly (ParamId | LookId)[] = [...PARAM_KEYS, ...LOOK_KEYS];

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// Landmark indices from MediaPipe's 478-point face mesh.
const EYE_A = 33, EYE_B = 263, NOSE_TIP = 1;

// Signs match the mirrored selfie view: head right = model right, up = up.
export function measurePose(face: Landmark[]): Pose {
  const [a, b] = face[EYE_A].x < face[EYE_B].x ? [face[EYE_A], face[EYE_B]] : [face[EYE_B], face[EYE_A]];
  const eyeDist = Math.hypot(b.x - a.x, b.y - a.y) || 1e-6;
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const nose = face[NOSE_TIP];
  return {
    yaw: -(nose.x - midX) / eyeDist,
    pitch: -(nose.y - midY) / eyeDist,
    roll: Math.atan2(b.y - a.y, b.x - a.x),
  };
}

/** Pointer position in view pixels to an offset from the centre, each in -1..1. */
export function pointerLook(px: number, py: number, width: number, height: number): { x: number; y: number } {
  const half = Math.min(width, height) / 2 || 1;
  return {
    x: clamp((px - width / 2) / half, -1, 1),
    // screen y grows down, the parameters grow up
    y: clamp((height / 2 - py) / half, -1, 1),
  };
}

/** Pointer offset from the centre of the view, each in -1..1, to the look-at parameters. */
export function lookToParams(x: number, y: number): Record<LookId, number> {
  return {
    ParamAngleX: x * 30,
    ParamAngleY: y * 30,
    ParamAngleZ: x * y * -30,
    ParamBodyAngleX: x * 10,
    ParamEyeBallX: x,
    ParamEyeBallY: y,
  };
}

export function poseToParams(pose: Pose, blendshapes: Blendshapes, baseline: Pose = { yaw: 0, pitch: 0, roll: 0 }): Params {
  const g = (name: string) => blendshapes[name] ?? 0;
  const angle = (v: number, base: number) => clamp((v - base) * 60, -30, 30);
  return {
    ParamAngleX: angle(pose.yaw, baseline.yaw),
    ParamAngleY: angle(pose.pitch, baseline.pitch),
    ParamAngleZ: angle(pose.roll, baseline.roll),
    ParamEyeLOpen: clamp(1 - g('eyeBlinkLeft'), 0, 1),
    ParamEyeROpen: clamp(1 - g('eyeBlinkRight'), 0, 1),
    ParamMouthOpenY: clamp(g('jawOpen'), 0, 1),
    ParamMouthForm: clamp(
      g('mouthSmileLeft') + g('mouthSmileRight') - g('mouthFrownLeft') - g('mouthFrownRight'), -1, 1),
    ParamBrowLY: clamp(g('browInnerUp') + g('browOuterUpLeft') - g('browDownLeft'), -1, 1),
    ParamBrowRY: clamp(g('browInnerUp') + g('browOuterUpRight') - g('browDownRight'), -1, 1),
  };
}
