import { useSyncExternalStore } from 'react';
import { preferences } from './preferences';
import { originOf } from './profileTemplate';
import type { ModelSettings } from './types';

type Task = 'coach' | 'nodeContext';
const prefix = 'mindnova.task.access.';
function recipient(settings: ModelSettings | null, task: Task) {
  const model = settings?.taskModels?.[task];
  if (settings?.version === undefined || model?.provider !== 'openai' || !model.model || !originOf(model.baseUrl)) return;
  return JSON.stringify([settings.version, task, model.profileName, originOf(model.baseUrl), model.model]);
}

/** 自动发送的授权按任务和已保存的连接版本隔离。旧的本地开关绝不授权 API。 */
export function permits(settings: ModelSettings | null, task: Task) {
  const target = recipient(settings, task);
  return !!target && target === preferences.getItem(prefix + task);
}
const changes = new Set<() => void>();
function subscribe(update: () => void) {
  changes.add(update);
  window.addEventListener('storage', update);
  return () => {
    changes.delete(update);
    window.removeEventListener('storage', update);
  };
}

export function useTaskPermission(settings: ModelSettings | null, task: Task) {
  const target = recipient(settings, task);
  const allowed = useSyncExternalStore(subscribe, () => permits(settings, task));
  const model = settings?.taskModels?.[task];
  return {
    model, allowed, recipient: target && model ? model.model + ' · ' + originOf(model.baseUrl) : '',
    toggle() {
      if (target && !allowed) preferences.setItem(prefix + task, target);
      else preferences.removeItem(prefix + task);
      for (const notify of changes) notify();
    },
  };
}
