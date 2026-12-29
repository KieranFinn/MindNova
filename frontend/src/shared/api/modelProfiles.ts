import type { Capability, ConnectionCheck, IntentSource, ModelProfiles, ProfileTemplate, TaskAssignments } from '../types';
import { paid, request } from './core';
export { profileFor } from '../profileTemplate';

const PROFILES = '/settings/model-profiles';
const at = (id: string) => `${PROFILES}/${encodeURIComponent(id)}`;

export const getModelProfiles = (signal?: AbortSignal) => request<ModelProfiles>(PROFILES, 'GET', undefined, signal);

export const saveModelProfile = (id: string, expectedVersion: number, template: ProfileTemplate, apiKey: string | null) =>
  request<ModelProfiles>(at(id), 'PUT', { ...template, apiKey, expectedVersion });

export const removeModelProfile = (id: string, expectedVersion: number) =>
  request<ModelProfiles>(`${at(id)}?expectedVersion=${expectedVersion}`, 'DELETE');

export const assignModelTasks = (expectedVersion: number, defaultId: string, tasks: TaskAssignments, intentSource?: IntentSource) =>
  request<ModelProfiles>('/settings/model-tasks', 'PUT', { expectedVersion, defaultId, tasks, intentSource });

export const testModelProfile = (id: string, expectedVersion: number, capability: Capability, signal?: AbortSignal) =>
  paid((requestId) => request<ConnectionCheck>(`${at(id)}/test`, 'POST', { capability, expectedVersion, requestId }, signal), { signal });
