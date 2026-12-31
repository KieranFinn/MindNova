import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, generateBigBang, getBigBang, inspectBigBang } from '../../shared/api';
import { preferences } from '../../shared/preferences';
import { watchStudy } from '../../shared/studySelection';
import { useEvent } from '../../shared/useEvent';
import type { BigBangReport, Opportunity, ReportEdition } from '../../shared/types';
import type { Target } from './AnalysisAccess';

export interface ReportState {
  report: BigBangReport | null;
  history: ReportEdition[];
  opportunity: Opportunity | null;
  inspection?: 'ready' | 'failed';
  loading: boolean;
  generating: boolean;
  progress: number;
  stage: string;
  error: string;
  readError?: string;
  notice?: string;
  target?: Target;
  stopping?: boolean;
}

export const EMPTY_REPORT: ReportState = {
  report: null, history: [], opportunity: null, loading: false, generating: false, progress: 0, stage: '', error: '',
};

const quiet = (id: string) => 'mindnova.bigbang.muted.' + id;
const needsLatest = (state?: ReportState) => !state?.report && !state?.history.length && !state?.loading && !state?.generating;

export function hasArchive(state?: ReportState) {
  return Boolean(state && (state.history.length || state.report || state.generating || state.error || state.notice));
}

/** 每个区域各自生成。历史只在主动打开时读，候选复核永远不会发起模型调用。 */
export function useReports() {
  const [reports, setReports] = useState<Record<string, ReportState>>({});
  const running = useRef(new Map<string, AbortController>());
  const reads = useRef(new Map<string, symbol>());
  const inspections = useRef(new Map<string, AbortController>());
  const stamps = useRef(new Map<string, string>());

  const patch = useCallback((regionId: string, change: (state: ReportState) => Partial<ReportState>) => {
    setReports((current) => {
      const state = current[regionId] ?? EMPTY_REPORT;
      const update = change(state);
      if ((Object.keys(update) as Array<keyof ReportState>).every(key => state[key] === update[key])) return current;
      return { ...current, [regionId]: { ...state, ...update } };
    });
  }, []);

  // 仅在拿不到目录也没有正在查看的版本时，尝试读取最近的归档。
  const fallback = useEvent(async (id: string, signal: AbortSignal) => {
    if (!needsLatest(reports[id]) || reads.current.has(id) || running.current.has(id)) return;
    const report = await getBigBang(id);
    if (!signal.aborted && report?.regionId === id) patch(id, state => needsLatest(state) ? { report } : {});
  });

  const inspect = useCallback(async (id: string, reset = false) => {
    if (running.current.has(id)) return; // 完成后已统一复核
    const known = inspections.current;
    known.get(id)?.abort();
    const request = new AbortController();
    known.set(id, request);
    try {
      let data = await inspectBigBang(id, reset ? undefined : stamps.current.get(id), request.signal);
      if ('changed' in data && !request.signal.aborted) data = await inspectBigBang(id, undefined, request.signal);
      if (request.signal.aborted || 'unchanged' in data || 'changed' in data) return;
      const { opportunity, history, stamp } = data;
      stamps.current.set(id, stamp);
      const muted = preferences.getItem(quiet(id));
      patch(id, (state) => ({
        history, inspection: 'ready', opportunity: opportunity?.key === muted ? null : opportunity,
        report: history.some((it) => it.id === state.report?.id && !it.hidden) ? state.report : null,
      }));
    } catch {
      if (request.signal.aborted) return;
      stamps.current.delete(id);
      patch(id, () => ({ opportunity: null, inspection: 'failed' }));
      try { await fallback(id, request.signal); }
      catch { /* 断线时等待下一次本地刷新，不发付费请求。 */ }
    } finally {
      if (known.get(id) === request) known.delete(id);
    }
  }, [fallback, patch]);

  const leave = useCallback((id: string) => {
    inspections.current.get(id)?.abort();
    stamps.current.delete(id);
    reads.current.delete(id);
    patch(id, () => ({ report: null, opportunity: null, inspection: undefined, loading: false }));
  }, [patch]);

  const dismiss = useCallback((id: string, key: string) => {
    preferences.setItem(quiet(id), key);
    patch(id, (state) => state.opportunity?.key === key ? { opportunity: null, notice: '', error: '' } : {});
  }, [patch]);

  const loadReport = useCallback(async (regionId: string, id?: string) => {
    const read = Symbol();
    reads.current.set(regionId, read);
    patch(regionId, (state) => ({
      loading: true, readError: '',
      report: !id || state.report?.id === id ? state.report : null,
    }));
    const finish = (result: Pick<ReportState, 'readError'> | Pick<ReportState, 'report'>) => {
      if (reads.current.get(regionId) !== read) return;
      reads.current.delete(regionId);
      patch(regionId, () => ({ ...result, loading: false }));
    };
    try {
      const report = await getBigBang(regionId, id);
      if (report && (report.regionId !== regionId || (id && report.id !== id))) throw new Error('报告与当前选择不符，请重新读取。');
      finish({ report });
    } catch (error) {
      finish({ readError: errorText(error, 'Big Bang 读取失败') });
    }
  }, [patch]);

  const generateReport = useCallback(async (id: string, target: Target, choice: Opportunity) => {
    if (running.current.has(id)) return;
    const controller = new AbortController();
    running.current.set(id, controller);
    inspections.current.get(id)?.abort();
    patch(id, () => ({ generating: true, progress: 0, stage: '', error: '', target, stopping: false, notice: '' }));
    try {
      const report = await generateBigBang(
        id, (progress, stage) => patch(id, () => ({ progress, stage })),
        { signal: controller.signal, version: target.version, opportunity: choice.token, includeStudy: choice.hasStudy },
      );
      if (report.regionId !== id) throw new Error('无法核对此次报告所属的区域。请先查看归档。');
      reads.current.delete(id);
      patch(id, (state) => ({
        report, opportunity: null, loading: false, error: '', readError: '',
        history: [{ id: report.id, createdAt: report.createdAt, hidden: false }, ...state.history.filter((r) => r.id !== report.id)],
      }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'operation_cancelled') {
        patch(id, () => ({ notice: '已停止这次分析。' }));
      } else {
        patch(id, () => ({ error: errorText(error, 'Big Bang 未完成。') }));
      }
    } finally {
      running.current.delete(id);
      patch(id, () => ({ generating: false, stopping: false, target: undefined }));
      void inspect(id, true);
    }
  }, [patch, inspect]);

  const cancelReport = useCallback((regionId: string) => {
    const controller = running.current.get(regionId);
    if (!controller) return;
    patch(regionId, () => ({ stopping: true }));
    controller.abort();
  }, [patch]);

  useEffect(() => {
    const active = running.current, checking = inspections.current;
    return () => {
      active.forEach((controller) => controller.abort());
      checking.forEach((controller) => controller.abort());
    };
  }, []);
  return { reports, inspect, leave, dismiss, loadReport, generateReport, cancelReport };
}

/** 用提交后的变化唤起一次安静的本地检查。切换区域、停留和回放本身都不提交任何学习事实。 */
export function useOpportunity(
  service: ReturnType<typeof useReports>, regionId: string | undefined, revision: string,
) {
  const { inspect, leave } = service;
  const entered = useRef<string>();
  useEffect(() => {
    if (!regionId) return;
    return () => {
      entered.current = undefined;
      leave(regionId);
    };
  }, [leave, regionId]);
  useEffect(() => {
    if (!regionId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void inspect(regionId), 850);
    };
    // 首次进入时目录和节点已经就绪。只在之后有变化时再做一次合并检查。
    if (entered.current === regionId) check();
    else {
      entered.current = regionId;
      void inspect(regionId, true);
    }
    const stop = watchStudy(check, 'focus');
    return () => { clearTimeout(timer); stop(); };
  }, [inspect, regionId, revision]);
}

/** 新提示等到自然停顿后出现。已经显示的同一项不会随每次敲键反复消失。 */
export function useQuietOffer(candidate: Opportunity | null | undefined, composing: boolean) {
  const [ready, set] = useState('');
  const key = candidate?.key;
  useEffect(() => {
    if (!key || composing || ready === key) return;
    let timer: ReturnType<typeof setTimeout>;
    const listen = () => {
      clearTimeout(timer);
      timer = setTimeout(() => set(key), 1600);
    };
    const events = ['input','pointerdown','keydown','wheel'];
    events.forEach(event => window.addEventListener(event, listen, {passive:true}));
    listen();
    return () => {
      clearTimeout(timer);
      events.forEach(event => window.removeEventListener(event, listen));
    };
  }, [key, ready, composing]);
  return key && ready === key ? candidate : null;
}
