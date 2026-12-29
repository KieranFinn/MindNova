import type { LayoutPosition, Placement } from './structure';
import type { SavedView } from './views';
import type { RelationOutline } from './relations';
import type { DiagramKind } from './diagrams';

/** 问过的一句，和当时有没有答完。 */
export interface Asked {
  inspiration?: { refs: number[]; edited: boolean };
  question: string;
  answer: string | null;
  status: 'completed' | 'interrupted';
  withdrawn?: boolean;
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
  | { kind: 'sent'; nodeId: string; data: { question: string; withdrawn?: boolean } }
  | { kind: 'study'; nodeId: string; data: { activity: string; label?: string; number?: number; hint?: string } }
  | { kind: 'start'; nodeId: string; data: { title: string; name: string } }
  | { kind: 'root'; nodeId: string; data: { title: string; splitFrom?: string; splitQuestions?: string[] } }
  | { kind: 'capsule'; nodeId: string; data: {
    title: string; asked: Asked[]; placement?: Placement; position: LayoutPosition | null; withdrawnRounds?: number;
  } }
  | { kind: 'capsule_return'; nodeId: string; data: {
    title: string; nodes: string[]; regionId: string; rootNodeId: string; adoptionVersion: number;
  } }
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
  | { kind: 'delete'; nodeId: string; data: { title: string; nodes: string[]; splitBack?: string } }
  | { kind: 'ask'; nodeId: string; data: Asked }
  | { kind: 'knowledge' | 'forget'; nodeId: string; data: { cards: string[] } }
  | { kind: 'report'; nodeId: null; data: { report: string } }
  | { kind: 'diagram'; nodeId: string; data: { diagram: string; template: DiagramKind } }
  | { kind: 'relation_save' | 'relation_remove'; nodeId: string; data: { relation: RelationOutline; affected: RelationOutline[] } }
  | { kind: 'view_tree' | 'group'; nodeId: null; data: Omit<SavedView, 'positions'> }
  | { kind: 'view_move'; nodeId: null; data: Pick<SavedView, 'view' | 'version' | 'positions'> }
  | { kind: 'view_tidy'; nodeId: null; data: Pick<SavedView, 'view' | 'version'> }
  | { kind: 'move'; nodeId: null; data: { positions: LayoutPosition[] } }
  | { kind: 'tidy'; nodeId: null; data: Record<string, never> }
  | { kind: 'reparent'; nodeId: string; data: {
    before: string | null; parent: string | null; rootNodeId: string; point?: { x: number; y: number } | null;
  } }
  | { kind: 'placement'; nodeId: string; data: { to: Placement; point?: { x: number; y: number } | null } }
  | { kind: 'rename_region'; nodeId: null; data: { before: string; name: string } }
);
