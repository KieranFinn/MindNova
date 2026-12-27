import type { ConnectionCheck, ModelSettings, ModelSettingsInput, UpdateStatus } from '../types';
import { paid, request } from './core';

export const getStorage = () => request<{ database: string }>('/settings/storage');
export const getModelSettings = (signal?: AbortSignal) =>
  request<ModelSettings>('/settings/model?includeVersion=true', 'GET', undefined, signal);
export const saveModelSettings = (input: ModelSettingsInput) =>
  request<ModelSettings>('/settings/model', 'PUT', input);
export const testModelSettings = (input: ModelSettingsInput, signal?: AbortSignal) =>
  paid((requestId) => request<ConnectionCheck>('/settings/model/test', 'POST', { ...input, requestId }, signal), { signal });

export const getUpdate = () => request<UpdateStatus>('/update');
export const checkUpdate = () => request<UpdateStatus>('/update/check', 'POST');
export const downloadUpdate = () => request<UpdateStatus>('/update/download', 'POST');
