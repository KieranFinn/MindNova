import type { Message } from './talk';

export interface KnowledgeCard {
  id: string;
  regionId: string;
  nodeId: string;
  sourceMessageId: string;
  version: number;
  locked: boolean;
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
  unavailable?: boolean;
  anchors?: ReportAnchor[];
  insight?: Sourced & {
    discovery: string;
    known: string;
    added: string;
    limit: string;
    verify: string;
  };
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

export interface ReportAnchor {
  messageId: string;
  seq: number;
  label: string;
}

export interface ReportEdition {
  id: string;
  createdAt: string;
  hidden: boolean;
}

export interface Opportunity {
  token: string;
  key: string;
  fits: boolean;
  hasStudy: boolean;
  reason: string;
  evidence: ReportAnchor[];
  data: {
    对照线索: string;
    前因: Reading[];
    先后两侧: Reading[];
  };
}

export interface Reading {
  所在思路: string;
  问题: string;
  回答节选: string;
  这次作答?: Record<string, string>;
  这次实验?: Record<string, unknown>;
}

export type Readiness =
  | { changed: true }
  | { unchanged: true; stamp: string }
  | { stamp: string; history: ReportEdition[]; opportunity: Opportunity | null };
