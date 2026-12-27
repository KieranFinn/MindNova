import type { Diagram, DiagramOptions, DiagramPreview, DiagramScope } from '../types';
import { ApiError, paid, request } from './core';
import { exportAttachment } from './export';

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

export const exportDiagram = (id: string, anchor: HTMLAnchorElement | null) =>
  exportAttachment(`/diagrams/${id}/export`, 'html', anchor);
