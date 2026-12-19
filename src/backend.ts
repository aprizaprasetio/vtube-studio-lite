import { invoke } from '@tauri-apps/api/core';
import type { GpuMode } from './gpu';
import type { Preset } from './presets';

export interface ModelMeta {
  id: string;
  name: string;
  model: string;
  createdAt: number;
  /** voidtube:// URL of the model3.json; relative references resolve against it */
  url: string;
}

export const listModels = () => invoke<ModelMeta[]>('list_models');
export const uploadModel = (path: string) => invoke<ModelMeta>('upload_model', { path });
export const deleteModel = (id: string) => invoke<void>('delete_model', { id });

export const startSession = (modelId: string, preset: Preset) =>
  invoke<string>('start_session', { modelId, preset });
export const stopSession = () => invoke<void>('stop_session');

export const getGpuMode = () => invoke<GpuMode>('get_gpu_mode');
export const setGpuMode = (mode: GpuMode) => invoke<GpuMode>('set_gpu_mode', { mode });
export const restartApp = () => invoke<void>('restart_app');
export const pushSessionParams = (preset: Preset, params: Partial<Record<string, number>>, zoom: number, offsetX: number, offsetY: number, tracking: boolean) =>
  invoke<void>('push_session_params', { preset, params, zoom, offsetX, offsetY, tracking });
