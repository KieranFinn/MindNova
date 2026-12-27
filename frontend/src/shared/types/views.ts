import type { LayoutPosition } from './structure';

export type Lens = 'hierarchy' | 'network';
export type Template = 'all' | 'study' | 'cause' | 'debate' | 'community' | 'analogy';
export interface Parent {
  id: string;
  parent: string;
  child: string;
  direct: boolean;
  score: number;
  similarity: number | null;
}
export interface TopicGroup {
  id: string;
  name: string;
  members: string[];
  refs?: Record<string, string>;
  reasons?: Record<string, string>;
}
export interface SavedView {
  view: Lens;
  version: number;
  template: Template;
  primary: Parent[];
  roots: string[];
  pinned: Record<string, string | null>;
  groups: TopicGroup[];
  positions: LayoutPosition[];
}
export interface TreeDraft {
  draftId: string;
  revision: string;
  version: number;
  roots: string[];
  pinnedParents: Record<string, string | null>;
  primaryEdges: Parent[];
  secondaryEdges: Parent[];
  conflicts: string[][];
  note?: string;
}

export interface GroupIdea {
  id: string;
  members: string[];
  leaves: string[];
  distance: number;
  depth: number;
  final: boolean;
  terms: string[];
  name: string;
  reasons: Record<string, string>;
  warning: string;
  excluded: string[];
}

export type GroupMethod = 'terms' | 'semantic';

export interface GroupDraft {
  draftId: string;
  version: number;
  revision: string;
  method: GroupMethod;
  items: GroupIdea[];
  trees: Record<string, string[]>;
  sources: Record<string, { messageId: string; text: string }>;
  note: string;
  missing: number;
  model: null | { id: string; name: string; model: string; available: boolean; remote: boolean; version: number };
}
