/**
 * 请求怎么送到引擎。
 *
 * Mac 应用和开发时的浏览器用普通的 fetch。Windows 和安卓的外壳不开端口，
 * 请求写成一条条 JSON 交给外壳转达，另一头是 backend/app/bridge.py。
 * 对外都是标准的 Response，上层感觉不到区别。
 */
interface Channel {
  post: (text: string) => void;
  listen: (onText: (text: string) => void) => void;
}

interface NativeWindow {
  chrome?: { webview?: { postMessage: (text: string) => void; addEventListener: (kind: 'message', run: (event: { data: string }) => void) => void } };
  dmqBridge?: { postMessage: (text: string) => void; onmessage: ((event: { data: string }) => void) | null };
}

interface Reply {
  id: number;
  status?: number;
  headers?: Record<string, string>;
  text?: string;
  end?: boolean;
  error?: string;
}

function findChannel(): Channel | null {
  if (typeof window === 'undefined') return null;
  const { chrome, dmqBridge } = window as unknown as NativeWindow;
  const webview = chrome?.webview;
  if (webview) {
    return {
      post: (text) => webview.postMessage(text),
      listen: (onText) => webview.addEventListener('message', (event) => onText(event.data)),
    };
  }
  if (dmqBridge) {
    return {
      post: (text) => dmqBridge.postMessage(text),
      listen: (onText) => { dmqBridge.onmessage = (event) => onText(event.data); },
    };
  }
  return null;
}

/** 用一条消息通道实现 fetch 里我们用得到的那部分：逐段读取、中途停止。 */
export function channelFetch(channel: Channel): typeof fetch {
  const waiting = new Map<number, (reply: Reply) => void>();
  let last = 0;
  channel.listen((text) => {
    const reply = JSON.parse(text) as Reply;
    waiting.get(reply.id)?.(reply);
  });

  return (input, init = {}) => new Promise<Response>((resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted) return reject(new DOMException('已停止', 'AbortError'));
    const id = ++last;
    const encoder = new TextEncoder();
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const finish = () => {
      waiting.delete(id);
      signal?.removeEventListener('abort', stop);
    };
    const fail = (error: Error) => {
      finish();
      if (body) body.error(error);
      else reject(error);
    };
    const stop = () => {
      channel.post(JSON.stringify({ id, cancel: true }));
      fail(new DOMException('已停止', 'AbortError'));
    };
    signal?.addEventListener('abort', stop);
    waiting.set(id, (reply) => {
      if (reply.error) return fail(new TypeError(reply.error));
      if (reply.status) {
        const stream = new ReadableStream<Uint8Array>({ start: (controller) => { body = controller; } });
        const empty = reply.status === 204 || reply.status === 304;
        resolve(new Response(empty ? null : stream, { status: reply.status, headers: reply.headers }));
      }
      if (reply.text) body?.enqueue(encoder.encode(reply.text));
      if (reply.end) {
        finish();
        body?.close();
      }
    });
    channel.post(JSON.stringify({
      id, method: init.method ?? 'GET', path: String(input), headers: init.headers ?? {}, body: init.body ?? null,
    }));
  });
}

const channel = findChannel();

/** 在哪种外壳里。Mac 由窗口自己标记，因为它还分全屏和不全屏。 */
export const nativeShell = channel && ((window as unknown as NativeWindow).dmqBridge ? 'android' : 'windows');
export const androidDocument = nativeShell === 'android' && window === window.top &&
  window.location.origin === 'https://appassets.androidplatform.net';
export const packagedDocument = androidDocument || (nativeShell === 'windows' && window === window.top &&
  window.location.href === 'https://app.deepmind-query.example/index.html');

/** 静态文件由应用包提供。原生消息通道只传业务请求。 */
export function readBundledAsset(url: string, signal: AbortSignal) {
  if (packagedDocument) {
    const asset = new URL(url, window.location.href);
    if (asset.origin !== window.location.origin || !asset.pathname.startsWith('/assets/')) {
      throw new Error('无法读取应用内资源。');
    }
    return fetch(asset, { signal, redirect: 'error', credentials: 'omit', mode: 'same-origin' });
  }
  return send(url, { signal, redirect: 'error' });
}

/** 外壳要自己处理的事走同一条通道，例如保存文件。 */
export const tellNative = channel && ((message: unknown) => channel.post(JSON.stringify({ shell: message })));

/** 仅主文档可向本机引擎和内存页面仓库发请求。令牌不写入 DOM、磁盘或回答内容。 */
export const send: typeof fetch = channel ? channelFetch(channel) : (input, init) => {
  if (typeof window !== 'undefined' && window.location.protocol === 'dmq:' && window === window.top
    && typeof input === 'string' && (input.startsWith('/api/') || input === '/_inline/page' || input === '/_inline/font-families'
      || input === '/_inline/backup')) {
    const token = (window as Window & { __mindnovaClient?: string }).__mindnovaClient;
    if (!token) return Promise.reject(new Error('主窗口还未准备好。'));
    const headers = new Headers(init?.headers);
    headers.set('X-MindNova-Client', token);
    return fetch(input, { ...init, headers });
  }
  return fetch(input, init);
};
