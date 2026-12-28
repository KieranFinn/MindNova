import { useEffect, useLayoutEffect, useState } from 'react';
import { getModelSettings } from '../../shared/api';
import { displayModelVersion } from '../../shared/modelIntent';
import { androidDocument } from '../../shared/transport';
import type { ModelSettings } from '../../shared/types';

export function useModelSettings() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  // 只读取配置。慢启动或断线恢复后仍等本人决定何时发送，不排队代发。
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setFailed(true);
    // 原生引擎首次解包可能超过 8 秒。优先等它的启动结果，外加两秒通道兜底。
    }, androidDocument ? 62_000 : 8_000);
    getModelSettings(controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if (value.version == null) setFailed(true);
      else setSettings(value);
    }, () => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt]);

  const retrySettings = !settings && failed ? () => {
    setFailed(false);
    setAttempt(current => current + 1);
  } : undefined;
  useLayoutEffect(() => {
    displayModelVersion(settings?.version);
    return () => displayModelVersion(undefined);
  }, [settings?.version]);
  return { settings, setSettings, retrySettings };
}
