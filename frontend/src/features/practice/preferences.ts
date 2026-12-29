import { useSyncExternalStore } from 'react';
import { preferences } from '../../shared/preferences';
import { installedRevision, originOf } from '../../shared/profileTemplate';
import type { ModelSettings } from '../../shared/types';

const pauseKey = (id:string) => 'mindnova.practice.paused.' + id;
const coachKey = 'mindnova.practice.localCoach';
const subscribers = new Set<()=>void>();
function subscribe(watch:()=>void) {
  subscribers.add(watch);
  window.addEventListener('storage',watch);
  return ()=>{ subscribers.delete(watch); window.removeEventListener('storage',watch); };
}

export function recipient(settings:ModelSettings|null) {
  const model = settings?.taskModels?.practice ?? settings;
  if (model?.provider !== 'openai' || settings?.version === undefined || !model.model) return '';
  return JSON.stringify([settings.version,originOf(model.baseUrl),model.model]);
}

export function localModel(settings:ModelSettings|null) {
  const local = settings?.localIntent;
  return local?.target ? undefined : installedRevision(local);
}

function notify() {
  for (const update of subscribers) update();
}

// 连续练习随作答生效。暂停只属于这组练习，不让旧版的开关、接收方或每日计数影响新练习。
export const paused = (id:string) => preferences.getItem(pauseKey(id)) === '1';
export function usePause(id:string) {
  const stopped = useSyncExternalStore(subscribe,()=>paused(id));
  return { stopped, setPaused(value:boolean) {
    if (value) preferences.setItem(pauseKey(id),'1');
    else preferences.removeItem(pauseKey(id));
    notify();
  }};
}

function localEnabled() {
  const value = preferences.getItem(coachKey);
  if (value !== null) return value === 'on';
  // 旧版中明确关闭过本机调序的用户保留原选择。
  try { return JSON.parse(preferences.getItem('mindnova.practice.continuous.v1') ?? '{}')?.local !== false; }
  catch { return false; }
}

export function useLocalCoach() {
  const enabled = useSyncExternalStore(subscribe,localEnabled);
  return { enabled, toggle() {
    preferences.setItem(coachKey,enabled?'off':'on');
    notify();
  }};
}
