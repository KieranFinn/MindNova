/** 一条回答的“小票”：生成它的时候，模型看到了什么。 */
export type FigureMode = 'auto' | 'off' | 'prefer';
export interface FigureIntent { figures: FigureMode; figure?: { id: string; revision: number } }

export interface ContextSource {
  kind: 'turn' | 'excerpt' | 'study' | 'card' | 'opening' | 'figure' | 'reference';
  nodeId?: string;
  messageId?: string;
  questionId?: string;
  revision?: string;
  seq?: number;
  cardId?: string;
  cardVersion?: number;
  figureVersion?: number;
  evidenceSeq?: number;
  ranges?: [number, number, number][];
  compact?: boolean;
}

export interface ContextAudit {
  strategy: string;
  task: string;
  receiver: string;
  modelVersion: number;
  outputLimit?: number | null;
  items: ContextSource[];
  summaryCalls: number;
  chatCalls?: number;
  localHits: number;
  localMisses: number;
  prepareMs: number;
  firstTokenMs?: number;
  elapsedMs?: number;
  modelWaitMs?: number;
  outputEstimate?: number;
  filteredTurns: number;
  omittedSources: number;
  omittedItems: number;
  protocolTokens: number;
  status?: 'completed' | 'partial' | 'unknown' | 'notSent';
}

export interface ContextTrace {
  audit?: ContextAudit;
  figureId?: string;
  figureRevision?: number;
  ownMessages: number;
  inheritedMessages: number;
  summarizedNodes: string[];
  knowledgeIds: string[];
  knowledgeVersions?: number[];
  studySeqs?: number[];
  studyCutoff?: number;
  studyPolicy?: number;
  referenceIds?: string[];
  mergeIds: string[];
  /** 估算占了多少、上限多少。以前的回答没有记，是空的。 */
  used: number | null;
  limit: number | null;
  /** 哪些节点较早的内容没能全带上。 */
  shortened: string[];
}

/** 这一问会带上的一部分。 */
export interface ContextPart {
  kind: 'question' | 'opening' | 'own' | 'source' | 'knowledge' | 'summary' | 'left_out' | 'reference' | 'figure' | 'study';
  studySeqs?: number[];
  studyDetails?: string[];
  tokens: number;
  count: number;
  nodeId: string | null;
  title: string;
  /** 看得到来处的哪条回答为止，和它是第几条。 */
  through: string | null;
  seq: number | null;
  /** 摘要已经写好；没写好的，发送时要多调用一次模型。 */
  ready: boolean;
}

export interface ContextEstimate {
  audit?: ContextAudit;
  used: number;
  limit: number;
  /** 一定要带的都放不下，还差多少。 */
  missing: number;
  parts: ContextPart[];
}

export interface Message {
  id: string;
  nodeId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** 持久化消息的正文版本。流式显示期间还没有。 */
  revision?: string;
  createdAt: string;
  seq: number;
  status: 'generating' | 'completed' | 'interrupted' | 'failed';
  requestId: string | null;
  context: ContextTrace | null;
}

export interface StreamState {
  /** 当前这一条回答单独订阅读取。停止时把正文存进 content，供本轮核对和重试。 */
  output?: Pick<import('zustand').StoreApi<string>, 'subscribe' | 'getState'>;
  /** 只在本机保留同一请求重试所需的范围和标识。 */
  inspiration?: { token: string; regionId: string; adoptionVersion: number | null };
  figureIntent?: FigureIntent;
  nodeId: string;
  requestId: string;
  prompt: string;
  content: string;
  status: 'generating' | 'error';
  error?: string;
  errorCode?: string;
  /** 后端没收下的问题已经退回输入框，不提供重试，免得同一句话发两遍。 */
  retryable: boolean;
  /** 回执丢失或读回失败，只能按本次请求编号核对存储中的问答。 */
  checkReply?: 'uncertain' | 'saved';
  referenceIds?: string[];
}

export interface ReferencePreview {
  draftId: string;
  regionName: string;
  items: { id: string; nodeTitle: string; content: string }[];
  recipient: string;
  profileName: string;
  remote: boolean;
}

export interface SelectedReferences {
  referenceDraftId: string;
  selectedIds: string[];
}

/** 本次确认过的问题、所属胶囊和勾选项。切走、换问题或发出后不能悄悄复用。 */
export interface ReferenceChoice extends SelectedReferences {
  nodeId: string;
  regionId: string;
  regionName: string;
  question: string;
}
