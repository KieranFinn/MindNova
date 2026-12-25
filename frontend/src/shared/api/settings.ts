import type { ModelSettings, ModelSettingsInput, UpdateStatus } from '../types';
import { request } from './core';

export const getStorage = () => request<{ database: string }>('/settings/storage');
export const getModelSettings = () => request<ModelSettings>('/settings/model');
export const saveModelSettings = (input: ModelSettingsInput) =>
  request<ModelSettings>('/settings/model', 'PUT', input);
export const testModelSettings = (input: ModelSettingsInput) =>
  request<{ ok: boolean; message: string; latencyMs: number | null }>('/settings/model/test', 'POST', input);

export const getUpdate = () => request<UpdateStatus>('/update');
export const checkUpdate = () => request<UpdateStatus>('/update/check', 'POST');
export const downloadUpdate = () => request<UpdateStatus>('/update/download', 'POST');
