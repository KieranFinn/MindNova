import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { localAddress, originOf } from '../../shared/profileTemplate';
import type { ModelSettings } from '../../shared/types';

export const AnalysisSettings = createContext<ModelSettings | null>(null);

const scopes = {
  practice: '生题使用本轮问答、可见前文、近期题干与考点。如有图解，会一起参考框架和参数，预先准备各题的路径。不发送作答记录',
  diagram: '绘图和案例讲解会使用这轮问答、此前分支的可见上下文、已生成的图及本回答的练习与标准解析，过长时节选。不发送作答记录',
  lesson: '审图和案例讲解会发送图解结构、当前参数、对应问答、可见前文及本回答的练习与标准解析。不发送作答记录。修正存为新版本',
  followUps: '追问将发送本轮问答和路径标题',
  knowledge: '提取知识将发送所选问答和回答编号',
  report: 'Big Bang 只发送预览中的本区域对照材料',
};

export interface Target { version: number; note: string }

export function useTarget(task: keyof typeof scopes): Target | null {
  const settings = useContext(AnalysisSettings);
  if (settings?.version === undefined) return null;
  const direct = task === 'diagram' || task === 'lesson' || task === 'practice';
  const model = direct ? settings : settings.taskModels?.[task] ?? settings;
  const remote = model.provider === 'openai' && !localAddress(model.baseUrl);
  const label = model.profileName ? `${model.profileName} · ${model.model}` : model.model;
  if (task === 'report') {
    if (model.provider === 'fake') return null;
    const recipient = remote ? `${label} · ${originOf(model.baseUrl)}` : `本机模型 ${label}`;
    return { version: settings.version, note: `发给 ${recipient}，1 次，可停止${remote ? '，可能收费' : ''}。` };
  }
  if (direct) {
    const note = model.provider === 'fake' ? '请在设置中连接聊天模型。'
      : `${scopes[task]}。使用当前聊天模型「${label}」${originOf(model.baseUrl)}，${task === 'practice' ? '无图 1 次，有图最多 2 次' : '最多 2 次'}，可停止。`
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
export function useAnalysisAction(task: 'followUps' | 'knowledge' | 'diagram' | 'lesson' | 'practice') {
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
