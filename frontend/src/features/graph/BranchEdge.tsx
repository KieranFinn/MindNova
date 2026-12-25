import { memo } from 'react';
import { getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';

/** flowing：回答正在往这个节点来，光顺着线往下走。 */
export type Branch = Edge<{ flowing: boolean }, 'branch'>;

export const BranchEdge = memo(function BranchEdge({
  sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data,
}: EdgeProps<Branch>) {
  const [path] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <path className="react-flow__edge-path" d={path} fill="none" />
      {data?.flowing && <path className="edge-comet" d={path} pathLength={1} fill="none" />}
    </>
  );
});
