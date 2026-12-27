import { strict as assert } from 'node:assert';
import test from 'node:test';
import { groupChoices } from '../../src/features/views/groupChoices.ts';
import type { GroupDraft, GroupIdea } from '../../src/shared/types/views.ts';

const group = (id: string, members: string[]): GroupIdea => ({
  id, members, name: '', excluded: [], leaves: members, terms: [], reasons: {}, warning: '', distance: .2, depth: 1, final: true,
});
const draft: GroupDraft = {
  draftId: 'd', version: 0, revision: 'v', method: 'terms', missing: 0, note: '', model: null, sources: {},
  items: [group('x', ['a', 'b']), group('y', ['a', 'b', 'c', 'd'])],
  trees: { a: ['a', 'a1'], b: ['b'], c: ['c'], d: ['d'] },
};

test('调整范围时连带调整整棵分类子树，移出的节点不会发给命名模型', () => {
  const picked = groupChoices(draft, ['y'], {x:['a','b'], y:['b','c','d']});
  assert.deepEqual(picked.members, { y:['b', 'c', 'd'] });
  assert.deepEqual(picked.leaves, ['b', 'c', 'd']);
  assert.equal(picked.conflict, '');
  assert.equal(picked.limited, false);
  assert.deepEqual(groupChoices(draft, ['y'], {}).leaves, ['a','a1','b','c','d']);
  assert.deepEqual(groupChoices(draft, [], {}).leaves, []);
});

test('重叠且不能嵌套的候选须在调用前解决，完整嵌套只提交一份原话', () => {
  for (const y of [['a','b'], ['a','c'], ['d']]) {
    assert.ok(groupChoices(draft, ['x','y'], { y }).conflict);
  }
  const full = groupChoices(draft, ['x','y'], {});
  assert.equal(full.conflict, '');
  assert.deepEqual(full.leaves, ['a','a1','b','c','d']);
  assert.equal(groupChoices(draft, ['x','y'], {y:['c','d']}).conflict, '');
  const large = { ...draft, trees: { ...draft.trees, a: Array.from({ length: 25 }, (_, i) => 'a' + i) } };
  assert.ok(groupChoices(large, ['y'], {}).limited);
  assert.equal(groupChoices(large, ['y'], {y:['b','c']}).limited, false);
});
