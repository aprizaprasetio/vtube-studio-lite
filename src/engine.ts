// Ayagami renderer for the session viewer (`?engine=wasm`). Run `bun run wasm` first.
import type { ModelMeta } from './backend';
import { lookToParams, pointerLook } from './params';
import { placement, toPreset, type Preset } from './presets';

interface ParamsSnapshot {
  preset?: Preset;
  params?: Record<string, number>;
  zoom?: number;
  offset?: number[];
  tracking?: boolean;
}

interface Model3 {
  FileReferences?: { Moc?: string; Textures?: string[] };
}

interface WasmEngine {
  load(moc: Uint8Array, textures: Uint8Array[]): void;
  model_width(): number;
  model_height(): number;
  set_param(id: string, value: number): void;
  set_view(scale: number, x: number, y: number, cssWidth: number, cssHeight: number): void;
  resize(width: number, height: number): void;
  frame(): void;
  free(): void;
}

interface WasmGlue {
  default: () => Promise<unknown>;
  Engine: {
    create(canvas: HTMLCanvasElement, width: number, height: number): Promise<WasmEngine>;
  };
}

const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

export async function startWasmEngine(
  modelId: string | null,
  showError: (message: string) => void,
): Promise<void> {
  const canvas = document.getElementById('stage') as HTMLCanvasElement;
  const glueUrl = '/wasm/vtube_engine.js';
  let wasm: WasmGlue;
  try {
    wasm = (await import(/* @vite-ignore */ glueUrl)) as WasmGlue;
    await wasm.default();
  } catch (err) {
    showError(`The Rust renderer is not built — run "bun run wasm" (${describe(err)}).`);
    return;
  }

  const query = new URLSearchParams(location.search);
  let preset = toPreset(query.get('preset'));
  let framing = { zoom: 1, ox: 0, oy: 0 };
  const cssSize = () => ({
    width: canvas.clientWidth || window.innerWidth,
    height: canvas.clientHeight || window.innerHeight,
  });
  const setCanvasSize = () => {
    const { width, height } = cssSize();
    canvas.width = Math.max(1, Math.round(width * dpr()));
    canvas.height = Math.max(1, Math.round(height * dpr()));
  };

  setCanvasSize();
  let engine: WasmEngine;
  try {
    engine = await wasm.Engine.create(canvas, canvas.width, canvas.height);
  } catch (err) {
    showError(`This webview could not create a WebGL2 context (${describe(err)}).`);
    return;
  }

  try {
    const models = (await (await fetch('/api/models')).json()) as ModelMeta[];
    const entry = models.find((m) => m.id === modelId) ?? models[0];
    if (!entry) {
      showError('No model available — import one in VoidTube Studio Lite.');
      return;
    }
    const url = (relative: string) =>
      `/files/${entry.id}/${relative.split('/').map(encodeURIComponent).join('/')}`;
    const model3 = (await (await fetch(url(entry.model))).json()) as Model3;
    const refs = model3.FileReferences ?? {};
    if (!refs.Moc) throw new Error('model3.json has no FileReferences.Moc');
    const dir = entry.model.slice(0, entry.model.lastIndexOf('/') + 1);
    const bytes = async (relative: string) =>
      new Uint8Array(await (await fetch(url(relative))).arrayBuffer());
    const [moc, textures] = await Promise.all([
      bytes(dir + refs.Moc),
      Promise.all((refs.Textures ?? []).map((texture) => bytes(dir + texture))),
    ]);
    engine.load(moc, textures);
  } catch (err) {
    console.error(err);
    showError(`Could not load the model: ${describe(err)}`);
    return;
  }

  const modelWidth = engine.model_width();
  const modelHeight = engine.model_height();

  // the session page follows its own cursor; until it sees one, it keeps the app's
  let tracking = false;
  const look = { x: 0, y: 0 };
  let lookTo: { x: number; y: number } | null = null;
  window.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    lookTo = pointerLook(event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height);
  });

  const fit = () => {
    const { width, height } = cssSize();
    const at = placement(preset, width, height, modelWidth, modelHeight, framing.zoom, framing.ox, framing.oy);
    engine.set_view(at.scale, at.x, at.y, width, height);
  };

  const resize = () => {
    setCanvasSize();
    engine.resize(canvas.width, canvas.height);
    fit();
  };
  window.addEventListener('resize', resize);
  fit();

  const poll = async () => {
    try {
      const res = await fetch('/params', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as ParamsSnapshot;
      for (const [id, value] of Object.entries(data.params ?? {})) engine.set_param(id, value);
      tracking = data.tracking === true;
      const next = toPreset(data.preset);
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
  };

  void poll();
  setInterval(() => { void poll(); }, 33);

  const frame = () => {
    try {
      if (lookTo) {
        look.x += (lookTo.x - look.x) * 0.25;
        look.y += (lookTo.y - look.y) * 0.25;
        const p = lookToParams(look.x, look.y);
        engine.set_param('ParamEyeBallX', p.ParamEyeBallX);
        engine.set_param('ParamEyeBallY', p.ParamEyeBallY);
        if (!tracking) {
          engine.set_param('ParamAngleX', p.ParamAngleX);
          engine.set_param('ParamAngleY', p.ParamAngleY);
          engine.set_param('ParamAngleZ', p.ParamAngleZ);
          engine.set_param('ParamBodyAngleX', p.ParamBodyAngleX);
        }
      }
      engine.frame();
    } catch (err) {
      console.error(err);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
