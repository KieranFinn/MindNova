import { safePreferences } from './preferences.ts';

/**
 * 点下去界面就先变，后台慢慢存。还没存完的都登记在这里，后面的请求才不会跑到前头：
 * 刚画出来的分支马上就能提问，提问会自己等分支建好再发。
 */
interface Saving { touches: string[]; creates: string[]; done: Promise<boolean>; slow: boolean }

const saving = new Set<Saving>();
const creating = new Set<string>();
const confirmations = new Map<string, string>();

/** 仍在存的确认与新建不同，旧清单里已经有这个节点。 */
export function trackConfirmation<T>(work: Promise<T>, regionId: string, id: string) {
  confirmations.set(id, regionId);
  return track(work.finally(() => confirmations.delete(id)), [id, regionId]);
}

/** touches 是它牵涉到的编号；creates 是界面已经画出来、后台还没有的。slow 是要等模型的，读整份列表时不等它。 */
export function track<T>(work: Promise<T>, touches: string[], creates: string[] = [], slow = false): Promise<T> {
  // 浏览器刷新时，网络中断的微任务可早于 pagehide 落盘。只有新建失败时才等这一轮事件结束。
  const result = !creates.length ? work : work.catch(async error => {
    await new Promise(resolve => setTimeout(resolve, 0));
    throw error;
  });
  const entry: Saving = { touches: [...touches, ...creates], creates, done: result.then(() => true, () => false), slow };
  saving.add(entry);
  creates.forEach((id) => creating.add(id));
  void entry.done.then(() => {
    saving.delete(entry);
    creates.forEach((id) => creating.delete(id));
  });
  return result;
}

/** 后台还没有它，去读也是空的。 */
export const isCreating = (id: string): boolean => creating.has(id);

export function creationResult(id: string) {
  if (creating.has(id)) return [...saving].find(entry => entry.creates.includes(id))?.done;
}

/** 此时并没有发出请求，不能按掉线或一般的消息失败去查历史、重发。 */
export class CreationFailed extends Error {}

const tab = safePreferences(() => typeof window === 'undefined' ? undefined : window.sessionStorage);
const KEY = 'mindnova_creating_before_reload';
const FRESH_MS = 10_000;
// 最后一次在 2.7 秒开始。留出读取时间，两张清单共用截止点。
// 旧的 3 秒上限只剩 300 毫秒，负载较高时会取消已经返回的新分支。
export const RELOAD_WINDOW_MS = 4000;
const CHECKS = [80, 260, 620, 1340, 2700];
let restoring: { entry: string; since: number } | undefined;

let unloading = false;
export const leavingPage = () => unloading;

/** 刷新会断开尚未返回的请求，旧页不要回退选择或清理草稿。只记正在保存的编号。 */
export function rememberSaving(...ids: Array<string | null>) {
  unloading = true;
  const pending = ids.filter((id): id is string => Boolean(id && creating.has(id)));
  for (const [id, region] of confirmations) pending.push(`confirm:${region}:${id}`);
  if (pending.length) tab.setItem(KEY, [Date.now(), ...pending].join('\n'));
  else tab.removeItem(KEY);
}

/** 区域和节点清单共用同一段时间，首份清单读得慢时不再叠加整套等待。 */
function retryStart(wanted: string | null | undefined, region?: string) {
  const entry = tab.getItem(KEY);
  if (!entry) return;
  const [started, ...ids] = entry.split('\n');
  const age = Date.now() - Number(started);
  if (!(age >= 0 && age <= FRESH_MS)) return;
  if (restoring?.entry !== entry) restoring = { entry, since: performance.now() };
  const created = wanted && ids.includes(wanted);
  const marker = `confirm:${region}:`;
  const confirmed = new Set(region ? ids.filter(id => id.startsWith(marker)).map(id => id.slice(marker.length)) : []);
  if (created || confirmed.size) return { since: restoring.since, created, confirmed };
}

/** 新页面的首份清单可能比旧页提交早返回。只读回，不补发创建或模型请求。 */
export async function readAfterReload<T extends { id: string; virtual?: boolean }>(
  list: (signal?: AbortSignal) => Promise<T[]>, wanted: string | null | undefined, current: () => boolean, region?: string,
): Promise<T[]> {
  const pending = retryStart(wanted, region);
  let rows = await list();
  if (!pending) return rows;
  const { since, created, confirmed } = pending;
  const matches = () => (!created || rows.some(row => row.id === wanted))
    && !rows.some(row => row.virtual && confirmed.has(row.id));
  if (matches()) return rows;
  const left = () => since + RELOAD_WINDOW_MS - performance.now();
  if (left() <= 0) return rows;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), left());
  try {
    for (const at of CHECKS) {
      if (!current() || left() <= 0) break;
      const delay = since + at - performance.now();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      else if (at !== CHECKS[CHECKS.length - 1]) continue;
      if (!current() || stop.signal.aborted || left() <= 0) break;
      rows = await list(stop.signal);
      if (matches()) break;
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
  }
  return rows;
}

/** 新建失败时，不再请求不存在的目标。父区域和其他已存在的对象仍可照常访问。 */
export function ready(request: string, signal?: AbortSignal | null): Promise<unknown> | undefined {
  const waiting = [...saving].filter((entry) => entry.touches.some((id) => request.includes(id)));
  if (!waiting.length) return;
  if (signal?.aborted) return Promise.reject(new DOMException('已停止', 'AbortError'));
  // 只有路径中的目标需要确实建成。用户在正文里提到某个编号，不应影响这一问。
  const parts = request.split(/[ ?]/, 1)[0].split('/');
  const done = Promise.all(waiting.map(async entry => {
    if (!await entry.done && entry.creates.some(id => parts.includes(id))) {
      throw new CreationFailed('还没建成，这次请求没有发出。请重试。');
    }
  }));
  if (!signal) return done;
  // 读取的截止时间也包括排队时间。终止排队只影响这个请求，原写入照常进行。
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(new DOMException('已停止', 'AbortError'));
    signal.addEventListener('abort', stop, { once: true });
    void done.then(() => resolve(), reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** 全部存完。读整份列表之前先等一下，免得读到旧的，把刚画出来的又抹掉。 */
export async function settled(): Promise<void> {
  const waiting = () => [...saving].filter((entry) => !entry.slow).map((entry) => entry.done);
  for (let list = waiting(); list.length; list = waiting()) await Promise.all(list);
}
