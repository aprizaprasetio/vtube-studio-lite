import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { timeout } from './async';
import type { Blendshapes, Landmark } from './params';

export interface Tracker {
  video: HTMLVideoElement;
  stop(): void;
  /** user must press play: autoplay was blocked, so frames don't advance */
  playbackBlocked: boolean;
}

const CAMERA_TIMEOUT_MS = 30000;
const DELEGATE_TIMEOUT_MS = 8000;

// Map DOMException names to readable messages.
function cameraError(err: unknown): Error {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return new Error('Camera permission denied — allow the camera for VoidTube Studio Lite.');
  if (name === 'NotFoundError') return new Error('No camera found.');
  if (name === 'NotReadableError') return new Error('Camera is busy — close VTube Studio or anything else using the webcam.');
  return err instanceof Error ? err : new Error(String(err));
}

async function openCamera(deviceId?: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera API unavailable — the webview did not expose getUserMedia.');
  }
  const video = deviceId
    ? { deviceId: { exact: deviceId }, width: 640, height: 480 }
    : { width: 640, height: 480 };
  const pending = navigator.mediaDevices.getUserMedia({ video });
  try {
    return await timeout(pending, CAMERA_TIMEOUT_MS, 'Camera did not start — allow camera access in the prompt and close any app using the webcam (VTube Studio).');
  } catch (err) {
    // a stream that shows up after the timeout would keep the camera light on
    void pending.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
    throw cameraError(err);
  }
}

// Some webviews block autoplay; without playback detection reads one frozen frame.
async function startPlayback(video: HTMLVideoElement): Promise<boolean> {
  try {
    await timeout(video.play(), 3000, 'playback blocked');
    return true;
  } catch {
    return false;
  }
}

// MediaPipe Face Landmarker: landmarks for head pose, blendshapes for eyes/mouth/brows. Runs locally.
export async function startTracking(
  onFace: (face: Landmark[] | null, blendshapes: Blendshapes) => void,
  videoDeviceId?: string,
): Promise<Tracker> {
  // open the camera first so failures show before the model downloads
  const stream = await openCamera(videoDeviceId);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const playbackBlocked = !(await startPlayback(video));

  let landmarker: FaceLandmarker;
  try {
    landmarker = await createLandmarker();
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    throw err;
  }

  let stopped = false;
  let frameFailed = false;
  let lastFrame = -1;
  const tick = () => {
    if (stopped) return;
    if (video.readyState >= 2) {
      const now = performance.now();
      if (now !== lastFrame) {
        lastFrame = now;
        try {
          const result = landmarker.detectForVideo(video, now);
          const face = result.faceLandmarks[0];
          if (face) {
            const blendshapes: Blendshapes = {};
            for (const c of result.faceBlendshapes[0]?.categories ?? []) blendshapes[c.categoryName] = c.score;
            onFace(face, blendshapes);
          } else {
            onFace(null, {});
          }
        } catch (err) {
          // a dropped frame must not end the loop; report once and keep going
          if (!frameFailed) console.error('Face tracking frame failed', err);
          frameFailed = true;
          onFace(null, {});
        }
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  return {
    video,
    playbackBlocked,
    stop() {
      if (stopped) return;
      stopped = true;
      landmarker.close();
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    },
  };
}

async function createLandmarker(): Promise<FaceLandmarker> {
  const vision = await timeout(
    FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm'),
    CAMERA_TIMEOUT_MS,
    'Face tracking model did not load — missing public/vendor/face_landmarker.task.',
  );
  const create = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: '/vendor/face_landmarker.task', delegate },
    runningMode: 'VIDEO',
    numFaces: 1,
    outputFaceBlendshapes: true,
  });

  const gpu = create('GPU');
  try {
    return await timeout(gpu, DELEGATE_TIMEOUT_MS, 'GPU delegate timed out');
  } catch {
    // close a late GPU context so it doesn't starve PixiJS
    void gpu.then((l) => l.close()).catch(() => {});
    return timeout(create('CPU'), CAMERA_TIMEOUT_MS, 'Face tracking model did not load — missing public/vendor/face_landmarker.task.');
  }
}
