import type { CatalogRequest, ChatQuickInput, ConnectionCheck, ModelCatalog, ModelSettings, ModelSettingsInput, UpdateStatus } from '../types';
import { paid, request } from './core';
import type { LocalIntent, LocalAction, IntentVariant } from '../types';

export const readLocalIntent = (signal?: AbortSignal) =>
  request<LocalIntent>('/settings/local-intent', 'GET', undefined, signal);
export const manageLocalIntent = (command: LocalAction, revision?: string, variant?: IntentVariant) =>
  request<LocalIntent>('/settings/local-intent', 'POST', { command, revision, variant });

export interface RegionUsage {
  id: string;
  name: string;
  bytes: number;
  nodes: number;
  messages: number;
  revision: string;
  linked: boolean;
  busy: boolean;
}
export interface StorageReport {
  database: string;
  usage: {
    regionBytes: number;
    regions: RegionUsage[];
    databaseBytes: number;
    journalBytes: number;
    allocatedBytes?: number;
    reusableBytes: number;
    modelBytes?: number;
    backupBytes?: number;
  };
}
export const getStorage = (signal?: AbortSignal) =>
  request<StorageReport>('/settings/storage?usage=true', 'GET', undefined, signal);
export const getModelSettings = (signal?: AbortSignal) =>
  request<ModelSettings>('/settings/model?includeVersion=true', 'GET', undefined, signal);
export const saveChatQuick = (input: ChatQuickInput) =>
  request<ModelSettings>('/settings/model/quick', 'PUT', input);
export const saveModelSettings = (input: ModelSettingsInput) =>
  request<ModelSettings>('/settings/model', 'PUT', input);
export const getModelCatalog = (input: CatalogRequest, signal: AbortSignal) =>
  request<ModelCatalog>('/settings/model/catalog', 'POST', input, signal);
export const testModelSettings = (input: ModelSettingsInput, signal?: AbortSignal) =>
  paid((requestId) => request<ConnectionCheck>('/settings/model/test', 'POST', { ...input, requestId }, signal), { signal });

export const getUpdate = () => request<UpdateStatus>('/update');
export const checkUpdate = () => request<UpdateStatus>('/update/check', 'POST');
export const downloadUpdate = () => request<UpdateStatus>('/update/download', 'POST');
