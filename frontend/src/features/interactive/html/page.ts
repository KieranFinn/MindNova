import { send } from '../../../shared/transport';

type Built = { payload: string; limited: boolean; invalid: boolean };
export type Page = { url: string; key: string; note: string };
class WorkerUnavailable extends Error {}
let workerUnavailable = false;
let parser: Worker | undefined;
let queued = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;

function release() {
  parser?.terminate();
  parser = undefined;
}

/** 页面共用一个按需加载的解析器。只解析文本，用户脚本不会进入工作线程。 */
async function prepare(source: string, signal: AbortSignal): Promise<Built> {
  if (!workerUnavailable) {
    try { return await prepareInWorker(source, signal); }
    catch (cause) {
      if (!(cause instanceof WorkerUnavailable) || signal.aborted) throw cause;
      workerUnavailable = true;
    }
  }
  // 部分 Mac 的 WebKit 会拒绝从自定义协议创建 blob worker。小页面仍可用同一纯文本解析器。
  // 禁止在这里运行任何模型脚本，且不得在解析出错或超时时退回到主线程。
  signal.throwIfAborted();
  if (source.length > 49152) throw new Error('后台解析器不可用，已保留较大页面的源码。');
  const { build } = await import('./prepare');
  signal.throwIfAborted();
  return build(source);
}

async function prepareInWorker(source: string, signal: AbortSignal): Promise<Built> {
  signal.throwIfAborted();
  if (source.length > 460800) throw new Error('页面过大，已保留源码。');
  clearTimeout(idle);
  if (!parser) {
    try {
      const { default: Parser } = await import('./prepare.worker?worker&inline');
      signal.throwIfAborted();
      parser = new Parser();
    } catch {
      signal.throwIfAborted();
      throw new WorkerUnavailable();
    }
  }
  const worker = parser;
  return new Promise<Built>((resolve, reject) => {
    const abort = () => finish(null, '页面准备已停止。');
    const limit = window.setTimeout(() => finish(null, '整理页面超时，已保留源码。'), 4000);
    function finish(page: Built | null, error?: string) {
      window.clearTimeout(limit);
      signal.removeEventListener('abort', abort);
      worker.onmessage = null;
      worker.onerror = null;
      if (!page) {
        release();
        reject(error ? new Error(error) : new WorkerUnavailable());
      } else {
        idle = setTimeout(release, 15000);
        resolve(page);
      }
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (e: MessageEvent<Built & { error?: string }>) => {
      if (e.data.error) finish(null, e.data.error);
      else finish(e.data);
    };
    worker.onerror = e => { e.preventDefault(); finish(null); };
    worker.postMessage(source);
  });
}

export async function openPage(source: string, signal: AbortSignal): Promise<Page> {
  if (window.location.protocol !== 'dmq:' || window !== window.top) {
    throw new Error('请在 Mac 应用中预览此页面。');
  }
  const next = queued.then(() => prepare(source, signal));
  queued = next.then(() => undefined, () => undefined);
  const result = await next;
  signal.throwIfAborted();
  const response = await send('/_inline/page', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: result.payload, signal,
  });
  const url = await response.text();
  if (!response.ok || !/^mindnova-preview:\/\/isolated\/[0-9a-f-]{36}$/.test(url)) {
    throw new Error('暂时无法打开此页面，请重试。');
  }
  const note = result.invalid ? '部分脚本有语法错误，已跳过。'
    : result.limited ? '已隔离外部资源或受限功能，页面可能显示不全。' : '';
  return { url, key: url.slice(-36), note };
}
