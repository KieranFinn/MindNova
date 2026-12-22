import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, generateBigBang, getBigBang } from '../../shared/api';
import type { BigBangReport } from '../../shared/types';

export interface ReportState {
  report: BigBangReport | null;
  loading: boolean;
  generating: boolean;
  progress: number;
  stage: string;
  error: string;
}

export const EMPTY_REPORT: ReportState = {
  report: null, loading: false, generating: false, progress: 0, stage: '', error: '',
};

/** 每个区域一份报告状态。放在面板外面：关掉面板、切到别的区域，生成都继续，也不会串到别的区域。 */
export function useReports() {
  const [reports, setReports] = useState<Record<string, ReportState>>({});
  const running = useRef(new Map<string, AbortController>());

  const patch = useCallback((regionId: string, change: (state: ReportState) => Partial<ReportState>) => {
    setReports((current) => {
      const state = current[regionId] ?? EMPTY_REPORT;
      return { ...current, [regionId]: { ...state, ...change(state) } };
    });
  }, []);

  const loadReport = useCallback(async (regionId: string) => {
    patch(regionId, () => ({ loading: true, error: '' }));
    try {
      const report = await getBigBang(regionId);
      // 读的时候新报告可能刚生成好，别用旧的盖掉
      patch(regionId, (state) => (
        state.report && report && state.report.createdAt > report.createdAt ? {} : { report }
      ));
    } catch (error) {
      patch(regionId, () => ({ error: errorText(error, '报告加载失败') }));
    } finally {
      patch(regionId, () => ({ loading: false }));
    }
  }, [patch]);

  const generateReport = useCallback(async (regionId: string) => {
    if (running.current.has(regionId)) return;
    const controller = new AbortController();
    running.current.set(regionId, controller);
    patch(regionId, () => ({ generating: true, progress: 0, stage: '', error: '' }));
    try {
      const report = await generateBigBang(
        regionId,
        (progress, stage) => patch(regionId, () => ({ progress, stage })),
        controller.signal,
      );
      patch(regionId, () => ({ report }));
    } catch (error) {
      if (!controller.signal.aborted) patch(regionId, () => ({ error: errorText(error, '报告生成失败') }));
    } finally {
      running.current.delete(regionId);
      patch(regionId, () => ({ generating: false }));
    }
  }, [patch]);

  const cancelReport = useCallback((regionId: string) => running.current.get(regionId)?.abort(), []);

  useEffect(() => {
    const active = running.current;
    return () => active.forEach((controller) => controller.abort());
  }, []);

  return { reports, loadReport, generateReport, cancelReport };
}
