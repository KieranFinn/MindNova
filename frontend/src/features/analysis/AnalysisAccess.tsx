import { createContext, useContext } from 'react';
import { onPhone } from '../../shared/shell';
import { useAutomation } from '../../shared/automation';
import { localAddress, modelLabel, originOf } from '../../shared/profileTemplate';
import type { ModelSettings } from '../../shared/types';

export const AnalysisSettings = createContext<ModelSettings | null>(null);

const scopes = {
  practice: '生题使用本轮问答、可见前文、近期题干、考点和已有图解。',
  diagram: '绘图和讲解会使用这轮问答、此前分支的可见上下文和可用部件名，过长时节选',
  lesson: '会发送图解结构、这轮问答和可见前文。关联练习题时另发这条回答的练习与标准解析，不发送作答记录',
  followUps: '追问将发送本轮问答和路径标题',
  report: 'Big Bang 只发送预览中的本区域对照材料',
};

export interface Target { version: number; note: string; recipient?: string }

export function useTarget(task: keyof typeof scopes): Target | null {
  const settings = useContext(AnalysisSettings);
  const mode = useAutomation();
  if (settings?.version === undefined) return null;
  if (onPhone && task !== 'report') return { version: settings.version, note: '' };
  const direct = task === 'diagram' || task === 'lesson' || task === 'practice';
  const override = settings.taskModels?.[task === 'lesson' || task === 'diagram' ? 'illustration' : task];
  const model = override ?? settings;
  const remote = model.provider === 'openai' && !localAddress(model.baseUrl);
  const label = modelLabel(model);
  if (task === 'report') {
    if (model.provider === 'fake') return null;
    const recipient = remote ? `${label} · ${originOf(model.baseUrl)}` : `本机模型 ${label}`;
    return { version: settings.version, note: `发给 ${recipient}，1 次，可停止${remote ? '，可能收费' : ''}。` };
  }
  if (direct) {
    const detail = task !== 'practice' ? scopes[task] : scopes.practice +
      (mode === 'explore' ? '作答后会按需自动补题，可随时暂停。' : '当前模式不自动补题。') + '不发送作答记录';
    const note = model.provider === 'fake' ? '请在设置中连接聊天模型。'
      : `${detail}。使用${override ? '指定模型' : '当前聊天模型'}「${label}」${originOf(model.baseUrl)}，${task === 'practice' ? '每批无图 1 次，有图最多 2 次' : '最多 1 次'}，可停止。`
        + (remote ? '发出后可能收费。' : '使用本机服务。');
    const recipient = model.provider === 'fake' ? undefined
      : remote ? originOf(model.baseUrl) + ' · 可能收费' : '本机服务';
    return { version: settings.version, note, recipient };
  }
  return {
    version: settings.version,
    note: remote ? `${scopes[task]}至「${label}」${originOf(model.baseUrl)}。最多 1 次，可停止，发出后可能收费。` : '',
  };
}

export function Disclosure({ id, target }: { id: string; target: Target | null }) {
  if (onPhone || (target && !target.note)) return null;
  return <p className="analysis-access panel-description" id={id}>{target?.note ?? '还未读取模型设置，暂不发送。'}</p>;
}
