/** 一条回答的“小票”：生成它的时候，模型看到了什么。 */
export interface ContextTrace {
  ownMessages: number;
  inheritedMessages: number;
  summarizedNodes: string[];
  knowledgeIds: string[];
  mergeIds: string[];
  /** 估算占了多少、上限多少。以前的回答没有记，是空的。 */
  used: number | null;
  limit: number | null;
  /** 哪些节点较早的内容没能全带上。 */
  shortened: string[];
}

/** 这一问会带上的一部分。 */
export interface ContextPart {
  kind: 'question' | 'opening' | 'own' | 'source' | 'knowledge' | 'summary' | 'left_out';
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
  createdAt: string;
  seq: number;
  status: 'generating' | 'completed' | 'interrupted' | 'failed';
  requestId: string | null;
  context: ContextTrace | null;
}

export interface StreamState {
  nodeId: string;
  requestId: string;
  prompt: string;
  content: string;
  status: 'generating' | 'error';
  error?: string;
  errorCode?: string;
  /** 后端没收下的问题已经退回输入框，不提供重试，免得同一句话发两遍。 */
  retryable: boolean;
}
