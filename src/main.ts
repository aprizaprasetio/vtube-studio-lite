import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display/cubism4';
import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4';
import { startTracking, type Tracker } from './tracking';
import { startMicrophone, type Microphone } from './mouth';
import { lookToParams, measurePose, poseToParams, restingFaceParams, ALL_PARAMS, PARAM_KEYS, type Blendshapes, type Landmark, type LookId, type ParamId, type Pose } from './params';
import { placement, toPreset, type Preset } from './presets';
import { deleteModel, getGpuMode, listModels, pushSessionParams, restartApp, setGpuMode, startSession as startSessionCmd, stopSession as stopSessionCmd, uploadModel, type ModelMeta } from './backend';
import { powerPreference, toGpuMode, type GpuMode } from './gpu';
import { open as openFile } from '@tauri-apps/plugin-dialog';
import { getCurrentWebview } from '@tauri-apps/api/webview';

declare global {
  interface Window { Live2DCubismCore?: unknown }
}

type Model = Live2DModel<Cubism4InternalModel>;
type Baseline = Pose & { frames: number };

Live2DModel.registerTicker(PIXI.Ticker);

const viewEl = document.getElementById('view')!;
const listEl = document.getElementById('models')!;
const statusEl = document.getElementById('status')!;
const fileEl = document.getElementById('file') as HTMLButtonElement;
const trackEl = document.getElementById('tracking') as HTMLInputElement;
const micEl = document.getElementById('mic') as HTMLInputElement;
const previewEl = document.getElementById('preview') as HTMLVideoElement;
const cameraEl = document.getElementById('camera') as HTMLSelectElement;
const cameraFieldEl = document.getElementById('camera-field')!;
const audioEl = document.getElementById('audio') as HTMLSelectElement;
const audioFieldEl = document.getElementById('audio-field')!;
const presetEl = document.getElementById('preset') as HTMLSelectElement;
const scaleFieldEl = document.getElementById('scale-field')!;
const scaleEl = document.getElementById('scale') as HTMLInputElement;
const scaleNumEl = document.getElementById('scale-value') as HTMLInputElement;
const previewToggleEl = document.getElementById('preview-toggle') as HTMLInputElement;
const resetEl = document.getElementById('reset-position') as HTMLButtonElement;
const sessionEl = document.getElementById('session') as HTMLButtonElement;
const sessionUrlEl = document.getElementById('session-url') as HTMLInputElement;
const sessionNoteEl = document.getElementById('session-note')!;
const setupEl = document.getElementById('setup')!;
const themeEl = document.getElementById('theme') as HTMLSelectElement;
const settingsEl = document.getElementById('settings')!;
const settingsToggleEl = document.getElementById('settings-toggle') as HTMLButtonElement;
const gpuEl = document.getElementById('gpu') as HTMLSelectElement;

const setStatus = (text: string) => { statusEl.textContent = text; };

