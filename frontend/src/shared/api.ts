import { ready, track } from './pending';
import { readSSE } from './sse';
import { tellNative, send as transmit } from './transport';
import type {
  AbstractionPreview,
  BigBangReport,
  ConversationNode,
  KnowledgeCard,
  LayoutPosition,
  Merge,
  MergePreview,
  Message,
  ModelSettings,
  ModelSettingsInput,
  Region,
  RelationPreview,
  TimelineStep,
  UpdateStatus,
} from './types';

/** 全项目唯一发请求的地方；组件只调用这里的函数。 */
const API_BASE = '/api/v1';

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

async function failure(response: Response, fallback: string): Promise<ApiError> {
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

async function open(path: string, init: RequestInit): Promise<Response> {
  const saving = ready(`${path} ${typeof init.body === 'string' ? init.body : ''}`);
  if (saving) await saving;
  try {
    return await transmit(`${API_BASE}${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('程序内部没有响应，请重试；还不行就重新打开应用', 0);
  }
}

async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await open(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal });
  if (!response.ok) throw await failure(response, '请求失败');
  return response.json() as Promise<T>;
}

type Status = { status: string };

export const getRegions = () => request<{ regions: Region[] }>('/regions').then((data) => data.regions);
/** 新建的编号都由界面起：点下去就先画出来，后台照着建。 */
export const createRegion = ({ id, rootNodeId, name }: Region) =>
  track(request<Region>('/regions', 'POST', { id, rootNodeId, name }), [], [id, rootNodeId]);
export const updateRegion = (regionId: string, name: string) =>
  request<Region>(`/regions/${regionId}`, 'PATCH', { name });
export const deleteRegion = (regionId: string) =>
  track(request<Status>(`/regions/${regionId}`, 'DELETE'), [regionId]);
/** 导出成 Markdown。Windows 和安卓由外壳问存到哪里；别处就是一次普通下载，Mac 应用会接手。 */
export async function exportRegion(regionId: string): Promise<void> {
  const path = `/regions/${regionId}/export`;
  if (!tellNative) return window.location.assign(`${API_BASE}${path}`);
  const response = await open(path, {});
  if (!response.ok) throw await failure(response, '导出失败');
  const name = response.headers.get('content-disposition')?.split("UTF-8''")[1] ?? '';
  tellNative({ kind: 'save', name: decodeURIComponent(name) || '导出.md', text: await response.text() });
}

export const getUpdate = () => request<UpdateStatus>('/update');
export const checkUpdate = () => request<UpdateStatus>('/update/check', 'POST');
export const downloadUpdate = () => request<UpdateStatus>('/update/download', 'POST');

export const getNodes = (regionId: string) => request<ConversationNode[]>(`/regions/${regionId}/nodes`);
export const createChild = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string) => track(
  request<ConversationNode>(`/nodes/${parentId}/children`, 'POST', { id, title, forkMessageId }), [regionId], [id],
);
export const createRoot = ({ id, regionId, title }: ConversationNode) =>
  track(request<ConversationNode>(`/regions/${regionId}/roots`, 'POST', { id, title }), [regionId], [id]);
export const previewAbstraction = (regionId: string) =>
  request<AbstractionPreview>(`/regions/${regionId}/abstract`, 'POST');
export const applyAbstraction = (regionId: string, { draftId, nodeIds }: AbstractionPreview) => track(
  request<ConversationNode>(`/regions/${regionId}/abstract/apply`, 'POST', { draftId }), [regionId], nodeIds,
);
export const confirmNode = ({ id, regionId }: ConversationNode) =>
  track(request<ConversationNode>(`/nodes/${id}/confirm`, 'POST'), [id, regionId]);
export const updateNode = (nodeId: string, title: string) =>
  request<ConversationNode>(`/nodes/${nodeId}`, 'PATCH', { title });
export const deleteNode = ({ id, regionId }: ConversationNode) =>
  track(request<Status>(`/nodes/${id}`, 'DELETE'), [id, regionId]);

export const getCapsules = () => request<ConversationNode[]>('/capsules');
export const createCapsule = ({ id, title }: ConversationNode) =>
  track(request<ConversationNode>('/capsules', 'POST', { id, title }), [], [id]);
export const deleteCapsule = (capsuleId: string) =>
  track(request<Status>(`/capsules/${capsuleId}`, 'DELETE'), [capsuleId]);
export const adoptCapsule = (capsuleId: string, regionId: string, place?: { x: number; y: number }) => track(
  request<ConversationNode>(`/capsules/${capsuleId}/adopt`, 'POST', { regionId, ...place }), [capsuleId, regionId],
);

export const getLayout = (regionId: string) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`).then((data) => data.positions);
export const saveLayout = (regionId: string, positions: LayoutPosition[]) =>
  request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'PUT', { positions })
    .then((data) => data.positions);
export const resetLayout = (regionId: string) =>
  track(request<{ positions: LayoutPosition[] }>(`/regions/${regionId}/layout`, 'DELETE'), [`${regionId}/layout`]);

/** 寻找联系：在本机比对原话，不调模型，也不改动任何东西。 */
export const findRelations = (regionId: string, focusId: string | null, signal: AbortSignal) =>
  request<RelationPreview>(`/regions/${regionId}/relations/preview`, 'POST', { focusId, mode: 'local', limit: 50 }, signal);

/** 融合前挑内容：在本机摘录，不调模型。 */
export const previewMerge = (regionId: string, sourceIds: string[], signal: AbortSignal) =>
  request<MergePreview>(`/regions/${regionId}/merges/preview`, 'POST', { sourceIds, mode: 'local' }, signal);
/** 请模型来提炼要点，调用一次。 */
export const distillMerge = (regionId: string, sourceIds: string[], signal: AbortSignal) =>
  request<MergePreview>(`/regions/${regionId}/merges/preview`, 'POST', { sourceIds, mode: 'model' }, signal);
export interface MergeOrder { id: string; nodeId: string; draftId: string; selectedIds: string[]; question: string }
/** 生成融合节点，调用一次模型。写摘要要好几秒，别的读取不用等它。 */
export const applyMerge = (regionId: string, order: MergeOrder, signal: AbortSignal) => track(
  request<Merge>(`/regions/${regionId}/merges/apply`, 'POST', order, signal), [], [order.nodeId], true,
);
export const getMerge = (regionId: string, mergeId: string) => request<Merge>(`/regions/${regionId}/merges/${mergeId}`);
export const dissolveMerge = (regionId: string, mergeId: string, touches: string[]) =>
  track(request<Merge>(`/regions/${regionId}/merges/${mergeId}/dissolve`, 'POST'), touches);
/** 延伸：从 target 的一条回答继续，另连一条线到参考的那个节点。 */
export const extendNode = ({ id, regionId, parentId, title }: ConversationNode, forkMessageId: string, sourceId: string) => track(
  request<ConversationNode>(`/regions/${regionId}/extensions`, 'POST', { id, sourceId, targetId: parentId, forkMessageId, title }), [regionId], [id],
);

export const getTimeline = (regionId: string) => request<TimelineStep[]>(`/regions/${regionId}/timeline`);

export const getMessages = (nodeId: string) => request<Message[]>(`/nodes/${nodeId}/messages`);

export const getFollowUps = (nodeId: string, messageId: string) =>
  request<{ questions: string[] }>(`/nodes/${nodeId}/follow-ups`, 'POST', { message_id: messageId })
    .then((data) => data.questions);

export const getKnowledge = (nodeId: string, query = '') => {
  const search = query.trim() ? `?query=${encodeURIComponent(query.trim())}&limit=20` : '';
  return request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge${search}`);
};
export const extractKnowledge = (nodeId: string, messageId: string) =>
  request<KnowledgeCard[]>(`/nodes/${nodeId}/knowledge`, 'POST', { message_id: messageId });
export const deleteKnowledge = (nodeId: string, cardId: string) =>
  request<Status>(`/nodes/${nodeId}/knowledge/${cardId}`, 'DELETE');

export const getBigBang = (regionId: string) =>
  request<BigBangReport | null>(`/regions/${regionId}/analysis/bigbang`);

export const getStorage = () => request<{ database: string }>('/settings/storage');
export const getModelSettings = () => request<ModelSettings>('/settings/model');
export const saveModelSettings = (input: ModelSettingsInput) =>
  request<ModelSettings>('/settings/model', 'PUT', input);
export const testModelSettings = (input: ModelSettingsInput) =>
  request<{ ok: boolean; message: string; latencyMs: number | null }>('/settings/model/test', 'POST', input);

interface StreamPayload {
  text?: string;
  message_id?: string;
  code?: string;
  message?: string;
  progress?: number;
  stage?: string;
}

/** 打开一个推送流；流里的 error 帧转成异常，其余交给 onEvent。 */
async function openStream(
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

export async function sendMessage(
  nodeId: string,
  content: string,
  requestId: string,
  onDelta: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let completed = false;
  await openStream(
    `/nodes/${nodeId}/messages?stream=v2`,
    { body: JSON.stringify({ content, request_id: requestId }), signal },
    '发送失败',
    (event, payload) => {
      if (event === 'delta' && payload.text) onDelta(payload.text);
      if (event === 'done') completed = true;
    },
  );
  // 没收到 done 就不算完成，不能把半截回答当成完整的
  if (!completed) throw new ApiError('响应中断，未收到完成确认', 200, 'incomplete');
}

export async function generateBigBang(
  regionId: string,
  onProgress: (progress: number, stage: string) => void,
  signal: AbortSignal,
): Promise<BigBangReport> {
  const received: BigBangReport[] = [];
  await openStream(`/regions/${regionId}/analysis/bigbang`, { signal }, '报告生成失败', (event, payload, raw) => {
    if (event === 'progress') onProgress(payload.progress ?? 0, payload.stage ?? '');
    if (event === 'report') received.push(JSON.parse(raw) as BigBangReport);
  });
  if (!received.length) throw new ApiError('报告响应中断', 200, 'incomplete');
  return received[0];
}
