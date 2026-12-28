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

/** 画在图谱的主图里，还是先放到旁边的独立区。 */
export type Placement = 'main' | 'independent';

export interface ConversationNode {
  id: string;
  regionId: string;
  /** 来自胶囊时写下的收纳步骤。没有凭证的老节点不可撤回。 */
  adoptionVersion?: number | null;
  hasReferences?: boolean;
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
  /** 本机已绑定的研究记录数。未绑定时省略，与聊天轮数独立。 */
  researchCount?: number;
  /** 由哪次融合长出来的。 */
  mergeId: string | null;
  /** 正作为来源参与哪次融合：只能看，消解了才能继续。 */
  lockedBy: string | null;
  placement: Placement;
}

/** 某个节点里的某条回答：从这里分支、延伸或追问。 */
export interface Anchor {
  nodeId: string;
  messageId: string;
}

export interface AbstractionPreview {
  draftId: string | null;
  /** 采用后各节点的编号：先是上层，后面依次是建议的方向。 */
  nodeIds: string[];
  parent: string | null;
  reason: string;
  siblings: string[];
  /** 和候选方向一一对应。兼容只有标题的旧引擎。 */
  siblingQuestions?: string[];
}

export interface LayoutPosition {
  nodeId: string;
  x: number;
  y: number;
}

export type PanelSelection = 'graph' | 'knowledge' | 'report';
export type Drawer = 'left' | 'right' | null;

export interface Pose {
  parent: string | null;
  placement: Placement;
  point: { x: number; y: number } | null;
}

export interface SpaceMove {
  regionId: string;
  nodeId: string;
  adoption: number | null;
  before: Pose;
  after: Pose;
  expectedEntry?: string;
  restoreEntry?: boolean;
}