// theme is pure UI, so it is wired before the Live2D check: the setup page needs it too
const storedTheme = localStorage.getItem('voidtube:theme');
themeEl.value = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : 'system';
function applyTheme(): void {
  if (themeEl.value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = themeEl.value;
}
applyTheme();
themeEl.addEventListener('change', () => {
  localStorage.setItem('voidtube:theme', themeEl.value);
  applyTheme();
});

settingsToggleEl.addEventListener('click', () => {
  settingsEl.hidden = !settingsEl.hidden;
  settingsToggleEl.setAttribute('aria-expanded', String(!settingsEl.hidden));
});

let savedGpuMode: GpuMode = 'auto';
const gpuModeReady: Promise<GpuMode> = getGpuMode().catch(() => 'auto' as GpuMode);
void gpuModeReady.then((mode) => {
  savedGpuMode = mode;
  gpuEl.value = mode;
});
gpuEl.addEventListener('change', async () => {
  const next = toGpuMode(gpuEl.value);
  if (next === savedGpuMode) return;
  try {
    savedGpuMode = await setGpuMode(next);
    gpuEl.value = savedGpuMode;
    setStatus('Restarting to apply the GPU…');
    void restartApp().catch(() => {});
  } catch (err) {
    gpuEl.value = savedGpuMode;
    setStatus(`GPU switch failed: ${err instanceof Error ? err.message : String(err)}`);
  }
});

function showFatal(message: string): void {
  const heading = setupEl.querySelector('h2');
  if (heading) heading.textContent = 'Cannot render Live2D models';
  setupEl.querySelectorAll<HTMLElement>('p, pre').forEach((node, index) => { node.hidden = index > 0; });
  const first = setupEl.querySelector('p');
  if (first) first.textContent = message;
  setupEl.hidden = false;
}

if (!window.Live2DCubismCore) {
  setupEl.hidden = false;
} else {
  void boot();
}

async function boot(): Promise<void> {
  start(await gpuModeReady);
}

function start(gpuMode: GpuMode): void {
  let app: PIXI.Application;
  try {
    app = new PIXI.Application({
      view: document.getElementById('stage') as HTMLCanvasElement,
      resizeTo: viewEl,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio, 2),
      powerPreference: powerPreference(gpuMode),
    });
  } catch (err) {
    console.error(err);
    showFatal('This webview could not create a WebGL context, so nothing can be drawn. Check that hardware acceleration and WebGL are enabled for your platform (WebView2 on Windows, WebKitGTK on Linux).');
    return;
  }

  let model: Model | null = null;
  let modelSize = { width: 1, height: 1 };
  let paramIds = new Set<ParamId | LookId>();
  let tracking: Tracker | null = null;
  // bumped on every start/stop so a slow start cannot resurrect a cancelled tracker
  let trackingToken = 0;
  // the model's own eye blink, paused while the webcam drives the eyes
  let autoBlink: Cubism4InternalModel['eyeBlink'];
  let microphone: Microphone | null = null;
  let baseline: Baseline | null = null; // averaged neutral pose, captured after tracking starts
  const current: Partial<Record<ParamId | LookId, number>> = {};
  let cached: ModelMeta[] = [];
  let trackingStatus = '';
  let sessionActive = false;
  let pushTimer: number | undefined;
  // custom framing on top of the preset: zoom percent and screen-fraction offsets
  let zoomPercent = Math.min(300, Math.max(20, Number(localStorage.getItem('voidtube:scale')) || 100));
  const offset = {
    x: Number(localStorage.getItem('voidtube:ox')) || 0,
    y: Number(localStorage.getItem('voidtube:oy')) || 0,
  };
  const syncResetButton = () => {
    resetEl.hidden = offset.x === 0 && offset.y === 0;
  };

  const presetValue = (): Preset => toPreset(presetEl.value);
  const zoomFactor = (): number => (presetValue() === 'custom' ? zoomPercent / 100 : 1);

  function syncDeviceFields(): void {
    cameraFieldEl.hidden = !trackEl.checked;
    audioFieldEl.hidden = !micEl.checked;
  }
  function syncScaleField(): void {
    scaleFieldEl.hidden = presetValue() !== 'custom';
  }

  function fit(): void {
    if (!model) return;
    const { width, height } = app.screen;
    const at = placement(presetValue(), width, height, modelSize.width, modelSize.height, zoomFactor(), offset.x, offset.y);
    model.scale.set(at.scale);
    model.position.set(at.x, at.y);
  }
  app.renderer.on('resize', fit);

  // drag the model: hover shows a move cursor, pointer down inside it moves it
  let drag: { px: number; py: number; ox: number; oy: number } | null = null;
  const canvasPoint = (event: PointerEvent) => {
    const rect = app.view.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  app.view.addEventListener('pointerdown', (event) => {
    const { x, y } = canvasPoint(event);
    if (!model || event.button !== 0 || !model.getBounds().contains(x, y)) return;
    drag = { px: x, py: y, ox: offset.x, oy: offset.y };
    app.view.setPointerCapture(event.pointerId);
  });
  app.view.addEventListener('pointermove', (event) => {
    const { x, y } = canvasPoint(event);
    if (!drag) {
      app.view.style.cursor = model?.getBounds().contains(x, y) ? 'move' : '';
      return;
    }
    offset.x = drag.ox + (x - drag.px) / app.screen.width;
    offset.y = drag.oy + (y - drag.py) / app.screen.height;
    syncResetButton();
    fit();
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    localStorage.setItem('voidtube:ox', String(offset.x));
    localStorage.setItem('voidtube:oy', String(offset.y));
  };
  app.view.addEventListener('pointerup', endDrag);
  app.view.addEventListener('pointercancel', endDrag);

  // pointer look-at from the centre of the view; also pushed to the web session
  const look = { x: 0, y: 0 };
  let lookTo = { x: 0, y: 0 };
  window.addEventListener('pointermove', (event) => {
    const rect = app.view.getBoundingClientRect();
    const half = Math.min(rect.width, rect.height) / 2 || 1;
    const clamp = (v: number) => Math.min(1, Math.max(-1, v));
    lookTo = {
      x: clamp((event.clientX - rect.left - rect.width / 2) / half),
      // screen y grows down, the parameters grow up
      y: clamp((rect.height / 2 - (event.clientY - rect.top)) / half),
    };
  });
  app.ticker.add(() => {
    look.x += (lookTo.x - look.x) * 0.25;
    look.y += (lookTo.y - look.y) * 0.25;
    const p = lookToParams(look.x, look.y);
    current.ParamEyeBallX = p.ParamEyeBallX;
    current.ParamEyeBallY = p.ParamEyeBallY;
    if (tracking) return; // the face owns the head angle while it is tracked
    current.ParamAngleX = p.ParamAngleX;
    current.ParamAngleY = p.ParamAngleY;
    current.ParamAngleZ = p.ParamAngleZ;
    current.ParamBodyAngleX = p.ParamBodyAngleX;
  });

  function releaseModel(): void {
    if (!model) return;
    app.stage.removeChild(model);
    model.destroy({ children: true, texture: true, baseTexture: true });
    model = null;
  }

  const modelUrl = (entry: ModelMeta) => entry.url;

  async function loadModel(entry: ModelMeta): Promise<void> {
    setStatus(`Loading ${entry.name}…`);
    try {
      // look-at is applied via parameters below, so disable the library's own
      const next = await Live2DModel.from(modelUrl(entry), { autoInteract: false }) as unknown as Model;
      const rawWidth = next.internalModel.width / next.scale.x;
      const rawHeight = next.internalModel.height / next.scale.y;
      releaseModel();
      model = next;
      modelSize = { width: rawWidth, height: rawHeight };
      model.anchor.set(0.5, 0.5);
      app.stage.addChild(model);
      fit();
      const core = model.internalModel.coreModel;
      paramIds = new Set(ALL_PARAMS.filter((id) => core.getParameterIndex(id) >= 0));
      autoBlink = next.internalModel.eyeBlink;
      if (tracking) {
        // the webcam owns the eyes; stop the model's blink from overwriting them
        next.internalModel.eyeBlink = undefined;
      } else if (autoBlink) {
        // let the model blink again instead of pinning it to stale webcam values
        delete current.ParamEyeLOpen;
        delete current.ParamEyeROpen;
      }
      model.internalModel.on('afterMotionUpdate', applyTrackedParams);
      localStorage.setItem('voidtube:last', entry.id);
      renderList(cached, entry.id);
      setStatus('');
    } catch (err) {
      console.error(err);
      setStatus(`Failed to load: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function applyTrackedParams(): void {
    if (!model) return;
    const core = model.internalModel.coreModel;
    for (const id of paramIds) {
      const v = current[id];
      if (v !== undefined) core.setParameterValueById(id, v);
    }
  }

  function onFace(face: Landmark[] | null, blendshapes: Blendshapes): void {
    showTrackingStatus(face !== null);
    if (!face) return; // shortcut: hold last pose while the face is out of frame
    const pose = measurePose(face);
    if (!baseline) {
      baseline = { ...pose, frames: 1 };
      return;
    }
    if (baseline.frames < 20) {
      const n = ++baseline.frames;
      baseline.yaw += (pose.yaw - baseline.yaw) / n;
      baseline.pitch += (pose.pitch - baseline.pitch) / n;
      baseline.roll += (pose.roll - baseline.roll) / n;
      return;
    }
    const target = poseToParams(pose, blendshapes, baseline);
    for (const k of PARAM_KEYS) {
      // the microphone owns the mouth while it is running
      if (microphone && k === 'ParamMouthOpenY') continue;
      current[k] = current[k] === undefined ? target[k] : current[k]! + (target[k] - current[k]!) * 0.5;
    }
  }

  function showTrackingStatus(found: boolean): void {
    const text = found ? 'Face tracking active' : 'No face detected — look at the camera';
    if (text !== trackingStatus) setStatus((trackingStatus = text));
  }

  function stopTracking(): void {
    trackingToken++;
    tracking?.stop();
    tracking = null;
    trackingStatus = '';
    baseline = null;
    previewEl.srcObject = null;
    previewEl.onplay = null;
    previewEl.controls = false;
    syncPreview();
    // hand the face back: eyes to the model's blink (or open when it has none),
    // mouth and brows to rest
    if (model && autoBlink) {
      delete current.ParamEyeLOpen;
      delete current.ParamEyeROpen;
      model.internalModel.eyeBlink = autoBlink;
    } else {
      current.ParamEyeLOpen = 1;
      current.ParamEyeROpen = 1;
    }
    Object.assign(current, restingFaceParams(microphone !== null));
    applyTrackedParams();
    setStatus(microphone ? 'Mouth sync active' : '');
  }

  trackEl.addEventListener('change', async () => {
    if (!trackEl.checked) {
      stopTracking();
      return;
    }
    const token = ++trackingToken;
    setStatus('Starting camera…');
    try {
      const started = await startTracking(onFace, cameraEl.value || undefined);
      // the user may have unchecked, or started another tracker, while this one loaded
      if (token !== trackingToken || !trackEl.checked) {
        started.stop();
        return;
      }
      tracking = started;
      if (model) model.internalModel.eyeBlink = undefined;
      previewEl.srcObject = started.video.srcObject;
      syncPreview();
      previewEl.controls = started.playbackBlocked;
      if (started.playbackBlocked) {
        // without playback the stream never advances its frame, so detection reads one frozen picture
        setStatus('Camera is on, but the webview blocked autoplay — press play on the preview.');
        previewEl.onplay = () => { void started.video.play().catch(() => {}); };
      } else {
        void previewEl.play();
        setStatus('Getting a fix on your face…');
      }
      void refreshDevices();
    } catch (err) {
      if (token !== trackingToken) return;
      console.error(err);
      stopTracking();
      trackEl.checked = false;
      syncDeviceFields();
      setStatus(`Tracking failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  micEl.addEventListener('change', async () => {
    if (!micEl.checked) {
      microphone?.stop();
      microphone = null;
      current.ParamMouthOpenY = 0;
      // no source applies params anymore, so close the mouth here
      if (model && !tracking && paramIds.has('ParamMouthOpenY')) {
        model.internalModel.coreModel.setParameterValueById('ParamMouthOpenY', 0);
      }
      if (!tracking) setStatus('');
      return;
    }
    setStatus('Starting microphone…');
    try {
      const mic = await startMicrophone((level) => {
        const value = current.ParamMouthOpenY;
        current.ParamMouthOpenY = value === undefined ? level : value + (level - value) * 0.5;
      }, audioEl.value || undefined);
      if (!micEl.checked) {
        mic.stop();
        return;
      }
      microphone = mic;
      if (!tracking) setStatus('Mouth sync active');
      void refreshDevices();
    } catch (err) {
      console.error(err);
      micEl.checked = false;
      microphone = null;
      syncDeviceFields();
      setStatus(`Microphone failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  function syncPreview(): void {
    previewEl.hidden = !tracking || !previewToggleEl.checked;
  }

  async function refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const fill = (select: HTMLSelectElement, kind: MediaDeviceKind, label: string, key: string) => {
      const selected = localStorage.getItem(key) ?? select.value;
      const options = devices.filter((device) => device.kind === kind);
      select.replaceChildren(
        new Option('Default', ''),
        ...options.map((device, index) => new Option(device.label || `${label} ${index + 1}`, device.deviceId)),
      );
      select.value = options.some((device) => device.deviceId === selected) ? selected : '';
    };
    fill(cameraEl, 'videoinput', 'Camera', 'voidtube:camera');
    fill(audioEl, 'audioinput', 'Microphone', 'voidtube:audio');
  }

  async function startSession(): Promise<void> {
    const modelId = localStorage.getItem('voidtube:last');
    if (!modelId || !model) {
      setStatus('Load a model first.');
      return;
    }
    try {
      const url = await startSessionCmd(modelId, presetValue());
      sessionActive = true;
      sessionEl.textContent = 'Stop session';
      sessionUrlEl.hidden = false;
      sessionUrlEl.value = url;
      sessionUrlEl.select();
      sessionNoteEl.hidden = false;
      fileEl.disabled = true;
      presetEl.disabled = true;
      renderList(cached, modelId);
      document.body.classList.add('session');
      pushTimer = window.setInterval(() => {
        void pushSessionParams(presetValue(), current, zoomFactor(), offset.x, offset.y);
      }, 33);
    } catch (err) {
      setStatus(`Session failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function stopSession(): void {
    sessionActive = false;
    window.clearInterval(pushTimer);
    pushTimer = undefined;
    void stopSessionCmd();
    sessionEl.textContent = 'Start web session';
    sessionUrlEl.hidden = true;
    sessionNoteEl.hidden = true;
    fileEl.disabled = false;
    presetEl.disabled = false;
    renderList(cached, localStorage.getItem('voidtube:last'));
    document.body.classList.remove('session');
    fit();
  }

  function renderList(models: ModelMeta[], activeId: string | null): void {
    listEl.replaceChildren(...models.map((m) => {
      const row = document.createElement('li');
      const open = document.createElement('button');
      open.textContent = m.name;
      open.className = m.id === activeId ? 'active' : '';
      open.disabled = sessionActive;
      open.onclick = () => { void loadModel(m); };
      const del = document.createElement('button');
      del.textContent = '✕';
      del.title = 'Delete';
      del.className = 'delete';
      del.disabled = sessionActive;
      del.onclick = async () => {
        await deleteModel(m.id);
        if (model && localStorage.getItem('voidtube:last') === m.id) {
          releaseModel();
          localStorage.removeItem('voidtube:last');
        }
        void refresh();
      };
      row.append(open, del);
      return row;
    }));
  }

  async function refresh(): Promise<ModelMeta[]> {
    cached = await listModels();
    renderList(cached, localStorage.getItem('voidtube:last'));
    return cached;
  }

  async function upload(path: string | null | undefined): Promise<void> {
    if (!path) return;
    if (!/\.zip$/i.test(path)) {
      setStatus('Pick a .zip exported from VTube Studio.');
      return;
    }
    const name = path.split(/[\\/]/).pop() ?? path;
    setStatus(`Importing ${name}…`);
    try {
      const data = await uploadModel(path);
      await refresh();
      await loadModel(data);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  }

  fileEl.addEventListener('click', async () => {
    const path = await openFile({ multiple: false, filters: [{ name: 'VTube Studio model', extensions: ['zip'] }] });
    void upload(path);
  });
  void getCurrentWebview().onDragDropEvent((event) => {
    if (sessionActive) return;
    if (event.payload.type === 'drop') {
      void upload(event.payload.paths.find((path) => /\.zip$/i.test(path)));
    }
  });

  presetEl.value = toPreset(localStorage.getItem('voidtube:preset'));
  presetEl.addEventListener('change', () => {
    localStorage.setItem('voidtube:preset', presetValue());
    syncScaleField();
    fit();
  });
  trackEl.addEventListener('change', syncDeviceFields);
  micEl.addEventListener('change', syncDeviceFields);
  syncDeviceFields();
  syncScaleField();

  function setZoom(next: number): void {
    zoomPercent = Math.min(300, Math.max(20, Math.round(next) || 100));
    scaleEl.value = scaleNumEl.value = String(zoomPercent);
    localStorage.setItem('voidtube:scale', String(zoomPercent));
    fit();
  }
  scaleEl.value = scaleNumEl.value = String(zoomPercent);
  scaleEl.addEventListener('input', () => setZoom(Number(scaleEl.value)));
  // the number box commits on change so a half-typed value is not clamped mid-entry
  scaleNumEl.addEventListener('change', () => setZoom(Number(scaleNumEl.value)));
  resetEl.addEventListener('click', () => {
    offset.x = 0;
    offset.y = 0;
    localStorage.removeItem('voidtube:ox');
    localStorage.removeItem('voidtube:oy');
    syncResetButton();
    fit();
  });
  syncResetButton();
  previewToggleEl.addEventListener('change', syncPreview);
  cameraEl.addEventListener('change', () => localStorage.setItem('voidtube:camera', cameraEl.value));
  audioEl.addEventListener('change', () => localStorage.setItem('voidtube:audio', audioEl.value));
  navigator.mediaDevices?.addEventListener('devicechange', () => { void refreshDevices(); });
  sessionUrlEl.addEventListener('click', () => sessionUrlEl.select());
  sessionEl.addEventListener('click', () => {
    if (sessionActive) stopSession();
    else void startSession();
  });
  void refreshDevices();

  void refresh().then((models) => {
    const last = models.find((m) => m.id === localStorage.getItem('voidtube:last')) || models[0];
    if (last) void loadModel(last);
    else setStatus('Upload a .zip to get started.');
  });
}
