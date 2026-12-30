import { ApiError, errorText, isLost, request, watchReceipt, type Receipt } from '../../shared/api/core';
import { UnconfirmedReceipt } from '../../shared/once';
import { preferences } from '../../shared/preferences';
import type { Target } from './AnalysisAccess';

export const labels = { diagram: '图解', lesson: '图解', practice: '生题' };
export type Kind = keyof typeof labels;
export type Source = { nodeId: string; regionId?: string; messageId: string; revision?: string };
export type Result = { status: 'success' | 'failed' | 'cancelled'; message: string };
type Origin = Source & { kind: Kind; startedAt: number; requestId?: string };
export type Job = Origin & {
  key: string; owner: symbol; controller: AbortController; target: Target | null;
  phase: string; stopping: boolean; waiting?: boolean; result?: Result;
};

export function taskKey(kind: Kind, source: Source) {
  // 讲解和新图共用入口。
  return JSON.stringify([kind === 'lesson' ? 'diagram' : kind, source.nodeId, source.messageId, source.revision]);
}

const pendingKey = 'mindnova.pending-analysis.v1';
const listeners = new Set<() => void>();
let jobs: Job[] = [];
export const snapshot = () => jobs;
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const findTask = (key: string) => jobs.find(job => job.key === key);

function publish(next: Job[], save = false) {
  jobs = next;
  if (save) {
    // 仅保存未结束的回执索引。问题、回答、结果、模型配置与控制器都不进入网站存储。
    const pending = jobs.filter(j => j.requestId && !j.result)
      .map(({requestId,kind,startedAt,nodeId,regionId,messageId,revision}) =>
        ({requestId,kind,startedAt,nodeId,regionId,messageId,revision}));
    if (pending.length) preferences.setItem(pendingKey, JSON.stringify(pending));
    else preferences.removeItem(pendingKey);
  }
  for (const listener of listeners) listener();
}

function update(job: Job, patch: Partial<Job>) {
  const current = findTask(job.key);
  // 生成调用的 finally 也可能报告结束。进入待核对后只允许新的回执查询改变状态。
  if (!current || current.controller !== job.controller || current.result || current.waiting) return;
  const changed = { ...current, ...patch };
  const others = jobs.filter(item => item !== current);
  let ended = 0;
  publish([changed, ...others].filter(item => !item.result || ++ended <= 24), !!(patch.result || patch.requestId));
}

export function clearTasks(job?: Job) {
  publish(jobs.filter(item => !item.result || (job && item !== job)));
}
export function stopTask(job: Job) {
  if (job.result || job.waiting || job.controller.signal.aborted || findTask(job.key)?.controller !== job.controller) return;
  update(job, { stopping: true });
  job.controller.abort();
}

function create(origin: Origin, owner: symbol, target: Target | null, phase: string): Job {
  return { ...origin, key: taskKey(origin.kind, origin), controller: new AbortController(),
    phase, owner, target, stopping: false };
}

export function startTask(kind: Kind, source: Source, target: Target | null, owner: symbol, phase: string) {
  if (!target) return;
  const job = create({ ...source, kind, startedAt: Date.now() }, owner, target, phase);
  // 同回答的题与图相互引用。同步抢占，防止双击或两个视图重复发出请求。
  if (jobs.some(item => !item.result && item.nodeId === source.nodeId &&
    item.messageId === source.messageId && item.revision === source.revision)) return;
  const { signal } = job.controller;
  watchReceipt(signal, requestId => update(job, { requestId }));
  publish([job, ...jobs.filter(item => item.key !== job.key)]);
  return {
    signal, version: target.version,
    stop: () => stopTask(job),
    progress: (phase: string) => update(job, { phase }),
    finish: (message = labels[kind] + '已完成。') => update(job, { result: { status: 'success', message } }),
    fail(cause: unknown, fallback: string) {
      if (findTask(job.key)?.requestId && (cause instanceof UnconfirmedReceipt || isLost(cause) ||
        (cause instanceof ApiError && cause.code === 'stop_unconfirmed'))) {
        unconfirmed(job);
        return;
      }
      const cancelled = cause instanceof ApiError && cause.code === 'operation_cancelled';
      update(job, { result: cancelled ? { status: 'cancelled', message: '已停止。' } :
        { status: 'failed', message: errorText(cause, fallback) } });
    },
  };
}

// 未能确认与明确失败分开处理。保留原回执，直到确认结果或用户自行核对后移除。
function unconfirmed(job: Job) {
  update(job, { waiting: true, stopping: false, phase: '结果待核对。未重新生成，请先核对原会话，避免重复收费。' });
}

export function checkAgain(job: Job) {
  if (!job.waiting || findTask(job.key) !== job) return;
  const next = create(job, Symbol(), job.target, '正在重新核对回执…');
  next.waiting = false;
  publish(jobs.map(item => item === job ? next : item));
  void reconcile(next);
}

export function forgetReceipt(job: Job) {
  if (job.waiting && findTask(job.key) === job) publish(jobs.filter(item => item !== job), true);
}

// 重新打开应用时，原来的连接已不在。只核对回执，绝不重发生成请求。
async function reconcile(job: Job) {
  const path = '/operations/' + job.requestId;
  const { signal } = job.controller;
  const stop = () => { void request(path + '/cancel', 'POST', { preventStart: true }).catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  let missed = 0;
  let stoppedChecks = 0;
  try {
    while (true) {
      const receipt = await request<Receipt>(path).catch(() => null);
      if (receipt?.state === 'committed') {
        update(job, { result: { status: 'success', message: '已确认保存，可回到原会话查看。' } });
        return;
      }
      if (receipt?.state === 'cancelled') {
        update(job, { result: { status: 'cancelled', message: '已停止。' } });
        return;
      }
      if (receipt?.state === 'failed') {
        update(job, { result: { status: 'failed', message: '已确认任务未完成。' } });
        return;
      }
      if (receipt?.state === 'running') missed = 0;
      else if (receipt || ++missed >= 5) break;
      if (signal.aborted && ++stoppedChecks >= 5) break;
      await new Promise(resolve => window.setTimeout(resolve, 1500));
    }
    unconfirmed(job);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

let restored = false;
export function restoreTasks() {
  if (restored) return;
  restored = true;
  let saved: unknown;
  try { saved = JSON.parse(preferences.getItem(pendingKey) || '[]'); } catch { return; }
  if (!Array.isArray(saved) || !saved.length) return;
  const keys = new Set(jobs.map(job => job.key));
  const pending: Job[] = [];
  for (const entry of saved) {
    if (!entry || typeof entry.kind !== 'string' || !Object.prototype.hasOwnProperty.call(labels, entry.kind) ||
        typeof entry.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(entry.requestId) ||
        !Number.isFinite(entry.startedAt) || typeof entry.nodeId !== 'string' ||
        typeof entry.messageId !== 'string' ||
        [entry.regionId,entry.revision].some(value => value !== undefined && typeof value !== 'string')) continue;
    const { kind, nodeId, regionId, messageId, revision, startedAt, requestId } = entry;
    const job = create({ kind, nodeId, regionId, messageId, revision, startedAt, requestId }, Symbol(), null, '正在核对上次任务…');
    if (keys.has(job.key)) continue;
    keys.add(job.key);
    pending.push(job);
  }
  // 一次恢复有效回执，淘汰旧任务类型和重复索引。
  publish([...jobs, ...pending], pending.length !== saved.length);
  for (const job of pending) void reconcile(job);
}
