import type { FigureChange } from '../../shared/api/figures.ts';
import { startingState, validateSpec, type FigureRecord, type FigureState } from './state.ts';
import type { FigureSpec } from './contract.ts';

/** 服务端可调整 JSON 字段的顺序，数组顺序和字段值必须相同。 */
export function sameSpec(a: FigureSpec, b: FigureSpec): boolean {
  if (a === b) return true;
  const canonical = (_: string, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0));
  };
  return JSON.stringify(a, canonical) === JSON.stringify(b, canonical);
}

type Write = (record: FigureRecord, change: FigureChange, requestId: string) => Promise<FigureRecord>;
/** 恢复前如果要先存草稿，在同一个意图内记住下一步要恢复的版本。 */
type Attempt = { record: FigureRecord; request: FigureChange; requestId: string; target?: number };
type Listener = () => void;
export class Changes {
  private listeners = new Set<Listener>();
  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  protected changed() { for (const notify of this.listeners) notify(); }
}

export interface Snapshot {
  record: FigureRecord;
  state: FigureState;
  dirty: boolean;
  writing: boolean;
  restoring?: boolean;
  teaching?: boolean;
  retryAction?: FigureChange['action'];
  retryVersion?: number;
  error?: string;
  conflict?: boolean;
}

/** 每张图只有一条按版本号排队的本地写入通道。可见状态同步改变，网络不会阻塞拖动。 */
export class FigureSession extends Changes {
  private value: Snapshot;
  private timer?: ReturnType<typeof setTimeout>;
  private tail?: Promise<void>;
  private enqueue: Write;
  private concurrent?: FigureRecord;
  private failed?: Attempt;

