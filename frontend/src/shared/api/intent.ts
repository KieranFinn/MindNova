import { ApiError, openStream, paid, request } from './core';

export type Mode = 'chat' | 'branch' | 'branches';
export interface Resources {
  window: number; memoryGb: number; idleSeconds: number;
}
export interface Input extends Partial<Resources> {
  nodeId: string;
  messageId: string;
  regionId: string;
  revision: string;
  modelVersion: number;
  localRevision?: string;
  adoptionVersion: number | null;
  selection?: string;
  selectionOccurrence?: number;
  mode: Mode;
  withFirst?: boolean;
  withDirections?: boolean;
  automatic?: boolean;
  limit?: number | null;
  capsule?: boolean;
}
export type Direction = { id?: string; title: string; question: string };
export interface Forecast {
  outputLimited?: boolean;
  studyProof?: string;
  completion: string | null;
  title?: string | null;
  branches: Direction[];
  capsule: Direction | null;
  first?: string | null;
  missing?: string[];
}

export type StudySource = Pick<Input,'nodeId'|'regionId'|'messageId'|'revision'|'adoptionVersion'> & { proof:string };

export function verifyStudySource(source:StudySource, modelVersion:number, localRevision:string, signal:AbortSignal) {
  const {nodeId, regionId, messageId, revision, adoptionVersion, proof} = source;
  return request<boolean|{changed:string}>('/nodes/' + encodeURIComponent(nodeId) + '/intent/access','POST',
    { regionId, messageId, revision, adoptionVersion, proof:proof || undefined, modelVersion, localRevision, detectChanges:true }, signal);
}

export interface PartialForecast {
  completion?: string;
  complete?: boolean;
  first?: string;
  firstComplete?: boolean;
  branches?: Array<Direction & { index: number; complete: boolean }>;
}
export type Preview = (frame: PartialForecast) => void;

function predict(path: string, scope: object, signal: AbortSignal, preview?: Preview) {
  return paid(async requestId => {
    let result: Forecast | undefined;
    await openStream(path, { body:JSON.stringify({ ...scope, requestId }), signal }, '意图预测未完成',
      (event, _body, raw) => {
        if (signal.aborted) return;
        if (event === 'preview') preview?.(JSON.parse(raw));
        if (event === 'suggestions') result = JSON.parse(raw);
      }, 'suggestions');
    if (!result) throw new ApiError('未收到完整建议', 0, 'incomplete');
    return result;
  }, { signal });
}

/** 只传已保存回答的定位信息及显式选中的原文。没有草稿、未来消息或客户端拼的历史。 */
export function predictIntent({nodeId, ...scope}: Input, signal: AbortSignal, preview?: Preview) {
  return predict('/nodes/' + encodeURIComponent(nodeId) + '/intent', scope, signal, preview);
}

type IdeaRequest = Resources & Pick<Input, 'nodeId' | 'regionId' | 'modelVersion' | 'localRevision'> &
  { purpose: 'name' | 'opening'; title: string; automatic?:boolean; origin?: Pick<Input,'nodeId'|'messageId'|'revision'> };

export function predictIdea({ nodeId, ...scope }: IdeaRequest, signal: AbortSignal, preview?: Preview) {
  return predict('/nodes/' + encodeURIComponent(nodeId) + '/intent/idea', scope, signal, preview);
}
