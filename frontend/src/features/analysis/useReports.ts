import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, generateBigBang, getBigBang } from '../../shared/api';
import type { BigBangReport } from '../../shared/types';
import type { Target } from './AnalysisAccess';

export interface ReportState {
  report: BigBangReport | null;
  loading: boolean;
  generating: boolean;
  progress: number;
  stage: string;
  error: string;
  notice?: string;
  target?: Target;
  stopping?: boolean;
}

export const EMPTY_REPORT: ReportState = {
  report: null, loading: false, generating: false, progress: 0, stage: '', error: '',
};

/** 每个区域一份报告状态。放在面板外面：关掉面板、切到别的区域，生成都继续，也不会串到别的区域。 */
export function useReports() {
  const [reports, setReports] = useState<Record<string, ReportState>>({});
  const running = useRef(new Map<string, AbortController>());
  const reads = useRef(new Map<string, symbol>());

  const patch = useCallback((regionId: string, change: (state: ReportState) => Partial<ReportState>) => {
    setReports((current) => {
      const state = current[regionId] ?? EMPTY_REPORT;
      return { ...current, [regionId]: { ...state, ...change(state) } };
    });
  }, []);

  const loadReport = useCallback(async (regionId: string) => {
    const read = Symbol();
    reads.current.set(regionId, read);
    patch(regionId, () => ({ loading: true, error: '' }));
    try {
      const report = await getBigBang(regionId);
      if (reads.current.get(regionId) === read) patch(regionId, () => ({ report }));
    } catch (error) {
      if (reads.current.get(regionId) === read) patch(regionId, () => ({ error: errorText(error, '报告加载失败') }));
    } finally {
      if (reads.current.get(regionId) === read) {
        reads.current.delete(regionId);
        patch(regionId, () => ({ loading: false }));
      }
    }
  }, [patch]);

  const generateReport = useCallback(async (regionId: string, target: Target) => {
    if (running.current.has(regionId)) return;
    const controller = new AbortController();
    running.current.set(regionId, controller);
    patch(regionId, () => ({ generating: true, progress: 0, stage: '', error: '', target, stopping: false, notice: '' }));
    try {
      const report = await generateBigBang(
        regionId,
        (progress, stage) => patch(regionId, () => ({ progress, stage })),
        { signal: controller.signal, version: target.version },
      );
      // 读旧报告和找回刚提交的报告可能交错，不能再用先前读到的空值或其他报告覆盖本次结果。
      reads.current.delete(regionId);
      patch(regionId, () => ({ report, loading: false, error: '' }));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'operation_cancelled') {
        patch(regionId, () => ({ notice: '已停止生成报告。' }));
      } else {
        patch(regionId, () => ({ error: errorText(error, '报告生成失败') }));
      }
    } finally {
      running.current.delete(regionId);
      patch(regionId, () => ({ generating: false, stopping: false, target: undefined }));
    }
  }, [patch]);

  const cancelReport = useCallback((regionId: string) => {
    const controller = running.current.get(regionId);
    if (!controller) return;
    patch(regionId, () => ({ stopping: true }));
    controller.abort();
  }, [patch]);

  useEffect(() => {
    const active = running.current;
    return () => active.forEach((controller) => controller.abort());
  }, []);

  return { reports, loadReport, generateReport, cancelReport };
}
