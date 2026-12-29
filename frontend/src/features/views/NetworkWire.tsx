import { BaseEdge, getStraightPath, type EdgeProps } from '@xyflow/react';
import { NODE_SIZE } from '../graph/layout';
import { endpoints } from './endpoints';
import { GrowthEdge } from '../graph/GrowthEdge';

export function NetworkWire(props: EdgeProps) {
  // React Flow 在卡片底部引出、从顶部接入。这里换回实际中心，再计算交点。
  const [a, b] = endpoints(
    { x: props.sourceX, y: props.sourceY - NODE_SIZE.height / 2 },
    { x: props.targetX, y: props.targetY + NODE_SIZE.height / 2 },
  );
  const [path, x, y] = getStraightPath({ sourceX: a.x, sourceY: a.y, targetX: b.x, targetY: b.y });
  return <GrowthEdge path={path} data={props.data}>
    <BaseEdge id={props.id} path={path} markerEnd={props.markerEnd} markerStart={props.markerStart}
      label={props.label} labelX={x} labelY={y} labelBgPadding={[6, 3]} labelBgBorderRadius={6} interactionWidth={24} />
  </GrowthEdge>;
}
