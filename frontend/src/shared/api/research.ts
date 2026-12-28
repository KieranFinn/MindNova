import { ApiError, failure, open, request } from './core';

/** 本机所有者入口。外部客户端使用独立授权范围，不经由这里读取工作区。 */
export type Permission = 'append' | 'read' | 'source';
export interface Connection {
  id: string;
  stream: string;
  alias: string;
  client: string;
  permissions: Permission[];
  paired: boolean;
  expiresAt: string;
  state: 'active' | 'paused' | 'revoked' | 'expired';
}
export interface Stream {
  id: string;
  title: string;
  revision: number;
  head: string | null;
  count: number;
  links: number;
  updatedAt: string;
  topics: Record<string, string>;
  readOnly?: boolean;
}
export interface Directory { streams: Stream[]; connections: Connection[]; online?: boolean; readOnly?: boolean }
export interface Origin { role: string; turn: number; turnStartedAt: string | null }
export interface Link { to: string; rel: string }
export interface Summary {
  id: string;
  title: string;
  kind: string;
  topic: string;
  summary: string;
  links: Link[];
  source: Origin;
  status?: string;
}
export interface Entry extends Summary { source: Origin & { excerpt: string } }
export interface PrivateMessage {
  key: string;
  turn: number;
  role: 'user' | 'assistant';
  kind: 'message' | 'progress' | 'attachment';
  text: string;
}
export interface PrivateNode {
  linked: true;
  streamId: string;
  revision: number;
  head: string;
  regionId: string;
  rootId: string;
  nodeId: string;
  nodeCount: number;
  itemCount: number;
  sourceCount: number;
  title: string;
  summary: string;
  items: Entry[];
  sources: PrivateMessage[];
  children: {id: string; title: string; summary: string}[];
}
export const readPrivateNode = (regionId: string, nodeId: string, signal: AbortSignal) =>
  request<PrivateNode | {linked: false}>('/research/regions/' + encodeURIComponent(regionId) +
    '/nodes/' + encodeURIComponent(nodeId), 'GET', undefined, signal);
export interface Batch { batchId: string; previous: string | null; title: string; changes: Entry[] }
export interface ResearchFile {
  format: 'mindnova-mtl';
  version: '0.1';
  streamId: string;
  title: string;
  mode: 'retrospective' | 'incremental';
  visibility: 'private';
  topics: Record<string, string>;
  batches: Batch[];
}
export interface Receipt {
  batchId: string;
  revision: number;
  accepted: number;
  total: number;
  links: number;
  appliedAt: string;
  receipt: string;
}
export interface Reading { document: ResearchFile; revision: number; receipts: Receipt[] }
export interface Check {
  preview: string;
  base: number;
  added: number;
  skipped: number;
  links: number;
  changes: {batchId: string; added: number; skipped: number}[];
}
export interface Commit {
  id: string;
  revision: number;
  total: number;
  links: number;
  accepted: number;
  skipped: number;
  receipt: string;
  replayed?: boolean;
}
export interface Query {
  intent: string;
  at?: string;
  throughTurn?: number;
  topic?: string;
  budget: number;
  limit: number;
  exclude?: string[];
  omitSources?: string[];
}
export interface Selection {
  status: 'ready' | 'partial' | 'empty';
  items: Summary[];
  budget: number;
  estimatedTokens: number;
  clipped: boolean;
  notes: string[];
}
export interface Pair { alias: string; client: string; permissions: Permission[]; days: number }

const scope = (id: string) => '/research/' + encodeURIComponent(id);
export const readDirectory = (signal: AbortSignal) => request<Directory>('/research', 'GET', undefined, signal);
export const readStream = (id: string, at: string, signal: AbortSignal) =>
  request<Reading>(scope(id) + (at ? '?at=' + encodeURIComponent(at) : ''), 'GET', undefined, signal);
export const resolve = (id: string, query: Query, signal: AbortSignal) =>
  request<Selection>(scope(id) + '/resolve', 'POST', query, signal);
export const withdraw = (id: string, revision: number) =>
  request<{ok: boolean; syncWarning?: boolean}>(scope(id) + '/withdraw', 'POST', { revision });
export const pair = (id: string, body: Pair) =>
  request<{id: string; code: string; seconds: number}>(scope(id) + '/connect', 'POST', body);
export const updatePair = (id: string, action: 'pause' | 'resume' | 'revoke') =>
  request<{ok: boolean; syncWarning?: boolean}>('/research/connections/' + encodeURIComponent(id), 'POST', { action });

/** 完整 JSON 对象只作边界检查，保留候选原文，让本机引擎检出重复键和数字类型。 */
async function submit<T>(operation: 'preview' | 'apply', raw: string, fields: object, signal?: AbortSignal) {
  if (raw.length > 512 * 1024 || new TextEncoder().encode(raw).length > 512 * 1024) {
    throw new Error('一次最多接入 512 KiB。请按批次分开。');
  }
  let decoded: unknown;
  try { decoded = JSON.parse(raw); }
  catch { throw new Error('无法解析为完整的 JSON。请检查文件是否完整。'); }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('请提供一个完整的 MTL 文件。');
  const extras = JSON.stringify(fields);
  const body = '{"document":' + raw + (extras === '{}' ? '}' : ',' + extras.slice(1));
  const result = await open('/research/' + operation, { method: 'POST', body, signal });
  if (!result.ok) throw await failure(result, '接入失败，请核对文件及当前权限。');
  try { return await result.json() as T; }
  catch { throw new ApiError('没有收到完整回执。', 0, 'incomplete'); }
}

export const preview = (raw: string, stream: string | undefined, signal: AbortSignal) =>
  submit<Check>('preview', raw, { stream }, signal);
export const apply = (raw: string, stream: string | undefined, check: Check, requestId: string) =>
  submit<Commit>('apply', raw, { stream, preview: check.preview, base: check.base, requestId });


export interface SyncBinding {
  id: string;
  connectionId: string;
  host: string;
  threadTag: string;
  state: 'active' | 'paused' | 'expired' | 'denied' | 'conflict' | 'offline' | 'pending';
  mode: 'on_demand';
  startTurn: number;
  observed: number;
  checked: number;
  confirmed: number;
  gaps: number[];
  gapCount: number;
  unresolved: number;
  pending: number;
  pendingTurns: number[];
  waitingReceipt: number;
  staged: number;
  excluded: number;
  excludeNext: boolean;
  paused: boolean;
  connectionPaused: boolean;
  recovery: boolean;
  revision: number;
  cursor: number;
  lastReceipt: string | null;
  lastSuccess: string | null;
  lastDelayMs: number | null;
  lastAccepted: number;
}
export type SyncCommand = {connectionId: string} & (
  | {action: 'bind'; host: string; thread: string; recovery: boolean; consent: true}
  | {action: 'pause' | 'resume' | 'retry' | 'flush' | 'unbind'; bindingId: string}
  | {action: 'exclude'; bindingId: string; turn?: number}
);
export interface SyncDirectory { stream: string; origin?: string | null; bindings: SyncBinding[] }

export const readBindings = (id: string, signal: AbortSignal) =>
  request<SyncDirectory>(scope(id) + '/sync', 'GET', undefined, signal);
export const updateBinding = (id: string, command: SyncCommand, signal: AbortSignal) =>
  request<{ok: boolean; stream: string; connectionId: string}>(scope(id) + '/sync', 'POST', command, signal);
