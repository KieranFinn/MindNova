import { useEffect, useLayoutEffect, useState } from 'react';
import { getModelSettings, readLocalIntent } from '../../shared/api';
import { displayModelVersion } from '../../shared/modelIntent';
import { localAddress, originOf } from '../../shared/profileTemplate';
import { realModelOnly } from '../../shared/shell';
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

  // 下载属于本机引擎。关闭设置不打断传输，完成后即停止轮询，不替之前的聊天补发请求。
  const local = settings?.localIntent;
  useEffect(() => {
    if (!local?.target) return;
    const controller = new AbortController();
    const poll = () => readLocalIntent(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setSettings(prev => prev?.localIntent === local ? { ...prev, localIntent: next } : prev);
    }, () => {
      if (!controller.signal.aborted) timer = setTimeout(poll, 4000);
    });
    let timer = setTimeout(poll, 850);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [local]);

  const retrySettings = !settings && failed ? () => {
    setFailed(false);
    setAttempt(current => current + 1);
  } : undefined;
  useLayoutEffect(() => {
    displayModelVersion(settings?.version);
    return () => displayModelVersion(undefined);
  }, [settings?.version]);
  const needsModel = realModelOnly && !!settings && (settings.provider === 'fake'
    || !settings.model.trim() || !settings.baseUrl.trim()
    || !(settings.chatReady ?? (localAddress(settings.baseUrl) || settings.keyOrigins.includes(originOf(settings.baseUrl)))));
  return { settings, setSettings, retrySettings, needsModel };
}
