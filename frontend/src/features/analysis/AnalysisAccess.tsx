import { createContext, useContext } from 'react';
import { localAddress, modelLabel, originOf } from '../../shared/profileTemplate';
import type { ModelSettings } from '../../shared/types';

export const AnalysisSettings = createContext<ModelSettings | null>(null);

const scopes = {
  practice: '生题使用本轮问答、可见前文、近期题干、考点和已有图解。作答后会按需自动补题，可随时暂停。不发送作答记录',
  diagram: '绘图和案例讲解会使用这轮问答、此前分支的可见上下文、可用部件名及本回答的练习与标准解析，过长时节选。不发送作答记录',
  lesson: '审图和案例讲解会发送图解结构、当前参数、对应问答、可见前文及本回答的练习与标准解析。不发送作答记录。修正后只保留最新结果',
  followUps: '追问将发送本轮问答和路径标题',
  report: 'Big Bang 只发送预览中的本区域对照材料',
};

export interface Target { version: number; note: string }

export function useTarget(task: keyof typeof scopes): Target | null {
  const settings = useContext(AnalysisSettings);
  if (settings?.version === undefined) return null;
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
    const note = model.provider === 'fake' ? '请在设置中连接聊天模型。'
      : `${scopes[task]}。使用${override ? '指定模型' : '当前聊天模型'}「${label}」${originOf(model.baseUrl)}，${task === 'practice' ? '每批无图 1 次，有图最多 2 次' : '最多 1 次'}，可停止。`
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
