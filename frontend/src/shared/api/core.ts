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
  const saving = ready(`${path} ${typeof init.body === 'string' ? init.body : ''}`);
  if (saving) await saving;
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

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await open(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal });
  if (!response.ok) throw await failure(response, '请求失败');
  try {
    return await response.json() as T;
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError('回答传到一半断了，请重试', 0, 'incomplete');
  }
}

/** 引擎没有给出答复：没连上，或者说到一半断了。做没做成不知道。 */
const isLost = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.code === 'incomplete');
const RECHECK_MS = 500;
const STOP_LIMIT_MS = 3000;
const sleep = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

interface Paid<T> {
  requestId?: string;
  signal?: AbortSignal;
  /** 已经做成的怎么取回来。不给就用同一个编号再问一次，引擎只会把结果还回来。 */
  again?: () => Promise<T>;
}

/** 会花钱的请求都从这里发：带上编号，断了线能找回来，按了停止会告诉引擎。 */
export async function paid<T>(send: (requestId: string) => Promise<T>, { requestId = crypto.randomUUID(), signal, again }: Paid<T> = {}): Promise<T> {
  let stopped: Promise<{ state: Outcome } | null> | undefined;
  const stop = () => { stopped = request<{ state: Outcome }>(`/operations/${requestId}/cancel`, 'POST').catch(() => null); };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    return await once({
      send: () => send(requestId),
      again: again ?? (() => send(requestId)),
      look: () => request<{ state: Outcome }>(`/operations/${requestId}`, 'GET', undefined, signal).then(
        ({ state }) => state,
        (error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; },
      ),
      isLost,
      pause: () => sleep(RECHECK_MS),
    });
  } catch (error) {
    // 按停止的那一刻可能刚好存完。做成了就照做成的算，不能假装没有
    const ending = await Promise.race([stopped, sleep(STOP_LIMIT_MS)]);
    if (stopped && ending?.state === 'committed' && again) return again();
    throw error;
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
