import { useSyncExternalStore } from 'react';
import { preferences } from './preferences';

export const modeNames = { focus: '专注模式', assist: '辅助模式', explore: '探索模式' } as const;
export type AutomationMode = keyof typeof modeNames;
const key = 'mindnova.automation.mode';
const listeners = new Set<() => void>();

/** 模式只约束触发时机。未设置时沿用原有开关和逐模型授权，不能用模式替用户授权。 */
export function automationMode(): AutomationMode {
  const value = preferences.getItem(key, 'focus');
  if (value === null || value === 'explore') return 'explore';
  return value === 'assist' ? value : 'focus';
}

export function selectAutomation(mode: AutomationMode) {
  preferences.setItem(key, mode);
  refresh();
}

function refresh(event?: StorageEvent) {
  if (event && event.key !== null && event.key !== key) return;
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void) {
  if (!listeners.size) window.addEventListener('storage', refresh);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener('storage', refresh);
  };
}

export function useAutomation() {
  return useSyncExternalStore(subscribe, automationMode);
}
