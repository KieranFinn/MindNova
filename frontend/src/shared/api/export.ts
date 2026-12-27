import { tellNative } from '../transport';
import { API_BASE, failure, open } from './core';

/** Mac 接管 /export 下载。Windows、安卓由外壳保存 UTF-8。浏览器先校验响应，失败时仍留在图示里。 */
export async function exportAttachment(path: string, format: 'html' | 'md', anchor?: HTMLAnchorElement | null) {
  const browser = anchor && (window.location.protocol === 'http:' || window.location.protocol === 'https:');
  if (!tellNative && !browser) return window.location.assign(`${API_BASE}${path}`);
  const response = await open(path, {});
  if (!response.ok) throw await failure(response, '导出失败');
  const encoded = response.headers.get('content-disposition')?.split("UTF-8''")[1] ?? '';
  const name = decodeURIComponent(encoded) || `导出.${format}`;
  if (tellNative) return tellNative({ kind: 'save', name, format, text: await response.text() });
  const blob = await response.blob();
  if (!anchor?.isConnected) return;
  const url = URL.createObjectURL(blob);
  try {
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  } finally {
    anchor.removeAttribute('href');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
