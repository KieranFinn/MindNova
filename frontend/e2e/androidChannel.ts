import type { Page } from '@playwright/test';

/** 用 HTTP 测试引擎核对 Android 的树形图和移动端布局。实际消息分块及返回键由装机测试验证。 */
export async function androidChannel(page: Page, backupReplies: number[] = []) {
  await page.addInitScript((replies) => {
    if (window !== window.top) return;
    const bridge = {
      onmessage: null as ((event: { data: string }) => void) | null,
      postMessage(raw: string) {
        const { id, path, method, headers, body, shell, cancel } = JSON.parse(raw);
        if (shell || cancel) return;
        if (path === '/_inline/backup' && method === 'POST' && replies.length) {
          const status = replies.shift();
          const data = JSON.stringify({ id, status, text: status === 200 ? 'saved' : '', end: true });
          return queueMicrotask(() => bridge.onmessage?.({ data }));
        }
        if (!path.startsWith('/api/v1/')) throw new Error('预期本地应用请求');
        void fetch(path, { method, headers, body }).then(async response => {
          const data = JSON.stringify({ id, status: response.status, headers: Object.fromEntries(response.headers),
            text: await response.text(), end: true });
          bridge.onmessage?.({ data });
        });
      },
    };
    Object.assign(window, { dmqBridge: bridge });
  }, backupReplies);
}
