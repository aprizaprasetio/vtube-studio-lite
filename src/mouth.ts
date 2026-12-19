import { timeout } from './async';

export interface Microphone {
  stop(): void;
}

const START_TIMEOUT_MS = 10000;

// Quiet speech sits around 0.02 to 0.1 RMS; gate room noise, then stretch the rest to 0..1.
export function levelFromRms(rms: number): number {
  return Math.min(1, Math.max(0, (rms - 0.01) * 12));
}

async function openMicrophone(deviceId?: string): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone API unavailable — the webview did not expose getUserMedia.');
  }
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true };
  if (deviceId) audio.deviceId = { exact: deviceId };
  const pending = navigator.mediaDevices.getUserMedia({ audio });
  try {
    return await timeout(pending, START_TIMEOUT_MS, 'Microphone did not start — allow microphone access and close anything else using it.');
  } catch (err) {
    // a stream that shows up after the timeout would keep the mic indicator on
    void pending.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => {});
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') throw new Error('Microphone permission denied — allow the microphone for VoidTube Studio Lite.');
    if (name === 'NotFoundError') throw new Error('No microphone found.');
    if (name === 'NotReadableError') throw new Error('Microphone is busy — close anything else using it.');
    throw err instanceof Error ? err : new Error(String(err));
  }
}

// Drives the mouth from microphone loudness. Runs fully locally; it records nothing.
export async function startMicrophone(
  onLevel: (level: number) => void,
  audioDeviceId?: string,
): Promise<Microphone> {
  const stream = await openMicrophone(audioDeviceId);
  const context = new AudioContext();
  try {
    await context.resume();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);

    let stopped = false;
    const samples = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (stopped) return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      onLevel(levelFromRms(Math.sqrt(sum / samples.length)));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    return {
      stop() {
        stopped = true;
        stream.getTracks().forEach((track) => track.stop());
        void context.close();
      },
    };
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
    throw err;
  }
}
