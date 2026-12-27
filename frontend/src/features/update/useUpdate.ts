import { useEffect, useRef, useState } from 'react';
import { checkUpdate, downloadUpdate, errorText, getUpdate } from '../../shared/api';
import { tellShell } from '../../shared/shell';
import { preferences } from '../../shared/preferences';
import type { UpdateStatus } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';

const KEY = 'deep_mind_update_check';
const POLL_MS = 500;

export interface UpdateState {
  /** 空的表示还没读到，或者这个版本不能自动更新。 */
  status: UpdateStatus | null;
  checking: boolean;
  /** 查过了，而且已经是最新。只有自己点了检查才说。 */
  upToDate: boolean;
  error: string;
  automatic: boolean;
  setAutomatic: (on: boolean) => void;
  check: () => Promise<void>;
  install: () => Promise<void>;
}

/** 打开时看一眼有没有新版；点了更新才下载，下载好了请外壳换上。 */
export function useUpdate(): UpdateState {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [upToDate, setUpToDate] = useState(false);
  const [error, setError] = useState('');
  const [automatic, setAutomaticState] = useState(() => preferences.getItem(KEY, 'off') !== 'off');
  // 点过更新才会在下载好之后重新打开，不会自己突然关掉窗口
  const wanted = useRef(false);

  const receive = useEvent((next: UpdateStatus) => {
    setStatus(next.supported ? next : null);
    if (next.message) setError(next.message);
    if (next.stage === 'ready' && wanted.current) {
      wanted.current = false;
      tellShell({ kind: 'update' });
    }
  });

  useEffect(() => {
    getUpdate().then(async (current) => {
      receive(current);
      // 没有网也不用说：这是顺便看一眼，不是你要做的事
      if (current.supported && preferences.getItem(KEY, 'off') !== 'off') receive(await checkUpdate());
    }).catch(() => undefined);
  }, [receive]);

  const downloading = status?.stage === 'downloading';
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => { getUpdate().then(receive).catch(() => undefined); }, POLL_MS);
    return () => clearInterval(timer);
  }, [downloading, receive]);

  return {
    status,
    checking,
    upToDate,
    error,
    automatic,
    setAutomatic: (on) => {
      preferences.setItem(KEY, on ? 'on' : 'off');
      setAutomaticState(on);
    },
    check: useEvent(async () => {
      if (!status) return;
      setChecking(true);
      setError('');
      setUpToDate(false);
      try {
        const next = await checkUpdate();
        receive(next);
        setUpToDate(next.stage === 'none');
      } catch (reason) {
        setError(errorText(reason, '没能检查新版'));
      } finally {
        setChecking(false);
      }
    }),
    install: useEvent(async () => {
      setError('');
      wanted.current = true;
      try {
        receive(await downloadUpdate());
      } catch (reason) {
        wanted.current = false;
        setError(errorText(reason, '没能下载新版'));
      }
    }),
  };
}
