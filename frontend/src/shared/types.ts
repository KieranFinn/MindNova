export interface Region {
  id: string;
  name: string;
  description?: string | null;
  rootNodeId: string;
  color: string | null;
  createdAt: string;
  lastActiveAt: string | null;
}

/** 一条线的来处。branch 分支，lift 抽象时归到上层，merge 几段对话汇过来，related 只是有关。 */
export interface Source {
  sourceId: string;
  kind: 'branch' | 'lift' | 'merge' | 'related';
  /** 模型看得到来处的对话，截止到这条回答；空就是看不到。 */
  through: string | null;
}

export interface ConversationNode {
  id: string;
  regionId: string;
  /** 归在谁名下，决定左边的树和删除时跟谁走。图上连着谁，看 sources。 */
  parentId: string | null;
  sources: Source[];
  legacyUnanchored: boolean;
  virtual?: boolean;
  suggestedQuestion?: string | null;
  abstractionReason?: string | null;
  title: string;
  depth: number;
  createdAt: string;
  lastActiveAt: string | null;
  rounds: number;
  knowledgeCount: number;
  /** 由哪次融合长出来的。 */
  mergeId: string | null;
  /** 正作为来源参与哪次融合：只能看，消解了才能继续。 */
  lockedBy: string | null;
}

