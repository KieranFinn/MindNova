// 用应用真正的构帧函数，把演化记录变成一帧帧图谱，交给小账本核对。标准输入是记录，标准输出是每一帧。
import { buildFrames } from '../../frontend/src/features/replay/frames.ts';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const frames = buildFrames(JSON.parse(input));
process.stdout.write(JSON.stringify(frames.map(({ step, regionName, nodes, positions, focusId, relations, diagrams, views }) => ({
  kind: step.kind,
  regionName,
  focusId,
  relations, diagrams, views,
  positions: positions.map(({ nodeId, x, y }) => ({ nodeId, x, y })),
  nodes: Object.fromEntries(Object.values(nodes).map((node) => [node.id, {
    title: node.title, parentId: node.parentId, virtual: node.virtual, lockedBy: node.lockedBy, placement: node.placement, rounds: node.rounds,
    knowledgeCount: node.knowledgeCount, sources: node.sources.map(({ sourceId, kind, through }) => [sourceId, kind, through]),
  }])),
}))));
