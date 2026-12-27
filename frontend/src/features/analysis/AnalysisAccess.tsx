import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { localAddress, originOf } from '../../shared/profileTemplate';
import type { ModelSettings } from '../../shared/types';

export const AnalysisSettings = createContext<ModelSettings | null>(null);

const scopes = {
  diagram: '绘图和案例讲解会使用这轮问答、此前分支的可见上下文和生成的图，过长时节选对话',
  lesson: '审图和案例讲解会发送图解结构、当前参数、对应问答和此前分支可见的上下文，过长时节选对话。修正存为新版本',
  followUps: '追问将发送本轮问答和路径标题',
  knowledge: '提取知识将发送所选问答和回答编号',
  report: '报告将发送本区域的探索路径和已完成的问答（过长时节选）',
};

export interface Target { version: number; note: string }

export function useTarget(task: keyof typeof scopes): Target | null {
  const settings = useContext(AnalysisSettings);
  if (settings?.version === undefined) return null;
  const model = task === 'diagram' || task === 'lesson' ? settings : settings.taskModels?.[task] ?? settings;
  const remote = model.provider === 'openai' && !localAddress(model.baseUrl);
  const label = model.profileName ? `${model.profileName} · ${model.model}` : model.model;
  if (task === 'diagram' || task === 'lesson') {
    const note = model.provider === 'fake' ? '图解需要接入聊天模型，请在设置中连接。'
      : `${scopes[task]}。使用当前聊天模型「${label}」${originOf(model.baseUrl)}，最多 2 次，可停止。`
        + (remote ? '发出后可能收费。' : '使用本机服务。');
    return { version: settings.version, note };
  }
  return {
    version: settings.version,
    note: remote ? `${scopes[task]}至「${label}」${originOf(model.baseUrl)}。最多 1 次，可停止，发出后可能收费。` : '',
  };
}

export function Disclosure({ id, target }: { id: string; target: Target | null }) {
  if (target && !target.note) return null;
  return <p className="analysis-access panel-description" id={id}>{target?.note ?? '还未读取模型设置，暂不发送。'}</p>;
}

/** 任务进行中保持点击时可见的收件方与配置版本。离开这条回答时，不留下无人能停的请求。 */
export function useAnalysisAction(task: 'followUps' | 'knowledge' | 'diagram' | 'lesson') {
  const target = useTarget(task);
  const controller = useRef<AbortController | null>(null);
  const [active, setActive] = useState<Target | null>(null);
  const [stopping, setStopping] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);
  function begin() {
    if (controller.current || !target) return;
    const pending = new AbortController();
    controller.current = pending;
    setActive(target);
    setStopping(false);
    return {
      version: target.version, signal: pending.signal,
      finish() {
        if (controller.current !== pending) return;
        controller.current = null;
        setActive(null);
        setStopping(false);
      },
    };
  }
  function stop() {
    if (!controller.current) return;
    setStopping(true);
    controller.current.abort();
  }
  return { begin, stop, stopping, running: !!active, target: active ?? target };
}
