import assert from 'node:assert/strict';
import test from 'node:test';
import { askedBy, buildFrames, splitOwners, stayOn, toneOf } from '../../src/features/replay/frames.ts';
import { markers } from '../../src/features/replay/markers.ts';
import { dayLabel } from '../../src/shared/time.ts';
import type { TimelineStep } from '../../src/shared/types/index.ts';

type Kind = TimelineStep['kind'];
type DataOf<K extends Kind> = Extract<TimelineStep, { kind: K }>['data'];

let seq = 0;
const step = <K extends Kind>(kind: K, nodeId: string | null, data: DataOf<K>, more: Partial<TimelineStep> = {}) => ({
  seq: ++seq, at: `2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}.000Z`, inferred: false, texts: [], kind, nodeId, data, ...more,
}) as unknown as TimelineStep;
const ask = (nodeId: string, question: string, status: 'completed' | 'interrupted' = 'completed') =>
  step('ask', nodeId, { question, answer: `${question}-答`, status });

const start = step('start', 'r', { title: '梯度下降', name: '梯度下降' });
test('分离和撤销保留原提问顺序，原文按当前归属读取', () => {
  const frames = buildFrames([start, ask('r','a'), ask('r','b'), ask('r','c'), ask('r','d'),
    step('root','x',{title:'分出',splitFrom:'r',splitQuestions:['b','d']}),
    step('delete','x',{title:'分出',nodes:['x'],splitBack:'r'})]);
  const at = (i:number, id:string) => askedBy(frames,i,id).map(q => q.question).join('');
  assert.equal(at(4,'r'), 'abcd');
  assert.equal(at(5,'r'), 'ac');
  assert.equal(at(5,'x'), 'bd');
  assert.equal(frames[5].nodes.x.rounds,2);
  assert.equal(frames[5].nodes.x.placement,'independent');
  assert.equal(frames[5].nodes.r.rounds,2);
  assert.equal(splitOwners(frames.slice(0,6)).get('b'),'x');
  assert.equal(at(6,'r'),'abcd');
  assert.equal(frames[6].nodes.r.rounds,4);
  assert.equal(splitOwners(frames).get('b'),'r');
});

const story = [
  start,
  ask('r', 'q1'),
  step('branch', 'a', { title: '学习率', parent: 'r', fork: 'q1-答' }),
  step('knowledge', 'a', { cards: ['k1', 'k2'] }),
  step('branch', 'b', { title: '衰减', parent: 'a', fork: null }),
  step('move', null, { positions: [{ nodeId: 'b', x: 1, y: 2 }] }),
  step('abstract', 't', { title: '优化方法', reason: '都求极值', children: ['r'], suggestions: [{ id: 's', title: '牛顿法' }] }),
  step('confirm', 's', { title: '牛顿法' }),
  step('rename', 'r', { before: '梯度下降', title: 'GD' }),
  step('delete', 'a', { title: '学习率', nodes: ['a', 'b'] }),
  step('rename_region', null, { before: '梯度下降', name: '最优化' }),
];

test('每一步都还原成当时的样子，之前的画面不会被后来的改动带着变', () => {
  const frames = buildFrames(story);
  const tree = (index: number) => Object.fromEntries(
    Object.values(frames[index].nodes).map((node) => [node.title, node.parentId]),
  );
  assert.deepEqual(tree(0), { 梯度下降: null });
  assert.deepEqual(tree(4), { 梯度下降: null, 学习率: 'r', 衰减: 'a' });
  assert.deepEqual(tree(6), { 梯度下降: 't', 学习率: 'r', 衰减: 'a', 优化方法: null, 牛顿法: 't' });
  assert.deepEqual(tree(10), { GD: 't', 优化方法: null, 牛顿法: 't' });
  assert.equal(frames[1].nodes.r.rounds, 1);
  assert.equal(frames[0].nodes.r.rounds, 0);
  assert.match(frames[3].headline, /记下 2 条知识/);
  assert.equal(frames[6].nodes.s.virtual, true);
  assert.equal(frames[7].nodes.s.virtual, false);
  assert.deepEqual(frames[5].positions, [{ nodeId: 'b', x: 1, y: 2 }]);
  assert.deepEqual(frames[9].positions, []);
  assert.equal(frames[9].regionName, '梯度下降');
  assert.equal(frames[10].regionName, '最优化');
});

