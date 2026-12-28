import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../shared/api/core';
import { readBindings, updateBinding, type Stream, type SyncBinding, type SyncCommand } from '../../shared/api/research';
import { scopedBindings } from './syncStatus';

/** 只在本人查看当前脉络的连接时读取一次。关闭面板可照常聊天，不等本机队列。 */
export function useSyncDirectory(item: Stream, enabled: boolean, reload: () => void) {
  const [data, set] = useState<{item: Stream; origin?: string | null; rows?: SyncBinding[]; error?: string}>();
  const [busy, working] = useState('');
  const [issue, report] = useState<{id: string; text: string}>();
  const active = useRef<AbortController>();
  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    let current = true;
    const timer = setTimeout(() => stop.abort(), 6000);
    readBindings(item.id, stop.signal).then(result => {
      if (current) set({item, origin: result.origin, rows: scopedBindings(result, item.id)});
    }).catch(() => {
      if (current) set({item, error: '会话状态暂不可用。请刷新后核对，仍可管理配对权限。'});
    }).finally(() => clearTimeout(timer));
    return () => { current = false; clearTimeout(timer); stop.abort(); };
  }, [enabled, item]);

  useEffect(() => () => { active.current?.abort(); active.current = undefined; }, []);

  const change = async (command: SyncCommand) => {
    if (!enabled || active.current || data?.item !== item || !data.rows) return false;
    const stop = new AbortController();
    active.current = stop;
    const timer = setTimeout(() => stop.abort(), 20000);
    working(command.connectionId);
    report(undefined);
    try {
      const reply = await updateBinding(item.id, command, stop.signal);
      if (reply?.ok !== true || reply.stream !== item.id || reply.connectionId !== command.connectionId) {
        throw new Error();
      }
      if (command.action === 'retry' || command.action === 'flush') {
        window.dispatchEvent(new Event('mindnova:research-change'));
      }
      return true;
    } catch (cause) {
      if (active.current === stop) report({
        id: command.connectionId,
        text: cause instanceof ApiError && cause.status ? cause.message : '尚未确认操作结果，请先刷新核对。',
      });
      return false;
    } finally {
      clearTimeout(timer);
      if (active.current === stop) {
        active.current = undefined;
        working('');
        reload();
      }
    }
  };
  const current = data?.item.id === item.id && enabled ? data : undefined;
  return { rows: current?.rows, origin: current?.origin, error: current?.error, refreshing: current?.item !== item,
    busy, issue, change, dismiss: () => report(undefined) };
}
