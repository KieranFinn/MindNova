import type { Forecast, PartialForecast, Preview } from '../../shared/api/intent.ts';

export type Part = 'chat' | 'first' | 'map' | 'name' | 'opening';
type Failure = 'intent_selection_mismatch' | 'intent_budget' | 'incomplete';
type Job = {
  key: string;
  node: string;
  parts: Part[];
  priority: number;
  studyStamp?: string;
  selection?: boolean;
  send: (signal:AbortSignal, preview:Preview) => Promise<Forecast>;
  commit: (result: Forecast, id: string) => void;
};
type Pending = Job & {
  id: string;
  controller: AbortController;
  finished: Promise<void>;
  finish: () => void;
  started?: boolean;
  frame?: PartialForecast;
};

/** 这里只排队和显示本次状态。换选区时，连失败记录中的旧选区也一起丢弃。 */
export function predictions(onChange: () => void, parallel: number, embedded: boolean) {
  const tasks = new Set<Pending>();
  const failed = new Map<string, Map<Part,Failure>>();
  let selectedKey: string | undefined;
  let nextStart = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = 0;
  function lookup(key: string, part: Part) {
    for (const task of tasks) if (task.key === key && task.parts.includes(part)) return task;
  }
  function flag(key: string, part: Part, reason: Failure = 'incomplete') {
    const parts = failed.get(key) ?? new Map<Part,Failure>();
    failed.set(key, parts.set(part,reason));
    if (failed.size > 32) failed.delete(failed.keys().next().value!);
  }
  function cancel(match: (job: Job) => boolean) {
    let changed = false;
    for (const task of tasks) {
      if (!match(task)) continue;
      tasks.delete(task);
      task.controller.abort();
      task.finish();
      changed = true;
    }
    if (changed) onChange();
    if (!tasks.size) clearTimeout(timer);
  }
  function select(key?:string) {
    if (selectedKey && selectedKey !== key) failed.delete(selectedKey);
    selectedKey = key;
    cancel(job => !!job.selection && job.key !== key);
  }
  async function execute(task: Pending) {
    const { signal } = task.controller;
    task.started = true;
    running++;
    if (!embedded) nextStart = performance.now() + 250;
    try {
      const forecast = await task.send(signal, frame => {
        if (!tasks.has(task) || task.studyStamp) return;
        task.frame = frame;
        onChange();
      });
      if (!tasks.has(task)) return;
      if (!Array.isArray(forecast?.branches)) throw Error();
      task.commit(forecast,task.id);
      if (task.studyStamp) return;
      for (const part of task.parts) {
        const name = part === 'map' ? 'branches' : part === 'first' && !task.parts.includes('chat') ? 'branch' : part;
        if (forecast.missing?.includes(name)) flag(task.key,part);
      }
    } catch (error) {
      // 只保留约定的状态码，不将服务商报文或原文带入提示。
      const code = error && typeof error==='object' && 'code' in error ? error.code : undefined;
      const reason = code==='intent_selection_mismatch' || code==='intent_budget' ? code : 'incomplete';
      if (!signal.aborted && !task.studyStamp) for (const part of task.parts) flag(task.key,part,reason);
    } finally {
      running--;
      if (tasks.delete(task)) onChange();
      task.finish();
      pump();
    }
  }
  function pump() {
    clearTimeout(timer);
    if (running >= parallel) return;
    const next = [...tasks].filter(t => !t.started).sort((a,b) => a.priority - b.priority)[0];
    if (!next) return;
    const wait = nextStart - performance.now();
    if (wait > 0) { timer = setTimeout(pump,wait); return; }
    void execute(next);
    if (running < parallel) pump();
  }
  function run(job: Job) {
    if (!job.parts.length || job.parts.some(p => lookup(job.key,p))) return;
    for (const part of job.parts) failed.get(job.key)?.delete(part);
    // 用户点了一个新入口，过期的本机预热让出唯一序列。已发出的 API 只按调用方明确的停止操作中止。
    if (embedded && job.priority === 0) {
      cancel(task => task.priority > 0 && task.key !== job.key && task.node !== job.node);
    }
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    tasks.add({ ...job, id:crypto.randomUUID(), controller:new AbortController(), finished, finish });
    onChange();
    pump();
  }
  function promote(key: string) {
    for (const task of tasks) if (task.key === key) task.priority = 0;
    pump();
  }
  function clear() {
    cancel(() => true);
    failed.clear();
    selectedKey = undefined;
    clearTimeout(timer);
  }
  const failure = (key:string, part:Part) => failed.get(key)?.get(part);
  return { run, cancel, select, clear, lookup, promote, failure, failed:(key:string, part:Part)=>!!failure(key,part) };
}
