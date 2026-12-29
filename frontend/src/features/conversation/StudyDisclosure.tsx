import { useContext, useEffect, useState } from 'react';
import { errorText } from '../../shared/api/core';
import { setStudyPolicy, studyPolicy, type Policy } from '../../shared/api/study';
import { useModelRevision } from '../../shared/modelRevision';
import { omit, restoreSelection, selection, watchStudy } from '../../shared/studySelection';
import { readEffect } from '../../shared/useRead';
import type { ContextPart } from '../../shared/types';
import { AnalysisSettings } from '../analysis/AnalysisAccess';

export function useStudyPolicy(nodeId: string, regionId?: string) {
  const [record, set] = useState<{ scope: string; policy: Policy }>();
  const [write, mark] = useState<{ scope: string; error?: string }>();
  const version = useModelRevision();
  const modelVersion = useContext(AnalysisSettings)?.version;
  // 灵感胶囊不属于研究区域。归属、模型或显示位置改变时，旧许可立即失效。
  const scope = nodeId && regionId && regionId !== 'capsules' && modelVersion !== undefined
    ? JSON.stringify([nodeId, regionId, version, modelVersion]) : '';
  const policy = record?.scope === scope ? record.policy : undefined;
  const current = write?.scope === scope ? write : undefined;
  const busy = !!current && current.error === undefined;
  useEffect(() => {
    set(undefined);
    mark(undefined);
    if (!scope) return;
    let cancel: (() => void) | undefined;
    const load = () => {
      cancel?.();
      cancel = readEffect(signal => studyPolicy(nodeId, signal),
        row => set(row.regionId === regionId && row.modelVersion === modelVersion ? { scope, policy: row } : undefined),
        () => set(undefined));
    };
    load();
    const stop = watchStudy(load);
    return () => { cancel?.(); stop(); };
  }, [nodeId, regionId, modelVersion, scope]);
  async function change(next: Pick<Policy, 'chat'>) {
    if (busy || !policy) return;
    const pending = { scope };
    mark(pending);
    let error: string | undefined;
    try {
      await setStudyPolicy(nodeId, policy, next);
      window.dispatchEvent(new Event('mindnova:study'));
    } catch (cause) { error = errorText(cause, '没有保存，仍沿用原设置。'); }
    mark(now => now !== pending ? now : error ? { scope, error } : undefined);
  }
  return { policy, error: current?.error, busy, change };
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return value.map(describe).join('，') || '无';
  if (value && typeof value === 'object') return Object.entries(value)
    .map(([key, entry]) => key + ' ' + describe(entry)).join(' · ') || '无';
  return value == null ? '未记录' : String(value);
}

function readable(text: string) {
  try {
    const values: Record<string, unknown> = JSON.parse(text);
    return Object.entries(values).map(([key, value]) => [key, describe(value)] as const);
  } catch { return [['记录', text] as const]; }
}

export function StudyDisclosure({ nodeId, part, settings }: {
  nodeId: string; part?: ContextPart; settings: ReturnType<typeof useStudyPolicy>;
}) {
  const { policy, busy, error, change } = settings;
  if (!policy || (!policy.hasStudy && !policy.chat)) return null;
  const { skipStudy, omitStudy } = selection(nodeId);
  return <section className="study-disclosure">
    <label><input type="checkbox" checked={policy.chat} disabled={busy}
      onChange={e => void change({ chat: e.target.checked })} />追问时参考本分支的学习记录</label>
    <div>仅限当前研究区域，接收方为 {policy.receiver}。开启后，相关题干、选择、解析及实验参数可能随问题发送。已启用的内置模型可在本机整理问答、参考练习变化做补全。此授权不适用于其他 API。</div>
    {error && <p role="alert">{error}</p>}
    {policy.chat && part?.studyDetails?.map((line, index) => {
      const seq = part.studySeqs?.[index];
      const fields = readable(line);
      return <details key={seq ?? index}>
        <summary>{fields.slice(0, 2).map(([, value]) => value).join(' · ').slice(0, 64)}</summary>
        {fields.map(([key, value]) => <div key={key}><strong>{key}</strong>　{value}</div>)}
        {seq !== undefined && <button type="button" className="text-button" onClick={() => omit(nodeId, seq)}>本次排除这条</button>}
      </details>;
    })}
    {policy.chat && !skipStudy && !!part?.count && <button className="text-button" onClick={() => omit(nodeId)}>本次全部排除</button>}
    {(skipStudy || !!omitStudy.length) && <button type="button" className="text-button"
      onClick={() => restoreSelection(nodeId, 'study')}>恢复本次排除的记录</button>}
  </section>;
}
