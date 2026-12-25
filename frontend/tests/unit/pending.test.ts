import assert from 'node:assert/strict';
import test from 'node:test';
import { lifted, newBranch, newNode } from '../../src/app/drawn.ts';
import { isCreating, ready, settled, track } from '../../src/shared/pending.ts';

function later() {
  let done!: () => void;
  let fail!: (error: Error) => void;
  const work = new Promise<void>((resolve, reject) => { done = resolve; fail = reject; });
  return { work, done, fail };
}

test('提到正在建的东西，请求就等它建好；没提到的不耽误', async () => {
  const branch = later();
  void track(branch.work, ['区域1'], ['分支1']);
  assert.equal(isCreating('分支1'), true);
  assert.equal(isCreating('区域1'), false, '只是牵涉到，本来就有');
  assert.equal(ready('/nodes/别的/messages'), undefined);
  const order: string[] = [];
  const asking = ready('/nodes/分支1/messages')!.then(() => order.push('提问'));
  const reading = ready('/regions/区域1/nodes')!.then(() => order.push('读图'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  order.push('建好');
  branch.done();
  await Promise.all([asking, reading]);
  assert.deepEqual(order, ['建好', '提问', '读图']);
  assert.equal(isCreating('分支1'), false);
  assert.equal(ready('/nodes/分支1/messages'), undefined);
});

test('没建成也放行，原因交给真正的请求去说', async () => {
  const branch = later();
  const work = track(branch.work, [], ['分支2']);
  const waiting = ready('/nodes/分支2/messages')!;
  branch.fail(new Error('没建成'));
  await waiting;
  await assert.rejects(work, /没建成/);
  assert.equal(isCreating('分支2'), false);
});

test('全部存完才读列表，等的途中新加的也算', async () => {
  const [first, second] = [later(), later()];
  void track(first.work, ['甲']);
  let read = false;
  const reading = settled().then(() => { read = true; });
  void track(second.work, ['乙']);
  first.done();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(read, false);
  second.done();
  await reading;
  assert.equal(read, true);
});

test('先画出来的抽象和后台将要建的一样：起点归到上层，层数加一，建议的方向是虚的', () => {
  const root = newNode('r', '区', '梯度下降');
  const child = newBranch('c', root, '答1', '  学习率 ');
  assert.deepEqual([child.title, child.depth, child.sources], ['学习率', 1, [{ sourceId: 'r', kind: 'branch', through: '答1' }]]);
  const after = lifted({ r: root, c: child }, '区', {
    draftId: 'd', nodeIds: ['t', 's1'], parent: '优化方法', reason: '都求极值', siblings: ['牛顿法'],
  });
  const lift = [{ sourceId: 't', kind: 'lift', through: null }];
  assert.deepEqual([after.t.parentId, after.t.depth, after.t.abstractionReason], [null, 0, '都求极值']);
  assert.deepEqual([after.r.parentId, after.r.depth, after.r.sources], ['t', 1, lift]);
  assert.deepEqual([after.c.parentId, after.c.depth, after.c.sources], ['r', 2, child.sources]);
  assert.deepEqual([after.s1.title, after.s1.virtual, after.s1.sources], ['牛顿法', true, lift]);
});
