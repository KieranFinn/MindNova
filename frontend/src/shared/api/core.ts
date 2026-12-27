import { once, type Outcome } from '../once';
import { ready } from '../pending';
import { readSSE } from '../sse';
import { send as transmit } from '../transport';

/** 全项目唯一发请求的地方；组件只调用这个文件夹里的函数。 */
export const API_BASE = '/api/v1';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

export async function failure(response: Response, fallback: string): Promise<ApiError> {
  try {
    const { detail } = await response.json() as { detail?: string | { code?: string; message?: string } };
    if (typeof detail === 'string') return new ApiError(detail, response.status);
    if (detail && typeof detail.message === 'string') {
      return new ApiError(detail.message, response.status, detail.code);
    }
  } catch {
    // 不是 JSON，就用按状态码写的说法
  }
  return new ApiError(`${fallback}（${response.status}）`, response.status);
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

export async function open(path: string, init: RequestInit): Promise<Response> {
  const saving = ready(`${path} ${typeof init.body === 'string' ? init.body : ''}`, init.signal);
  if (saving) await saving;
  return sendNow(path, init);
}

async function sendNow(path: string, init: RequestInit): Promise<Response> {
  try {
    return await transmit(`${API_BASE}${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError('程序内部没有响应，请重试；还不行就重新打开应用', 0);
  }
}

export async function request<T>(
  path: string, method = 'GET', body?: unknown, signal?: AbortSignal, options?: Pick<RequestInit, 'keepalive'>,
): Promise<T> {
  const response = await open(path, { ...options, method, body: body === undefined ? undefined : JSON.stringify(body), signal });
  return readJson<T>(response);
}

/** 只在结构写入内部核对已提交的节点清单，不能排在自己或后续写入后面。 */
export async function committedNodes<T>(regionId: string, signal: AbortSignal): Promise<T[]> {
  const response = await sendNow(`/regions/${regionId}/nodes`, { method: 'GET', signal });
  return readJson<T[]>(response);
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await failure(response, '请求失败');
  try {
    return await response.json() as T;
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError('回答传到一半断了，请重试', 0, 'incomplete');
  }
}

/** 引擎没有给出答复：没连上，或者说到一半断了。做没做成不知道。 */
export const isLost = (error: unknown) => error instanceof ApiError &&
  (error.status === 0 || error.code === 'incomplete' || (error.status === 503 && error.code === 'engine_unreachable'));
const RECHECK_MS = 500;
const STOP_LIMIT_MS = 3000;
const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

interface Receipt { state: Outcome; resultId?: string | null }

interface Paid<T> {
  requestId?: string;
  signal?: AbortSignal;
  /** 仅在确认提交后只读找回。按了停止时绝不重发原操作。 */
  again?: (resultId?: string | null) => Promise<T>;
}

/** 浏览器断开不等于模型已停。用独立的信号核对，优先保留实际提交的结果。 */
async function checkStop(path: string, stopped: Promise<Receipt | null>) {
  const ending = await Promise.race([stopped, sleep(STOP_LIMIT_MS)]);
  if (ending?.state === 'committed') return ending;
  const check = new AbortController();
  const timer = setTimeout(() => check.abort(), STOP_LIMIT_MS);
  try {
    const latest = await request<Receipt>(path, 'GET', undefined, check.signal).catch(() => null);
    return latest ?? ending;
  } finally {
    clearTimeout(timer);
  }
}

/** 会花钱的请求都从这里发：带上编号，断了线能找回来，按了停止会告诉引擎。 */
export async function paid<T>(send: (requestId: string) => Promise<T>, { requestId = crypto.randomUUID(), signal, again }: Paid<T> = {}): Promise<T> {
  if (signal?.aborted) throw new ApiError('已停止，尚未发送。', 409, 'operation_cancelled');
  const path = `/operations/${requestId}`;
  let stopped: Promise<Receipt | null> | undefined;
  let committed: Receipt | undefined;
  let recovery: Promise<T> | undefined;
  const stop = () => {
    stopped = request<Receipt>(`${path}/cancel`, 'POST', { preventStart: true }, undefined, { keepalive: true }).catch(() => null);
  };
  const recall = () => {
    if (again) return recovery ??= again(committed?.resultId);
    if (signal?.aborted) throw new ApiError('任务已经完成，请先核对结果，避免重复调用。', 409, 'operation_committed');
    return send(requestId); // 仅断线后已确认提交的旧接口用同号取回
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await once({
      send: () => send(requestId),
      again: recall,
      look: () => request<Receipt>(path, 'GET', undefined, signal).then(
        (receipt) => {
          if (receipt.state === 'committed') committed = receipt;
          return receipt.state;
        },
        (error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; },
      ),
      isLost,
      pause: () => sleep(RECHECK_MS),
    });
  } catch (error) {
    if (!stopped) throw error;
    const latest = committed ?? await checkStop(path, stopped);
    if (latest?.state === 'committed') {
      committed = latest;
      return recall();
    }
    if (latest?.state === 'cancelled') throw new ApiError('已停止。', 409, 'operation_cancelled');
    if (latest?.state === 'failed') throw new ApiError('这次任务未完成，没有自动重试。', 409);
    throw new ApiError('暂时无法确认停止结果。请稍后核对，避免重复调用。', 409, 'stop_unconfirmed');
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

export type Status = { status: string };

interface StreamPayload {
  text?: string;
  message_id?: string;
  code?: string;
  message?: string;
  progress?: number;
  stage?: string;
}

/** 打开一个推送流；流里的 error 帧转成异常，其余交给 onEvent。 */
export async function openStream(
  path: string,
  init: RequestInit,
  fallback: string,
  onEvent: (event: string, payload: StreamPayload, raw: string) => void,
): Promise<void> {
  const response = await open(path, { ...init, method: 'POST', headers: { Accept: 'text/event-stream' } });
  if (!response.ok) throw await failure(response, fallback);
  if (!response.body) throw new ApiError('没有收到回答，请重试', 0, 'incomplete');
  await readSSE(response.body, ({ event, data }) => {
    const payload = JSON.parse(data) as StreamPayload;
    if (event === 'error') throw new ApiError(payload.message ?? fallback, response.status, payload.code);
    onEvent(event, payload, data);
  });
}