  constructor(record: FigureRecord, write: Write) {
    super();
    this.value = { record, state: startingState(record.spec, record.state), dirty: false, writing: false };
    this.enqueue = write;
  }
  get = () => this.value;
  private set(part: Partial<Snapshot>) {
    // 参数和视角变动共用原场景，避免写入回执触发二次创建 WebGL 或 Worker。
    if (part.record && sameSpec(part.record.spec, this.value.record.spec)) {
      part.record = { ...part.record, spec: this.value.record.spec };
    }
    this.value = { ...this.value, ...part };
    this.changed();
  }
  receive(record: FigureRecord, discard = false) {
    const current = this.value;
    if (current.record.id !== record.id || current.record.nodeId !== record.nodeId) return;
    if (record.revision < current.record.revision || (!discard && record.revision === current.record.revision)) return;
    if (current.writing || current.restoring || (!discard && this.failed)) {
      // 回执丢失时列表可能读到了本次提交，用原请求核对后再决定是否冲突。
      if ((this.concurrent?.revision ?? 0) < record.revision) this.concurrent = record;
      return;
    }
    if (!discard && current.dirty) return this.conflict();
    this.failed = this.concurrent = undefined;
    this.set({ record, state: startingState(record.spec, record.state), dirty: false, conflict: false,
      error: undefined, retryAction: undefined, retryVersion: undefined });
  }
  private conflict() {
    this.failed = undefined;
    this.set({ conflict: true, retryAction: undefined, retryVersion: undefined, error: '这张图已有更新。本次调整仍留在这里，可先导出再读取最新版本。' });
  }
  change = (state: FigureState) => {
    if (this.value.state === state || this.value.teaching || this.value.restoring || this.value.retryAction === 'restore') return;
    this.set({ state, dirty: true });
    if (this.value.conflict || !this.value.record.id) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.settle, 350);
  };
  settle = () => {
    const { record, dirty, conflict, restoring, retryAction } = this.value;
    if (record.id && dirty && !conflict && !restoring && (!retryAction || retryAction === 'draft')) {
      void this.flush().catch(() => undefined);
    }
  };
  private write(request: FigureChange, target?: number) {
    return this.commit({ record: this.value.record, request, requestId: crypto.randomUUID(), target });
  }
  private async commit(attempt: Attempt) {
    const { record, request, requestId, target } = attempt;
    if (!record.id) throw new Error('回答还没有保存。');
    if (this.value.conflict || (this.failed && this.failed !== attempt)) throw new Error(this.value.error);
    const state = request.action === 'restore' ? this.value.state : request.state;
    this.set({ writing: true, error: undefined, retryAction: undefined, retryVersion: undefined });
    try {
      const next = await this.enqueue(record, request, requestId);
      if (next.id !== record.id || next.nodeId !== record.nodeId || next.revision <= record.revision) {
        throw new Error('未能核对这次保存，请重新读取。');
      }
      if (next.revision !== record.revision + 1 || (this.concurrent?.revision ?? 0) > next.revision) {
        this.conflict();
        throw new Error(this.value.error);
      }
      const latest = this.value.state === state;
      const current = latest && request.action === 'restore' ? startingState(next.spec, next.state) : this.value.state;
      this.failed = undefined;
      this.set({ record: next, state: current, dirty: !latest, writing: false, error: undefined, conflict: false });
      if (next.spec.kind === 'scene' && JSON.stringify(record.state.params) !== JSON.stringify(next.state.params)) {
        window.dispatchEvent(new Event('mindnova:study'));
      }
    } catch (e) {
      const failure = e as { status?: number; code?: string } | null;
      if (this.value.conflict || (failure?.status === 409 && failure.code !== 'figure_busy')) {
        this.conflict();
        this.set({ writing: false });
      } else {
        this.failed = attempt;
        this.set({ writing: false, retryAction: target ? 'restore' : request.action, retryVersion: target,
          error: e instanceof Error ? e.message : '没有保存成功，调整仍保留在本窗口。' });
      }
      throw e;
    } finally { this.concurrent = undefined; }
  }
  private queue(operation: () => Promise<void>) {
    const outcome = this.tail ? this.tail.then(operation) : operation();
    const done = outcome.catch(() => undefined);
    this.tail = done;
    void done.then(() => { if (this.tail === done) this.tail = undefined; });
    return outcome;
  }
  flush = async () => {
    clearTimeout(this.timer);
    if (!this.value.record.id) throw new Error('回答还没有保存。');
    if (this.value.dirty || this.tail) {
      await this.queue(async () => {
        if (this.failed && this.value.retryAction === 'draft') await this.commit(this.failed);
        if (this.value.dirty) await this.write({ action: 'draft', state: this.value.state });
      });
    }
    if (this.value.conflict || this.value.dirty || this.failed || this.value.restoring) {
      throw new Error(this.value.error ?? '图示参数仍在变化，停下来再试。');
    }
    return this.value.record;
  };
  teach = async (send: (saved:FigureRecord)=>Promise<FigureRecord>) => {
    if (this.value.teaching || this.value.restoring) return;
    this.set({teaching:true});
    try {
      const saved = await this.flush();
      const next = await send(saved);
      if (next.id !== saved.id || next.nodeId !== saved.nodeId || next.revision <= saved.revision || next.version <= saved.version || !next.spec.walk || !validateSpec(next.spec)) {
        throw new Error('没有取到对应原图的讲解，请重新读取。');
      }
      this.receive(next);
    } finally { this.set({teaching:false}); }
  };
  save = () => {
    if (this.value.restoring) return Promise.reject(new Error('正在恢复版本。'));
    clearTimeout(this.timer);
    const state = this.value.state;
    return this.queue(() => this.write({ action: 'save', state }));
  };
  /** 先同步锁住所有回答中共享这张图的播放器，直到恢复的最后一条回执。 */
  private restoreVersion(version: number, prior?: Attempt) {
    if (this.value.restoring) return Promise.reject(new Error('正在恢复版本。'));
    clearTimeout(this.timer);
    this.set({ restoring: true });
    return this.queue(async () => {
      try {
        if (prior) {
          if (prior !== this.failed) return;
          await this.commit(prior);
          if (prior.request.action === 'restore') return;
        } else if (this.value.dirty) {
          await this.write({ action: 'draft', state: this.value.state }, version);
        }
        await this.write({ action: 'restore', version }, version);
      } finally { this.set({ restoring: false }); }
    });
  }
  restore = (version: number) => this.restoreVersion(version);
  retry = async () => {
    const attempt = this.failed;
    if (!attempt || this.value.writing || this.value.restoring) return;
    if (attempt.target) return this.restoreVersion(attempt.target, attempt);
    clearTimeout(this.timer);
    await this.queue(async () => {
      if (this.failed === attempt) await this.commit(attempt);
    });
    // 保留按下保存之后的编辑，作为新草稿单独写入。
    this.settle();
  };
  cancelRetry = () => {
    if (!this.failed || this.value.writing || this.value.restoring) return;
    this.failed = undefined;
    this.set({ error: undefined, retryAction: undefined, retryVersion: undefined });
    if (this.concurrent) this.conflict();
    else this.settle();
  };
}
