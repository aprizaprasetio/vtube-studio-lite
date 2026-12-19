import { describe, expect, test } from 'bun:test';
import { lookToParams, measurePose, pointerLook, poseToParams, restingFaceParams } from '../src/params';

// 478-point MediaPipe mesh is mostly unused here; only indices 1, 33 and 263 matter.
const face = (eyeAx: number, eyeAy: number, eyeBx: number, eyeBy: number, noseX: number, noseY: number) => {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  points[33] = { x: eyeAx, y: eyeAy };
  points[263] = { x: eyeBx, y: eyeBy };
  points[1] = { x: noseX, y: noseY };
  return points;
};

describe('measurePose', () => {
  test('a level, straight-ahead face has no yaw or roll', () => {
    // the nose tip sits below the eye line on a level face: pitch carries that constant
    // offset, which the runtime baseline (first 20 detections) subtracts
    const pose = measurePose(face(0.4, 0.5, 0.6, 0.5, 0.5, 0.6));
    expect(pose.yaw).toBeCloseTo(0);
    expect(pose.roll).toBeCloseTo(0);
    expect(pose.pitch).toBeCloseTo(-0.5);
  });

  test('nose toward image right means the user turned left => yaw negative', () => {
    // the camera image is not mirrored, so a rightward nose shift is the user's left turn
    const pose = measurePose(face(0.4, 0.5, 0.6, 0.5, 0.55, 0.6));
    expect(pose.yaw).toBeLessThan(0);
  });

  test('looking up is a positive pitch', () => {
    // eye midpoint y = 0.5; the nose tip sits below it on a level face and rises when looking up
    const pose = measurePose(face(0.4, 0.5, 0.6, 0.5, 0.5, 0.45));
    expect(pose.pitch).toBeGreaterThan(0);
  });

  test('head tilt is a signed roll in radians', () => {
    expect(measurePose(face(0.4, 0.5, 0.6, 0.55, 0.5, 0.6)).roll).toBeCloseTo(0.25, 1);
    expect(measurePose(face(0.4, 0.55, 0.6, 0.5, 0.5, 0.6)).roll).toBeCloseTo(-0.25, 1);
  });
});

describe('pointerLook', () => {
  test('maps a pointer position to an offset from the centre', () => {
    // 400x400 view, half = 200: the centre is zero, the corners saturate at +-1
    expect(pointerLook(200, 200, 400, 400)).toEqual({ x: 0, y: 0 });
    expect(pointerLook(400, 200, 400, 400)).toEqual({ x: 1, y: 0 });
    expect(pointerLook(300, 100, 400, 400)).toEqual({ x: 0.5, y: 0.5 });
    // outside the view still clamps to the parameter range
    expect(pointerLook(-500, 900, 400, 400)).toEqual({ x: -1, y: -1 });
  });
});

describe('lookToParams', () => {
  test('the head and eyes turn toward the pointer offset from the centre', () => {
    expect(lookToParams(0, 0)).toMatchObject({
      ParamAngleX: 0, ParamAngleY: 0, ParamBodyAngleX: 0, ParamEyeBallX: 0, ParamEyeBallY: 0,
    });
    expect(lookToParams(0, 0).ParamAngleZ).toBeCloseTo(0);
    expect(lookToParams(1, 0)).toMatchObject({ ParamAngleX: 30, ParamEyeBallX: 1 });
    expect(lookToParams(-0.5, 0)).toMatchObject({ ParamAngleX: -15, ParamEyeBallX: -0.5 });
    expect(lookToParams(0, 1)).toMatchObject({ ParamAngleY: 30, ParamEyeBallY: 1 });
    expect(lookToParams(1, 1).ParamAngleZ).toBe(-30);
  });
});

describe('restingFaceParams', () => {
  test('closes the mouth and relaxes the brows when tracking stops', () => {
    expect(restingFaceParams()).toEqual({
      ParamMouthOpenY: 0,
      ParamMouthForm: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
    });
  });

  test('leaves the mouth to the microphone while it runs', () => {
    const params = restingFaceParams(true);
    expect(params.ParamMouthOpenY).toBeUndefined();
    expect(params.ParamMouthForm).toBe(0);
  });
});

describe('poseToParams', () => {
  const neutral = { yaw: 0, pitch: 0, roll: 0 };

  test('head pose is scaled and clamped to the Cubism range', () => {
    const p = poseToParams({ yaw: 0.1, pitch: -0.2, roll: 0.03 }, {}, neutral);
    expect(p.ParamAngleX).toBeCloseTo(6);
    expect(p.ParamAngleY).toBeCloseTo(-12);
    expect(p.ParamAngleZ).toBeCloseTo(1.8);
    expect(poseToParams({ yaw: 5, pitch: -5, roll: 5 }, {}, neutral).ParamAngleX).toBe(30);
    expect(poseToParams({ yaw: -5, pitch: -5, roll: -5 }, {}, neutral).ParamAngleY).toBe(-30);
    expect(poseToParams({ yaw: -5, pitch: -5, roll: -5 }, {}, neutral).ParamAngleZ).toBe(-30);
  });

  test('blinks close the eyes, jaw opens the mouth, smiles curve it up', () => {
    const p = poseToParams({ yaw: 0, pitch: 0, roll: 0 }, {
      eyeBlinkLeft: 1,
      eyeBlinkRight: 0.5,
      jawOpen: 0.8,
      mouthSmileLeft: 0.6,
      mouthSmileRight: 0.4,
    }, neutral);
    expect(p.ParamEyeLOpen).toBe(0);
    expect(p.ParamEyeROpen).toBe(0.5);
    expect(p.ParamMouthOpenY).toBe(0.8);
    expect(p.ParamMouthForm).toBeCloseTo(1);
    expect(poseToParams({ yaw: 0, pitch: 0, roll: 0 }, { mouthFrownLeft: 0.5, mouthFrownRight: 0.5 }, neutral).ParamMouthForm).toBeCloseTo(-1);
  });

  test('brows raise with inner/outer up and lower with brow down', () => {
    const up = poseToParams({ yaw: 0, pitch: 0, roll: 0 }, { browInnerUp: 0.5, browOuterUpLeft: 0.3, browOuterUpRight: 0.1 }, neutral);
    expect(up.ParamBrowLY).toBeCloseTo(0.8);
    expect(up.ParamBrowRY).toBeCloseTo(0.6);
    const down = poseToParams({ yaw: 0, pitch: 0, roll: 0 }, { browDownLeft: 0.4, browDownRight: 0.2 }, neutral);
    expect(down.ParamBrowLY).toBeCloseTo(-0.4);
    expect(down.ParamBrowRY).toBeCloseTo(-0.2);
  });

  test('the baseline neutral pose is subtracted', () => {
    const base = { yaw: 0.1, pitch: -0.1, roll: 0.05 };
    const p = poseToParams(base, {}, base);
    expect(p.ParamAngleX).toBeCloseTo(0);
    expect(p.ParamAngleY).toBeCloseTo(0);
    expect(p.ParamAngleZ).toBeCloseTo(0);
  });
});
