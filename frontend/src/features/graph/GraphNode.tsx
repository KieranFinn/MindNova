import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

export type TopicNode = Node<{
  title: string; rounds: number; knowledge: number; generating: boolean;
  /** 模型建议的方向，用户还没确认它和上层有关。 */
  virtual: boolean;
  /** 整个区域的起点。 */
  root: boolean;
}, 'topic'>;

/** 聊了几轮就亮几个点，一眼看出哪里挖得深。再多也只画这么多，数字写在旁边。 */
const MOST_DOTS = 5;

export const GraphNode = memo(function GraphNode({ data }: NodeProps<TopicNode>) {
  const state = [data.root && 'root', !data.rounds && 'untouched', data.generating && 'generating'];
  return (
    <div className={['graph-node', ...state].filter(Boolean).join(' ')} title={data.title}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <strong>{data.title}</strong>
      <span className="graph-node-meta">
        {data.generating ? <em className="pulse">正在回答</em> : data.virtual ? <span>{data.rounds ? '待确认' : '待探索'}</span> : (
          <>
            {data.rounds > 0 && (
              <span className="round-dots" aria-hidden="true">
                {Array.from({ length: Math.min(data.rounds, MOST_DOTS) }, (_, index) => <i key={index} />)}
              </span>
            )}
            <span>{data.rounds ? `${data.rounds} 轮` : '还没聊'}</span>
            {data.knowledge > 0 && <span>{data.knowledge} 条知识</span>}
          </>
        )}
      </span>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
});
