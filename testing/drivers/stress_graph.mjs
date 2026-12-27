// 单独加载界面实际使用的排版和回放实现。输入是引擎返回值，只输出计时，不复制万帧数据。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placeNodes, NODE_SIZE } from '../../frontend/src/features/graph/layout.ts';
import { buildFrames } from '../../frontend/src/features/replay/frames.ts';

const { nodes, steps, baseline } = JSON.parse(readFileSync(0, 'utf8'));
const metrics = {};
const measure = (name, work) => {
  const before = performance.now();
  const result = work();
  metrics[name] = +(performance.now() - before).toFixed(3);
  return result;
};

// 与 frontend/tests/unit/graph.test.ts 中 randomTree(200, 7) 同一分布。
function originalTree() {
  let state = 7;
  const next = (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % limit;
  };
  return Array.from({ length: 200 }, (_, index) => {
    const id = 'n' + index;
    const parentId = index ? 'n' + next(index) : null;
    return {
      id, parentId, regionId: 'r', sources: parentId ? [{ sourceId: parentId, kind: 'lift', through: null }] : [],
      legacyUnanchored: false, title: id, depth: 0, createdAt: '2026-01-01T00:00:' + String(index % 60).padStart(2, '0') + 'Z',
      lastActiveAt: null, rounds: 0, knowledgeCount: 0, mergeId: null, lockedBy: null, placement: 'main',
    };
  });
}

if (baseline) {
  const tree = originalTree();
  measure('baselineLayoutMs', () => placeNodes(tree, []));
}
const positions = measure('layoutColdMs', () => placeNodes(nodes, []));
const repeat = measure('layoutHotMs', () => placeNodes(nodes, []));
assert.equal(positions.size, nodes.length);
assert.deepEqual(positions, repeat, '相同输入的节点坐标发生漂移');
const points = [...positions.values()];
points.forEach(({ x, y }, i) => {
  assert.ok(Number.isFinite(x) && Number.isFinite(y), '坐标无效');
  for (let j = i + 1; j < points.length; j += 1) {
    assert.ok(Math.abs(x - points[j].x) >= NODE_SIZE.width || Math.abs(y - points[j].y) >= NODE_SIZE.height, '节点重叠');
  }
});
const frames = measure('framesBuildMs', () => buildFrames(steps));
assert.equal(frames.length, steps.length);
const last = measure('frameSeekMs', () => frames.at(-1).nodes);
assert.equal(Object.keys(last).length, nodes.length);
for (const { id, title, parentId, rounds, sources } of nodes) {
  assert.equal(last[id].title, title);
  assert.equal(last[id].parentId, parentId);
  assert.equal(last[id].rounds, rounds);
  assert.deepEqual(last[id].sources, sources);
}
assert.equal(Object.keys(frames[0].nodes).length, 1, '后续操作污染首帧');
assert.equal(Object.values(frames[0].nodes)[0].rounds, 0);
metrics.positionDriftPx = 0;
metrics.framePeakRssMiB = +(process.resourceUsage().maxRSS / 1024).toFixed(2);
const scene = {
  ...NODE_SIZE, points: nodes.map(({ id, parentId }) => ({ id, parent: parentId, ...positions.get(id) })),
};
process.stdout.write(JSON.stringify({ metrics, scene }));
