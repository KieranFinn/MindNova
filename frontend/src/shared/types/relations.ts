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
