import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

export type TopicNode = Node<{ title: string; rounds: number; knowledge: number; generating: boolean }, 'topic'>;

export const GraphNode = memo(function GraphNode({ data }: NodeProps<TopicNode>) {
  return (
    <div className="graph-node" title={data.title}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <strong>{data.title}</strong>
      <span className="graph-node-meta">
        {data.generating ? <em className="pulse">正在回答</em> : (
          <>
            <span>{data.rounds ? `${data.rounds} 轮` : '还没聊'}</span>
            {data.knowledge > 0 && <span>{data.knowledge} 条知识</span>}
          </>
        )}
      </span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
});
