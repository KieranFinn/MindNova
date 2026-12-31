import { request, type Status } from './core';

export interface Idea {
  token: string;
  title: string;
  prompt: string;
  why: string;
  check: string;
  kind: 'contrast' | 'transfer';
  expiresAt: string;
  evidence: { seq: number; label: string }[];
}

interface Response {
  enabled: boolean;
  through: number;
  candidate: Idea | null;
  eligible?: string;
  pending?: boolean;
}

export interface Scope { regionId: string; nodeId: string }
export type Activity = 'shown' | 'open' | 'fill' | 'dismiss' | 'reject';
const path = ({ nodeId }: Scope) => '/nodes/' + encodeURIComponent(nodeId) + '/inspiration';

export function readIdea(scope: Scope, signal: AbortSignal) {
  return request<Response>(path(scope) + '?regionId=' + encodeURIComponent(scope.regionId), 'GET', undefined, signal);
}

interface Generated { answer:string; token?:string | null; title:string; question:string }

export function suggestIdea(scope: Scope, answer: string, modelVersion: number, token: string | undefined, signal: AbortSignal) {
  return request<Partial<Generated>>(path(scope) + '/suggest', 'POST',
    { regionId:scope.regionId, answer, modelVersion, token }, signal);
}

/** 只在本机记录动作。不携带题干、草稿、选项或来源内容，也不阻塞消息队列。 */
export function noteIdea(scope: Scope, token: string, action: Activity) {
  return request<Status>(path(scope), 'POST', { regionId: scope.regionId, token, action });
}
