import { useEffect, useMemo, useReducer, useState, type DependencyList } from 'react';
import { errorText } from './api/core';
import { useEvent } from './useEvent';

/** 只读本机数据。切换范围或离开时取消请求，已在途的回执也不能改写下一页。 */
export function readEffect<T>(load: (signal: AbortSignal) => Promise<T>, show: (value: T) => void, fail: (e: unknown) => void) {
  const job = new AbortController();
  void load(job.signal).then(value => {
    if (!job.signal.aborted) show(value);
  }).catch(error => {
    if (!job.signal.aborted) fail(error);
  });
  return () => job.abort();
}

type Result<T> = { scope: object; data?: T; error?: string };

/** 在读请求发出之前就隐藏其他来源的结果。离场期间只保留当前结果供淡出。 */
export function useRead<T>(sources: DependencyList, load: (signal: AbortSignal) => Promise<T>,
  failure: string | ((cause: unknown) => string), paused = false) {
  const [attempt, retry] = useReducer(n => n + 1, 0);
  const scope = useMemo(() => ({}), [attempt, ...sources]);
  const [result, set] = useState<Result<T>>();
  const read = useEvent(load);
  const describe = useEvent((cause: unknown) => typeof failure === 'string' ? errorText(cause, failure) : failure(cause));
  useEffect(() => {
    if (paused) return;
    return readEffect(read, data => set({ scope, data }), cause => set({ scope, error: describe(cause) }));
  }, [scope, paused, read, describe]);
  const current = result?.scope === scope ? result : undefined;
  return { data: current?.data, error: current?.error, retry };
}
