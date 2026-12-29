import type { Diagram, DiagramOptions, DiagramPreview, DiagramScope } from '../types';
import { ApiError, paid, request } from './core';
import { exportAttachment } from './export';
import { packagedDocument } from '../transport';

const endpoint = (nodeId: string) => `/nodes/${nodeId}/diagrams`;

export const previewDiagrams = (nodeId: string, scope: DiagramScope | { diagramId: string }, signal: AbortSignal) =>
  request<DiagramPreview>(`${endpoint(nodeId)}/preview`, 'POST', scope, signal);

export const listDiagrams = (nodeId: string, signal: AbortSignal) =>
  request<Diagram[]>(endpoint(nodeId), 'GET', undefined, signal);

export const getDiagram = (nodeId: string, id: string, signal?: AbortSignal) =>
  request<Diagram>(`${endpoint(nodeId)}/${id}`, 'GET', undefined, signal);

export const generateDiagram = (nodeId: string, options: DiagramOptions, signal: AbortSignal) => {
  const send = (requestId: string) =>
    request<Diagram>(endpoint(nodeId), 'POST', { ...options, requestId }, signal);
  return paid(send, { signal, again: async id => {
    if (!id) throw new ApiError('图示已经生成，请到「已保存」查看。', 409, 'operation_committed');
    return getDiagram(nodeId, id);
  } });
};

/** Mac 用原生下载窗口。只将绘图用的九个颜色交给本机静态模板，不复制样式表或应用设置。 */
function diagramPalette(anchor: HTMLAnchorElement | null) {
  if (!anchor?.isConnected || (!packagedDocument && window.location.protocol !== 'dmq:')) return '';
  const page = anchor.ownerDocument;
  const style = getComputedStyle(page.documentElement);
  const canvas = page.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d');
  if (!pen) return '';
  // 顺序与 domain/diagram_render.py 保持一致。WebKit 可能将 @property 注册的颜色序列化成 RGB。
  const roles = ['bg', 'card', 'side', 'ink', 'accent', 'on-accent', 'accent-soft', 'line', 'line-strong'];
  let values = style.colorScheme === 'dark' ? 'd' : 'l';
  for (const role of roles) {
    const raw = style.getPropertyValue('--' + role).trim();
    if (!raw || !CSS.supports('color', raw)) return '';
    pen.fillStyle = raw;
    if (!/^#[a-f\d]{6}$/i.test(pen.fillStyle)) return '';
    values += pen.fillStyle.slice(1);
  }
  return '?palette=' + values;
}

export const exportDiagram = (id: string, anchor: HTMLAnchorElement | null) =>
  exportAttachment(`/diagrams/${id}/export` + diagramPalette(anchor), 'html', anchor);
