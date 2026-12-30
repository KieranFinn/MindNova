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

/** 画面不变，只是补上或换了讲解。 */
export function sameDrawing(a: FigureSpec, b: FigureSpec): boolean {
  const bare = (spec: FigureSpec) => ({ ...spec, walk: undefined, narration: undefined, lesson: undefined }) as FigureSpec;
  return a.kind === b.kind && sameSpec(bare(a), bare(b));
}

type Write = (record: FigureRecord, change: FigureChange, requestId: string) => Promise<FigureRecord>;
type Attempt = { record: FigureRecord; request: FigureChange; requestId: string };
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
  teaching?: boolean;
  retryable?: boolean;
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
  /** 画布只认画面。讲解后到时沿用同一块画布，不重新加载。 */
  drawing: FigureSpec;

  constructor(record: FigureRecord, write: Write) {
    super();
    this.drawing = record.spec;
    this.value = { record, state: startingState(record.spec, record.state), dirty: false, writing: false };
    this.enqueue = write;
  }
  get = () => this.value;
  private set(part: Partial<Snapshot>) {
    // 参数和视角变动共用原场景，避免写入回执触发二次创建 WebGL 或 Worker。
    if (part.record && sameSpec(part.record.spec, this.value.record.spec)) {
      part.record = { ...part.record, spec: this.value.record.spec };
    } else if (part.record && !sameDrawing(part.record.spec, this.drawing)) this.drawing = part.record.spec;
    this.value = { ...this.value, ...part };
    this.changed();
  }
  receive(record: FigureRecord, discard = false) {
    const current = this.value;
    if (current.record.id !== record.id || current.record.nodeId !== record.nodeId) return;
    if (record.revision < current.record.revision || (!discard && record.revision === current.record.revision)) return;
    if (current.writing || (!discard && this.failed)) {
      // 回执丢失时列表可能读到了本次提交，用原请求核对后再决定是否冲突。
      if ((this.concurrent?.revision ?? 0) < record.revision) this.concurrent = record;
      return;
    }
    if (!discard && this.adopt(record)) return;
    if (!discard && current.dirty) return this.conflict();
    this.failed = this.concurrent = undefined;
    this.set({ record, state: startingState(record.spec, record.state), dirty: false, conflict: false,
      error: undefined, retryable: false });
  }
  /** 讲解比画面晚到。等待时调过的参数和视角接着用，稍后按新版本保存。 */
  private adopt(record: FigureRecord) {
    const { state, dirty, record: before } = this.value;
    if (sameSpec(record.spec, before.spec) || !sameDrawing(record.spec, before.spec)) return false;
    const { params, view, series } = state;
    this.failed = this.concurrent = undefined;
    this.set({ record, state: startingState(record.spec, { params, view, series }), writing: false,
      conflict: false, error: undefined, retryable: false });
    if (dirty) this.settle();
    return true;
  }
  private conflict() {
    this.failed = undefined;
    this.set({ conflict: true, retryable: false, error: '这张图已有更新。本次调整仍留在这里，可先导出再读取最新版本。' });
  }
  change = (state: FigureState) => {
    if (this.value.state === state || this.value.teaching) return;
    this.set({ state, dirty: true });
    if (this.value.conflict || !this.value.record.id) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.settle, 350);
  };
  settle = () => {
    const { record, dirty, conflict } = this.value;
    if (record.id && dirty && !conflict) {
      void this.flush().catch(() => undefined);
    }
  };
  private write(request: FigureChange) {
    return this.commit({ record: this.value.record, request, requestId: crypto.randomUUID() });
  }
  private async commit(attempt: Attempt) {
    const { record, request, requestId } = attempt;
    if (!record.id) throw new Error('回答还没有保存。');
    if (this.value.conflict || (this.failed && this.failed !== attempt)) throw new Error(this.value.error);
    const { state } = request;
    this.set({ writing: true, error: undefined, retryable: false });
    try {
      const next = await this.enqueue(record, request, requestId);
      if (next.id !== record.id || next.nodeId !== record.nodeId || next.revision <= record.revision) {
        throw new Error('未能核对这次保存，请重新读取。');
      }
      if (next.revision !== record.revision + 1 || (this.concurrent?.revision ?? 0) > next.revision) {
        if (this.concurrent && this.adopt(this.concurrent)) return;
        this.conflict();
        throw new Error(this.value.error);
      }
      const latest = this.value.state === state;
      this.failed = undefined;
      this.set({ record: next, dirty: !latest, writing: false, error: undefined, conflict: false });
      if (next.spec.kind === 'scene' && JSON.stringify(record.state.params) !== JSON.stringify(next.state.params)) {
        window.dispatchEvent(new Event('mindnova:study'));
      }
    } catch (e) {
      const failure = e as { status?: number; code?: string } | null;
      if (failure?.status === 409 && this.concurrent && this.adopt(this.concurrent)) return;
      if (this.value.conflict || (failure?.status === 409 && failure.code !== 'figure_busy')) {
        this.conflict();
        this.set({ writing: false });
      } else {
        this.failed = attempt;
        this.set({ writing: false, retryable: true,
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
        if (this.failed) await this.commit(this.failed);
        if (this.value.dirty) await this.write({ action: 'draft', state: this.value.state });
      });
    }
    if (this.value.conflict || this.value.dirty || this.failed) {
      throw new Error(this.value.error ?? '图示参数仍在变化，停下来再试。');
    }
    return this.value.record;
  };
  teach = async (send: (saved:FigureRecord)=>Promise<FigureRecord>) => {
    if (this.value.teaching) return;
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
  retry = async () => {
    const attempt = this.failed;
    if (!attempt || this.value.writing) return;
    clearTimeout(this.timer);
    const retry = async () => {
      if (this.failed === attempt) await this.commit(attempt);
    };
    await this.queue(retry);
    this.settle();
  };
}
