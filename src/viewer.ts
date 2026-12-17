import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display/cubism4';
import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4';
import { placement, toPreset, type Preset } from './presets';
import type { ModelMeta } from './backend';

declare global {
  interface Window { Live2DCubismCore?: unknown }
}

type Model = Live2DModel<Cubism4InternalModel>;

Live2DModel.registerTicker(PIXI.Ticker);

const query = new URLSearchParams(location.search);
const modelId = query.get('id');
let preset: Preset = toPreset(query.get('preset'));
let framing = { zoom: 1, ox: 0, oy: 0 };
let tracked: Record<string, number> = {};

function showError(message: string): void {
  const el = document.getElementById('error')!;
  el.textContent = message;
  el.hidden = false;
}

if (!window.Live2DCubismCore) {
  showError('Live2D Cubism Core is missing — rebuild the app.');
} else {
  void start();
}

async function start(): Promise<void> {
  const canvas = document.getElementById('stage') as HTMLCanvasElement;
  let app: PIXI.Application;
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
  }

  try {
    const models = await (await fetch('/api/models')).json() as ModelMeta[];
    const entry = models.find((m) => m.id === modelId) ?? models[0];
    if (!entry) {
      showError('No model available — import one in VoidTube Studio Lite.');
      return;
    }
    const url = `/files/${entry.id}/${entry.model.split('/').map(encodeURIComponent).join('/')}`;
    // the app owns the pointer look-at and pushes it as parameters, so no hit-testing here
    model = (await Live2DModel.from(url, { autoInteract: false })) as unknown as Model;
    modelSize = {
      width: model.internalModel.width / model.scale.x,
      height: model.internalModel.height / model.scale.y,
    };
    model.anchor.set(0.5, 0.5);
    app.stage.addChild(model);
    fit();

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
      const data = await res.json() as { preset?: Preset; params?: Record<string, number>; zoom?: number; offset?: number[] };
      tracked = data.params ?? {};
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
