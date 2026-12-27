import type { Message } from './talk';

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

export type EvidenceSpan = Pick<Evidence, 'start' | 'end' | 'revision'>;
export type ChosenEvidence = { messageId: string; span: EvidenceSpan };

/** 两个节点可能有关。两边的原话一一对应，最多两处。 */
export type SearchOrder = 'local' | 'general' | 'topic' | 'analogy';
export type Dimension = 'T' | 'C' | 'M' | 'Q' | 'K';

export interface Proposal {
  id: string;
  fromId: string;
  toId: string;
  kind: 'candidate';
  method: string;
  /** 只用来排先后，不是可信度，不显示。 */
  rankScore: number;
  dimensions?: Partial<Record<Dimension, number | null>>;
  coverageWeight?: number;
  topicWeight?: number;
  s?: number;
  sTopic?: number;
  x?: number;
  missing?: Record<string, string>;
  sources?: Partial<Record<Dimension | 'cross', { from: Evidence[]; to: Evidence[] }>>;
  words: string[];
  reason: string;
  evidence: { from: Evidence[]; to: Evidence[] };
}

export interface RelationPreview {
  note?: string;
  draftId: string;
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

export type RelationKind = 'similar' | 'hierarchy' | 'component' | 'causal' | 'application'
  | 'complement' | 'prerequisite' | 'contradiction' | 'analogy';

/** 回放里只保留这部分，不复制原话。 */
export interface RelationOutline {
  id: string;
  fromId: string;
  toId: string;
  kind: RelationKind;
  status: 'active' | 'review';
  version: number;
}

export interface Interpretation {
  kind: RelationKind;
  fromId: string;
  toId: string;
  reason: string;
  fromCondition: string;
  toCondition: string;
  mechanism: string;
}

export interface EvidencePair {
  id: string;
  fromId: string;
  toId: string;
  createdAt: string;
  evidence: Proposal['evidence'];
}

export interface SemanticRelation extends RelationOutline, Interpretation, EvidencePair {
  method: string;
  regionId: string;
}

export interface Judgment {
  draftId: string;
  calls: number;
  judged: number;
  items: {
    proposalId: string;
    reason: string;
    relations: (Interpretation & { proposalId: string; strength: number | null; evidence: Proposal['evidence'] })[];
  }[];
}

export interface ProposalRef {
  draftId: string;
  proposalId: string;
}
