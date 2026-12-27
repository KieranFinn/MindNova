export type DiagramKind = 'flow' | 'hierarchy' | 'comparison' | 'relation';
export type DiagramMode = 'local' | 'model';

export interface DiagramSelection { messageId: string; text: string }
export type DiagramScope = { messageIds?: string[] } | { selection: DiagramSelection };

interface Fragment extends DiagramSelection {
  seq: number;
  role: 'assistant' | 'user';
  truncated: boolean;
}

export interface DiagramCandidate {
  id: string;
  type: DiagramKind;
  title: string;
  description: string;
  messageIds: string[];
  sources: Fragment[];
}

export interface DiagramPreview {
  draftId: string;
  items: DiagramCandidate[];
  model: { name: string; model: string; remote: boolean; available: boolean; maxCalls: number };
}

export interface DiagramOptions {
  draftId: string;
  candidateId: string;
  type: DiagramKind;
  mode: DiagramMode;
}

interface DiagramSpec {
  version: 1;
  type: DiagramKind;
  title: string;
  items: Array<{ id: string; label: string; refs: string[]; cells?: string[] }>;
  edges: Array<{ from: string; to: string; label: string }>;
  columns?: string[];
}

/** 尺寸、换行和路径只来自内置排版器，和导出文件完全一致。 */
export interface DiagramLayout {
  width: number;
  height: number;
  boxes: Array<{ index: number; x: number; y: number; width: number; height: number; lines: string[] }>;
  wires: Array<{ index: number; x: number; y: number; path: string; label: string }>;
}

export interface Diagram {
  id: string;
  nodeId: string;
  createdAt: string;
  spec: DiagramSpec;
  layout: DiagramLayout | null;
  sources: Array<{
    key: string;
    available: boolean;
    messageId: string | null;
    seq: number | null;
    role: Fragment['role'] | null;
    start: number | null;
    end: number | null;
  }>;
}
