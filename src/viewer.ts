import type { Application } from 'pixi.js';
import type { Cubism4InternalModel, Live2DModel as Live2DModelClass } from 'pixi-live2d-display/cubism4';
import { lookToParams, pointerLook } from './params';
import { placement, toPreset, type Preset } from './presets';
import type { ModelMeta } from './backend';

declare global {
  interface Window { Live2DCubismCore?: unknown }
}

type Model = Live2DModelClass<Cubism4InternalModel>;

const query = new URLSearchParams(location.search);
const modelId = query.get('id');
let preset: Preset = toPreset(query.get('preset'));
let framing = { zoom: 1, ox: 0, oy: 0 };
let tracked: Record<string, number> = {};
// face tracking drives the head, so the pointer only moves the eyes then
let tracking = false;
let autoBlink: Cubism4InternalModel['eyeBlink'];

function showError(message: string): void {
  const el = document.getElementById('error')!;
  el.textContent = message;
  el.hidden = false;
}

// the wasm path skips Cubism Core, so load it only for the PIXI renderer
function loadCore(): Promise<boolean> {
  if (window.Live2DCubismCore) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/vendor/live2dcubismcore.min.js';
    script.onload = () => resolve(Boolean(window.Live2DCubismCore));
    script.onerror = () => resolve(false);
    document.head.append(script);
  });
}

if (query.get('engine') === 'wasm') {
  void import('./engine')
    .then((engine) => engine.startWasmEngine(modelId, showError))
    .catch((err) => showError(`Could not start the Rust renderer: ${err instanceof Error ? err.message : String(err)}`));
} else {
  void loadCore().then((ready) => {
    if (!ready) {
      showError('Live2D Cubism Core is missing — rebuild the app.');
      return;
    }
    void start();
  });
}

async function start(): Promise<void> {
  const PIXI = await import('pixi.js');
  const { Live2DModel } = await import('pixi-live2d-display/cubism4');
  Live2DModel.registerTicker(PIXI.Ticker);

  const canvas = document.getElementById('stage') as HTMLCanvasElement;
  let app: Application;
  try {
    app = new PIXI.Application({
      view: canvas,
      resizeTo: window,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio, 2),
    });
  } catch (err) {
    console.error(err);
    showError('This webview could not create a WebGL context.');
    return;
  }

  let model: Model | null = null;
  let modelSize = { width: 1, height: 1 };

  // the session page follows its own cursor; until it sees one, it keeps the app's
  const look = { x: 0, y: 0 };
  let lookTo: { x: number; y: number } | null = null;
  window.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    lookTo = pointerLook(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
  });
  app.ticker.add(() => {
    if (!lookTo) return;
    look.x += (lookTo.x - look.x) * 0.25;
    look.y += (lookTo.y - look.y) * 0.25;
  });

  function fit(): void {
    if (!model) return;
    const { width, height } = app.screen;
    const at = placement(preset, width, height, modelSize.width, modelSize.height, framing.zoom, framing.ox, framing.oy);
    model.scale.set(at.scale);
    model.position.set(at.x, at.y);
  }
  app.renderer.on('resize', fit);

  // same timing as the app: tracked values land after motions, before the draw
  function applyTracked(): void {
    if (!model) return;
    const core = model.internalModel.coreModel;
    for (const [id, value] of Object.entries(tracked)) core.setParameterValueById(id, value);
    if (!lookTo) return;
    const p = lookToParams(look.x, look.y);
    core.setParameterValueById('ParamEyeBallX', p.ParamEyeBallX);
    core.setParameterValueById('ParamEyeBallY', p.ParamEyeBallY);
    if (tracking) return;
    core.setParameterValueById('ParamAngleX', p.ParamAngleX);
    core.setParameterValueById('ParamAngleY', p.ParamAngleY);
    core.setParameterValueById('ParamAngleZ', p.ParamAngleZ);
    core.setParameterValueById('ParamBodyAngleX', p.ParamBodyAngleX);
  }

  // the app drives the eyes while it tracks a face; the model's own blink would
  // otherwise set them back to open after these values are applied
  function syncAutoBlink(): void {
    if (!model) return;
    model.internalModel.eyeBlink = 'ParamEyeLOpen' in tracked ? undefined : autoBlink;
  }

  try {
    const models = await (await fetch('/api/models')).json() as ModelMeta[];
    const entry = models.find((m) => m.id === modelId) ?? models[0];
    if (!entry) {
      showError('No model available — import one in VoidTube Studio Lite.');
      return;
    }
    const url = `/files/${entry.id}/${entry.model.split('/').map(encodeURIComponent).join('/')}`;
    // look-at comes from the pointer here and from pushed parameters, not hit-testing
    model = (await Live2DModel.from(url, { autoInteract: false })) as unknown as Model;
    modelSize = {
      width: model.internalModel.width / model.scale.x,
      height: model.internalModel.height / model.scale.y,
    };
    model.anchor.set(0.5, 0.5);
    app.stage.addChild(model);
    fit();

    autoBlink = model.internalModel.eyeBlink;
    syncAutoBlink();
    model.internalModel.on('afterMotionUpdate', applyTracked);
  } catch (err) {
    console.error(err);
    showError(`Could not load the model: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  async function poll(): Promise<void> {
    try {
      const res = await fetch('/params', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json() as { preset?: Preset; params?: Record<string, number>; zoom?: number; offset?: number[]; tracking?: boolean };
      tracked = data.params ?? {};
      tracking = data.tracking === true;
      syncAutoBlink();
      const next: Preset = toPreset(data.preset);
      const zoom = Number(data.zoom) || 1;
      const ox = Number(data.offset?.[0]) || 0;
      const oy = Number(data.offset?.[1]) || 0;
      if (next !== preset || zoom !== framing.zoom || ox !== framing.ox || oy !== framing.oy) {
        preset = next;
        framing = { zoom, ox, oy };
        fit();
      }
    } catch {
      // the app may be restarting; keep the last pose
    }
  }

  void poll();
  setInterval(() => { void poll(); }, 33);
}
