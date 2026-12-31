import plot from '../studio/plot.js?raw';
import quickSort from '../studio/quickSort.js?raw';
import parserUrl from 'virtual:mindnova-page-parser';
import type { Built } from './prepare.worker';
import { packagedDocument, readBundledAsset, send } from '../../../shared/transport';
import type { ThemeId } from '../../../shared/theme';

export type Page = { url: string; key: string; note: string };
class WorkerUnavailable extends Error {}
let workerUnavailable = typeof Worker === 'undefined';
let parser: Worker | undefined;
let address: string | undefined;
let ready = false;
let queued = Promise.resolve();
let idle: ReturnType<typeof setTimeout> | undefined;

function release() {
  parser?.terminate();
  parser = undefined;
  ready = false;
  if (address) URL.revokeObjectURL(address);
  address = undefined;
}

/** 页面共用一个按需加载的解析器。只解析文本，用户脚本不会进入工作线程。 */
async function prepare(source: string, signal: AbortSignal, theme: ThemeId, themed: boolean, library: string): Promise<Built> {
  if (!workerUnavailable) {
    try { return await prepareInWorker(source, signal, theme, themed, library); }
    catch (cause) {
      if (!(cause instanceof WorkerUnavailable) || signal.aborted) throw cause;
      workerUnavailable = true;
    }
  }
  // 部分 Mac 的 WebKit 会拒绝从自定义协议创建 blob worker。小页面仍可用同一纯文本解析器。
  // 禁止在这里运行任何模型脚本，且不得在解析出错或超时时退回到主线程。
  signal.throwIfAborted();
  if (source.length > 49152) throw new Error('后台解析器不可用，已保留较大页面的源码。');
  const { preparePage }: typeof import('./prepare.worker') = await import(/* @vite-ignore */ parserUrl);
  signal.throwIfAborted();
  const result = preparePage(source, theme, themed, library);
  if ('error' in result) throw new Error(result.error);
  return result;
}

async function prepareInWorker(source: string, signal: AbortSignal, theme: ThemeId, themed: boolean, library: string): Promise<Built> {
  signal.throwIfAborted();
  if (source.length > 460800) throw new Error('页面过大，已保留源码。');
  clearTimeout(idle);
  if (!parser) {
    try {
      // 只从打包时写入的本地文件构造线程，用户页面始终通过 postMessage 作为数据传入。
      if (import.meta.env.PROD) {
        const asset = await readBundledAsset(parserUrl, signal);
        if (!asset.ok) throw new WorkerUnavailable();
        const file = await asset.blob();
        signal.throwIfAborted();
        address = URL.createObjectURL(file);
      }
      parser = new Worker(address ?? parserUrl, { type:'module' });
    } catch {
      release();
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
    worker.onmessage = (e: MessageEvent<Built | { ready: true } | { error: string }>) => {
      if ('ready' in e.data) { ready = true; return; }
      if ('error' in e.data) finish(null, e.data.error);
      else finish(e.data);
    };
    worker.onerror = e => { e.preventDefault(); finish(null, ready ? '整理页面失败，已保留源码。' : undefined); };
    try { worker.postMessage({ source, theme, themed, library }); }
    catch { finish(null, '整理页面失败，已保留源码。'); }
  });
}

export async function openPage(source: string, signal: AbortSignal, theme: ThemeId, themed = false, studio = false): Promise<Page> {
  if (window !== window.top || (!packagedDocument && window.location.protocol !== 'dmq:')) {
    throw new Error('请在 MindNova 应用中预览此页面。');
  }
  // 仅打包时确定的库可进入受信脚本。普通网页与二维时间轴无需读入三维引擎。
  let library = '';
  if (studio && themed) {
    library = plot;
    if (/\bStudio\s*\.\s*quickSort\s*\(|分区不变量/.test(source)) library += '\n' + quickSort;
    if (/\bStudio\s*(?:\.\s*(?:scene|shield)\b|\[)/.test(source))
      library += '\n' + (await import('virtual:mindnova-studio')).default;
  }
  signal.throwIfAborted();
  const next = queued.then(() => prepare(source, signal, theme, themed, library));
  queued = next.then(() => undefined, () => undefined);
  const result = await next;
  signal.throwIfAborted();
  const response = await send('/_inline/page', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: result.payload, signal,
  });
  const url = await response.text();
  const prefix = packagedDocument ? 'https://mindnova-preview.invalid/' : 'mindnova-preview://isolated/';
  const key = url.slice(prefix.length);
  if (!response.ok || !url.startsWith(prefix) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) {
    throw new Error('暂时无法打开此页面，请重试。');
  }
  const note = result.invalid ? '部分脚本有语法错误，已跳过。'
    : result.limited ? '已隔离外部资源或受限功能，页面可能显示不全。' : '';
  return { url, key, note };
}
