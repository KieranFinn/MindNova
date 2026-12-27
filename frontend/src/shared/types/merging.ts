import type { Evidence } from './relations';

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
  recipient: { profileName: string; label: string; offline: boolean; remote: boolean; ready: boolean };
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