/** 一条回答的“小票”：生成它的时候，模型看到了什么。 */
export interface ContextTrace {
  ownMessages: number;
  inheritedMessages: number;
  summarizedNodes: string[];
  knowledgeIds: string[];
  mergeIds: string[];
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

export interface AbstractionPreview {
  draftId: string | null;
  /** 采用后各节点的编号：先是上层，后面依次是建议的方向。 */
  nodeIds: string[];
  parent: string | null;
  reason: string;
  siblings: string[];
}

/** 一句原话，和它在消息里的位置（按字数算，不是编码长度）。 */
export interface Evidence {
  nodeId: string;
  messageId: string;
  seq: number;
  role: Message['role'];
  start: number;
  end: number;
  revision: string;
  /** 所在的整句。 */
  quote: string;
}

/** 两个节点可能有关。两边的原话一一对应，最多两处。 */
export interface Proposal {
  id: string;
  fromId: string;
  toId: string;
  kind: 'candidate';
  method: string;
  /** 只用来排先后，不是可信度，不显示。 */
  rankScore: number;
  words: string[];
  reason: string;
  evidence: { from: Evidence[]; to: Evidence[] };
}

export interface RelationPreview {
  revision: string;
  coverage: {
    eligible: number;
    skipped: number;
    complete: boolean;
    unconfirmed: number;
    unanswered: number;
    leftOutQuestions: number;
    connected: number;
  };
  total: number;
  items: Proposal[];
}

/** 融合时供勾选的一条。excerpt 是原话，knowledge 是知识卡，其余是模型提炼的。 */
export interface MergeOption {
  id: string;
  nodeId: string;
  kind: 'excerpt' | 'knowledge' | 'question' | 'conclusion' | 'method' | 'limit' | 'open';
  text: string;
  quotes: Evidence[];
}

export interface MergePreview {
  draftId: string;
  options: MergeOption[];
  /** 两边各有几轮，模型读了其中几轮。 */
  sources: Array<{ nodeId: string; turnsRead: number; turns: number }>;
}

export interface MergeSection { text: string; quotes: Evidence[] }

/** 一次融合：新节点开头的摘要，和它的两个来源。 */
export interface Merge {
  id: string;
  resultId: string;
  /** 还没消解，两个来源只能看。 */
  active: boolean;
  question: string;
  /** 来源删掉以后，标题是空的。 */
  sources: Array<{ nodeId: string; title: string | null }>;
  sections: MergeSection[];
  disputes: MergeSection[];
}

export interface LayoutPosition {
  nodeId: string;
  x: number;
  y: number;
}

/** 问过的一句，和当时有没有答完。 */
export interface Asked {
  question: string;
  answer: string | null;
  status: 'completed' | 'interrupted';
}

interface StepBase {
  seq: number;
  at: string;
  /** 那时还没有记录，按现有内容推算出来的。 */
  inferred: boolean;
  /** 问题、知识或报告概览里现在还在的部分；删掉的就没有了。 */
  texts: string[];
}

/** 演化记录里的一步。 */
export type TimelineStep = StepBase & (
  | { kind: 'start'; nodeId: string; data: { title: string; name: string } }
  | { kind: 'root'; nodeId: string; data: { title: string } }
  | { kind: 'capsule'; nodeId: string; data: { title: string; asked: Asked[]; position: LayoutPosition | null } }
  | { kind: 'branch'; nodeId: string; data: { title: string; parent: string; fork: string | null } }
  | {
    kind: 'abstract'; nodeId: string;
    data: { title: string; reason: string; children: string[]; suggestions: Array<{ id: string; title: string }> };
  }
  | { kind: 'merge'; nodeId: string; data: { title: string; merge: string; sources: string[] } }
  | { kind: 'dissolve'; nodeId: string; data: { merge: string; sources: string[] } }
  | { kind: 'extend'; nodeId: string; data: { title: string; parent: string; fork: string | null; reference: string } }
  | { kind: 'confirm'; nodeId: string; data: { title: string } }
  | { kind: 'rename'; nodeId: string; data: { before: string; title: string } }
  | { kind: 'delete'; nodeId: string; data: { title: string; nodes: string[] } }
  | { kind: 'ask'; nodeId: string; data: Asked }
  | { kind: 'knowledge' | 'forget'; nodeId: string; data: { cards: string[] } }
  | { kind: 'report'; nodeId: null; data: { report: string } }
  | { kind: 'move'; nodeId: null; data: { positions: LayoutPosition[] } }
  | { kind: 'tidy'; nodeId: null; data: Record<string, never> }
  | { kind: 'rename_region'; nodeId: null; data: { before: string; name: string } }
);

export interface KnowledgeCard {
  id: string;
  regionId: string;
  nodeId: string;
  sourceMessageId: string;
  content: string;
  createdAt: string;
  score?: number | null;
  matchedKeywords?: string[];
}

export interface NodeDensity {
  node_id: string;
  title: string;
  rounds: number;
}

interface Sourced {
  source_ids: string[];
}

/** 除了概览和来源，其余字段都可能缺：旧版本生成的报告没有它们。 */
export interface ReportContent extends Sourced {
  overview: string;
  path?: Array<Sourced & { step: string }>;
  patterns?: Array<Sourced & { title: string; evidence?: string }>;
  themes?: Array<Sourced & { title: string; summary?: string }>;
  relations?: Array<Partial<Sourced> & { from?: string; to?: string; description?: string }>;
  blind_spots?: Array<Sourced & { title: string; why?: string }>;
  unresolved_questions?: Array<Sourced & { question: string }>;
  next_steps?: Array<Sourced & { question: string; why?: string }>;
  stats?: {
    nodes: number;
    rounds: number;
    max_depth: number;
    dense: NodeDensity[];
    sparse: NodeDensity[];
    coverage: { included: number; total: number; shortened: number };
  };
}

export interface ReportSource {
  messageId: string;
  nodeId: string;
  nodeTitle: string;
  seq: number;
  role: Message['role'];
}

export interface BigBangReport {
  id: string;
  regionId: string;
  content: ReportContent;
  stale: boolean;
  createdAt: string;
  sources: ReportSource[];
  newRounds: number;
}

export interface ModelSettings {
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  /** 哪些地址已经有密钥（协议 + 主机），没有密钥本身。 */
  keyOrigins: string[];
  locked: boolean;
}

export interface ModelSettingsInput {
  provider: 'fake' | 'openai';
  model: string;
  baseUrl: string;
  apiKey: string | null;
}

export interface UpdateStatus {
  /** 从源码运行、在安卓上都不能自动更新。 */
  supported: boolean;
  current: string;
  stage: 'none' | 'available' | 'downloading' | 'ready';
  latest: string | null;
  notes: string;
  progress: number;
  /** 上次下载没成功的原因。 */
  message: string | null;
}

export type PanelSelection = 'graph' | 'knowledge' | 'report';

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