test('线也跟着重现：分支带着分叉的那句，归到上层的不带', () => {
  const frames = buildFrames(story);
  assert.deepEqual(frames[2].nodes.a.sources, [{ sourceId: 'r', kind: 'branch', through: 'q1-答' }]);
  assert.deepEqual(frames[6].nodes.r.sources, [{ sourceId: 't', kind: 'lift', through: null }]);
  assert.deepEqual(frames[6].nodes.s.sources, [{ sourceId: 't', kind: 'lift', through: null }]);
  assert.deepEqual(frames[6].nodes.a.sources, frames[2].nodes.a.sources);
});

test('一句话说清每一步，用当时的名字', () => {
  assert.deepEqual(buildFrames(story).map((frame) => frame.headline), [
    '建立区域「梯度下降」，从这里出发',
    '在「梯度下降」里聊了第 1 轮',
    '从「梯度下降」分出「学习率」',
    '从「学习率」里记下 2 条知识',
    '从「学习率」分出「衰减」',
    '挪动「衰减」',
    '向上归纳，把「梯度下降」归到「优化方法」下面',
    '确认「牛顿法」和上层有关，虚线变成实线',
    '把「梯度下降」改名为「GD」',
    '删掉「学习率」和它下面的 1 个节点',
    '区域「梯度下降」改名为「最优化」',
  ]);
});

test('镜头跟着事情走，删掉之后回到还在的上一层', () => {
  assert.deepEqual(buildFrames(story).map((frame) => frame.focusId), ['r', 'r', 'a', 'a', 'b', 'b', 't', 's', 'r', 'r', 'r']);
});

test('没答完的不算一轮，重新生成成功只算一轮', () => {
  const frames = buildFrames([start, ask('r', 'q', 'interrupted'), ask('r', 'q'), ask('r', 'q'), ask('r', 'q2')]);
  assert.deepEqual(frames.map((frame) => frame.nodes.r.rounds), [0, 0, 1, 1, 2]);
  assert.match(frames[1].headline, /回答没有完成/);
  assert.deepEqual(askedBy(frames, 1, 'r').map((item) => item.status), ['interrupted']);
  assert.deepEqual(askedBy(frames, 4, 'r').map((item) => [item.question, item.status]), [['q', 'completed'], ['q2', 'completed']]);
  assert.deepEqual(askedBy(frames, 4, '别的'), []);
});

test('灵感胶囊放进来时带着已有的对话，之后接着数', () => {
  const asked = [
    { question: 'c1', answer: 'c1-答', status: 'completed' as const }, { question: 'c2', answer: null, status: 'interrupted' as const },
  ];
  const frames = buildFrames([
    start, step('capsule', 'c', { title: '牛顿法', asked, position: { nodeId: 'c', x: 9, y: 8 } }), ask('c', 'c3'),
  ]);
  assert.equal(frames[1].headline, '把灵感胶囊「牛顿法」放进来，带着 1 轮对话');
  assert.deepEqual([frames[1].nodes.c.parentId, frames[1].nodes.c.rounds, frames[2].nodes.c.rounds], [null, 1, 2]);
  assert.deepEqual(frames[1].positions, [{ nodeId: 'c', x: 9, y: 8 }]);
  assert.deepEqual(askedBy(frames, 2, 'c').map((item) => item.question), ['c1', 'c2', 'c3']);
});

