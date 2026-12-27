import type { RelationKind } from '../../shared/types';

export const relationLabels: Record<RelationKind, string> = {
  similar: '相似', complement: '互补', hierarchy: '包含', component: '组成', causal: '因果',
  application: '应用', prerequisite: '前置', contradiction: '矛盾', analogy: '类比',
};

export const symmetric = new Set<RelationKind>(['similar', 'complement', 'contradiction', 'analogy']);

export const direction: Partial<Record<RelationKind, [string, string]>> = {
  hierarchy: ['上位概念', '下位概念'],
  component: ['整体', '构件'],
  causal: ['原因', '结果'],
  application: ['方法', '应用场景'],
  prerequisite: ['先修知识', '后续主题'],
};

export const kindChoices = Object.keys(relationLabels) as RelationKind[];
