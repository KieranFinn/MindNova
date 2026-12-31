import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEvent } from '../../shared/useEvent';
import { useTarget } from './AnalysisAccess';
import { checkAgain, clearTasks, findTask, labels, snapshot, startTask, stopTask, subscribe, taskKey,
  type Kind, type Result, type Source } from './taskRegistry';

export function useBackgroundAction(kind: Kind, source: Source, onReturn?: (result: Result) => void) {
  const target = useTarget(kind);
  const key = taskKey(kind, source);
  const owner = useRef(Symbol());
  const job = useSyncExternalStore(subscribe, () => findTask(key));
  const returned = useEvent((result: Result) => onReturn?.(result));
  // 页面只持有订阅。另一个视图发起的任务在这里完成时，刷新当前视图的本机结果。
  const previous = useRef(job);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = job;
    if (job?.result && job !== last && job.owner !== owner.current && last?.controller === job.controller) {
      returned(job.result);
    }
  }, [job, returned]);
  const running = !!job && !job.result;
  return {
    target: running ? job.target : target, running, stopping: running && job.stopping,
    startedAt: job?.startedAt ?? 0, phase: job?.phase ?? '',
    error: job?.result?.status === 'failed' ? job.result.message : '',
    cancelled: job?.result?.status === 'cancelled',
    message: job?.result?.status === 'success' ? job.result.message : '',
    waiting: job?.waiting,
    stop: () => { if (job) stopTask(job); },
    check: () => { if (job) checkAgain(job); },
    clear: () => { if (job?.result) clearTasks(job); },
    begin: (phase = '') => startTask(kind, source, target, owner.current, phase),
  };
}

export const useTasks = () => useSyncExternalStore(subscribe, snapshot);
export function useTaskLabels() {
  const tasks = useTasks();
  const active = new Map<string,string>();
  for (const job of tasks) if (!job.result && !active.has(job.nodeId)) {
    active.set(job.nodeId, job.waiting ? '待核对' : job.stopping ? '停止中' : labels[job.kind] + '中');
  }
  return active;
}

export function TaskElapsed({ startedAt }: { startedAt: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = Math.floor((now - startedAt) / 1000);
  return <span aria-hidden="true" className="illustration-time">{seconds > 0 ? seconds + ' 秒' : ''}</span>;
}