test('记录残缺时照样放得下去，不会整页出错', () => {
  const frames = buildFrames([
    ask('没有这个节点', 'q'),
    step('branch', 'x', { title: '孤儿', parent: '也没有', fork: null }),
    step('rename', 'y', { before: '甲', title: '乙' }),
    step('delete', 'x', { title: '孤儿', nodes: ['x'] }),
  ]);
  assert.deepEqual(Object.keys(frames[1].nodes), ['x']);
  assert.deepEqual(frames.map((frame) => frame.focusId), [null, 'x', 'x', null]);
  assert.deepEqual(buildFrames([]), []);
});

test('步数越多走得越快，但不会快到看不清', () => {
  assert.equal(stayOn(1), 1600);
  assert.equal(stayOn(200), 600);
  assert.equal(stayOn(5000), 250);
  assert.equal(toneOf(start), 'grow');
});

test('时间轴挤满结构变化时，留出可见间隔，保留同一处更重要的删除标记', () => {
  assert.equal(markers(buildFrames(story), 200).length, story.length);
  const all = Array.from({ length: 10000 }, (_, index) => ({ step: { ...start, seq: index } }));
  all[4] = { step: step('delete', 'a', { title: '短暂出现', nodes: ['a'] }) };
  const small = markers(all, 250);
  const big = markers(all, 1024);
  assert.equal(small[0].tone, 'cut');
  assert.ok(small.length <= 51 && big.length > small.length);
  assert.ok(big.every((item, index) => !index || item.position - big[index - 1].position >= 48));
});

test('时间轴上今年的日期不写年份', () => {
  const now = new Date(2026, 11, 25).getTime();
  assert.equal(dayLabel(new Date(2026, 1, 3).toISOString(), now), '2月3日');
  assert.equal(dayLabel(new Date(2025, 11, 31).toISOString(), now), '2025年12月31日');
});

test('移入自由区再移回思维星图，回放里也看得到，删掉之后不留痕迹', () => {
  const frames = buildFrames([
    start,
    step('branch', 'a', { title: '学习率', parent: 'r', fork: null }),
    step('placement', 'a', { to: 'independent' }),
    step('placement', 'a', { to: 'main' }),
    step('placement', 'a', { to: 'independent' }),
    step('delete', 'a', { title: '学习率', nodes: ['a'] }),
  ]);
  assert.deepEqual(frames.map((frame) => frame.nodes.a?.placement), [undefined, 'main', 'independent', 'main', 'independent', undefined]);
  assert.deepEqual(frames.slice(2, 4).map((frame) => frame.headline), ['把「学习率」移入自由区', '把「学习率」移回思维星图']);
  assert.equal(toneOf(frames[2].step), 'minor');
});

test('长回放前后来回跳，跨过删除、再次收纳和快照边界时仍只看到对应的对话', () => {
  const rows: TimelineStep[] = [start];
  const at = new Map<number, number>();
  for (let i = 0; i < 100; i += 1) {
    rows.push(step('capsule', 'a', { title: String(i), asked: [], position: null }));
    for (let j = 0; j < 98; j += 1) rows.push(ask('a', '问' + i + '-' + j));
    at.set(i, rows.length - 1);
    rows.push(step('delete', 'a', { title: String(i), nodes: ['a'] }));
  }
  const frames = buildFrames(rows);
  const last = frames.at(-2)!.nodes;
  assert.equal(frames.length, 10001);
  for (const pos of [96, 0, 1, 61, 64, 99, 28, 4, 0]) {
    const index = at.get(pos)!;
    const snapshot = frames[index].nodes;
    assert.equal(snapshot.a.title, String(pos));
    assert.equal(snapshot.a.rounds, 98);
    assert.equal(frames[index - 98].nodes.a.rounds, 0);
    assert.deepEqual(Object.keys(frames[index + 1].nodes), ['r']);
    assert.equal(snapshot.a.rounds, 98);
  }
  assert.equal(last.a.title, '99');
  assert.deepEqual(frames.at(-2)!.nodes, last);
});
